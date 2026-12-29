"""python tools/test_retry.py -- the automatic retry, Gemini's fallback models,
borrowed clips and safe publishing, all against fakes (no network)."""
import contextlib
import io
import json
import os
import tempfile
import time
import unittest
import urllib.error
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

import auto_pick
import auto_retry as ar
import borrow
import llm_client as llm
import release
import youtube_upload as yt

T0 = datetime(2026, 12, 29, 10, 0, tzinfo=timezone.utc)
iso = lambda t: t.strftime("%Y-%m-%dT%H:%M:%SZ")


def job(name="prepare", end="failure", step="Step 2: auto-match clips", id=1):
    return {"id": id, "name": name, "conclusion": end, "completed_at": iso(T0), "steps": [{"name": step, "conclusion": end}]}


def run(end="failure", title="auto: es/x", **o):
    return {"id": 7, "run_attempt": 1, "conclusion": end, "status": "completed", "display_title": title, "updated_at": iso(T0), "head_sha": "s", **o}


class Rules(unittest.TestCase):
    def wait(self, tries, notes=("boom",), **o):
        d = ar.decide(run(**o), tries, list(notes))
        return (d["due"] - T0).total_seconds() / 60 if "due" in d else d["stop"]

    def test_pauses_grow_then_stop(self):
        self.assertEqual([self.wait([[job()]] * n) for n in range(1, 6)], [2, 5, 15, 45, "tries"])

    def test_each_job_has_its_own_tries(self):
        ok = [job(end="success"), job("render", step="Step 3: render")]
        self.assertEqual(self.wait([[job()], [job()], ok]), 2)

    def test_quota_waits_for_the_new_day(self):
        q = ["Gemini quota ran out; some scenes matched by keywords only"]
        self.assertEqual([self.wait([[job()]] * n, q) for n in (1, 2)], [2, 30])
        self.assertEqual(self.wait([[job()]] * 3, q), 22 * 60 + 10)  # 00:10 in California = 08:10 UTC
        self.assertEqual(self.wait([[job()]] * 3, q, title="auto: es/x 2026-12-30 01:00"), 2)  # its publish time is near

    def test_only_a_person_can_fix(self):
        for step in ("Check keys and input", "Check the channel's login exists"):
            self.assertEqual(self.wait([[job(step=step)]]), "you")
        for text in ("The audio or cutout can't be used: x", "ERROR: Google rejected the refresh token (invalid_grant).", "ERROR: Wrong channel: this", "ERROR: YouTube refused the video: x"):
            self.assertEqual(self.wait([[job()]], [text]), "you")
        self.assertEqual(self.wait([[job("render", step="Upload to YouTube")]], ["Signed in to: Renace\nUploading...\nUpload kept failing"]), 2)

    def test_stopped_by_a_person_or_by_the_clock(self):
        self.assertEqual(self.wait([[job(end="cancelled")]], ["The operation was canceled."], end="cancelled"), "cancelled")
        self.assertEqual(self.wait([[job(end="cancelled")]], ["The job has exceeded the maximum execution time of 5h50m0s"], end="cancelled"), 2)


class Sweep(unittest.TestCase):
    def test_which_runs_and_once(self):
        posts, statuses = [], {}
        runs = [run(id=1, head_sha="new"), run(id=2, title="auto: es/again", end=None, status="in_progress"), run(id=3, title="auto: es/again"),
                run(id=4, title="auto: es/old", head_sha="old"), run(id=5, title="Fix"), run(id=6, title="auto: es/stop", end="cancelled"),
                run(id=8, title="auto: es/long", updated_at=iso(T0 - timedelta(days=5)))]

        def gh(path, body=None):
            if body is not None:
                posts.append(path)
                if "/statuses/" in path:
                    statuses.setdefault(path.split("/")[-1], []).insert(0, body)
                return {}
            if "auto.yml/runs" in path: return {"workflow_runs": runs}
            if "render.yml/runs" in path: return {"workflow_runs": []}
            if path.startswith("/contents"):
                if path.endswith("old"): raise urllib.error.HTTPError(path, 404, "", {}, None)
                return {}
            if "/jobs" in path: return {"jobs": [job(end="cancelled" if "/6/" in path else "failure")]}
            if "annotations" in path: return [{"annotation_level": "failure", "message": "boom"}]
            if "/statuses" in path: return statuses.get(path.split("/")[2], [])
        with contextlib.redirect_stdout(io.StringIO()):
            known = {}
            self.assertEqual(ar.sweep(gh, "Asia/Karachi", T0 + timedelta(minutes=1), known), T0 + timedelta(minutes=2))
            ar.sweep(gh, "Asia/Karachi", T0 + timedelta(minutes=1), {})  # a second watcher says nothing new
            self.assertEqual(posts, ["/statuses/new"])
            self.assertIsNone(ar.sweep(gh, "Asia/Karachi", T0 + timedelta(minutes=3), known))
            ar.sweep(gh, "Asia/Karachi", T0 + timedelta(minutes=4), known)
        self.assertEqual(posts[1:], ["/actions/runs/1/rerun-failed-jobs"])
        note = statuses["new"][0]["description"]
        self.assertLessEqual(len(note), 140)
        self.assertEqual(json.loads(note)["try"], 2)


def answer(text):
    return io.BytesIO(json.dumps({"candidates": [{"content": {"parts": [{"text": "hm", "thought": True}, {"text": text}]}}]}).encode())


def refuse(code, wait=None, day=False):
    d = [{"retryDelay": f"{wait}s"}] if wait else []
    return urllib.error.HTTPError("u", code, "", {}, io.BytesIO(json.dumps({"error": {"message": "no", "details": d, "q": "PerDay" if day else ""}}).encode()))


class Gemini(unittest.TestCase):
    def ask(self, replies, keys="k"):
        """replies: {model: error or text}"""
        used, llm._BLOCKED = [], getattr(self, "blocked", {})
        clock = [1000.0]

        def urlopen(req, timeout):
            m = req.full_url.split("/")[-1].split(":")[0]
            used.append(m)
            r = replies.get(m, refuse(503))
            r = r() if callable(r) else r
            if isinstance(r, Exception): raise r
            return answer(r)
        with mock.patch.object(llm.urllib.request, "urlopen", urlopen), mock.patch.object(llm, "_BUDGETS", {}), \
                mock.patch.object(llm.time, "time", lambda: clock[0]), mock.patch.object(llm.time, "sleep", lambda s: clock.__setitem__(0, clock[0] + s)):
            try:
                return llm.complete([{"role": "user", "content": "x"}], keys, verbose=False), used, clock[0] - 1000
            except llm.LLMError as e:
                return e, used, clock[0] - 1000

    def test_next_model_when_used_up_and_remembered(self):
        self.blocked = {}
        lite, second = llm.FALLBACK_MODELS[:2]
        r = {lite: lambda: refuse(429, 20, day=True), second: "hello"}
        self.assertEqual(self.ask(r)[:2], ("hello", [lite, second]))
        self.assertEqual(self.ask(r)[:2], ("hello", [second]))

    def test_all_used_up_is_said_at_once(self):
        e, used, took = self.ask({m: (lambda: refuse(429, 3000)) for m in llm.FALLBACK_MODELS})
        self.assertIn(llm.USED_UP, str(e)); self.assertEqual(len(used), 4); self.assertLess(took, 60)

    def test_busy_everywhere_waits_then_goes_on(self):
        n = [0]
        def flaky():
            n[0] += 1
            return "ok" if n[0] > 4 else refuse(503)
        out, used, took = self.ask({llm.DEFAULT_MODEL: flaky})
        self.assertEqual(out, "ok"); self.assertLess(took, 400)
        e, _, took = self.ask({})
        self.assertIsInstance(e, llm.LLMError); self.assertNotIn(llm.USED_UP, str(e)); self.assertLess(took, 700)

    def test_a_stalled_model_is_left(self):
        self.blocked = {}
        lite, second = llm.FALLBACK_MODELS[:2]
        out, used, took = self.ask({lite: lambda: TimeoutError("The read operation timed out"), second: "ok"})
        self.assertEqual((out, used), ("ok", [lite, second])); self.assertLess(took, 10)

    def test_a_wrong_key(self):
        bad = lambda: urllib.error.HTTPError("u", 400, "", {}, io.BytesIO(b'{"error":{"message":"API key not valid"}}'))
        self.assertIn("rejected the key", str(self.ask({m: bad for m in llm.FALLBACK_MODELS})[0]))


class Matching(unittest.TestCase):
    def drive(self, replies, final=False):
        asked = []
        def call(port, path, body=None, timeout=0):
            asked.append(body); return replies[len(asked) - 1]
        with mock.patch.object(auto_pick, "call", call), mock.patch.object(auto_pick.time, "sleep", lambda s: None), mock.patch.object(auto_pick, "FINAL", final):
            return auto_pick.drive(1, 60, False, log=lambda *_: None), asked

    def r(self, i, left, down=False, error=""):
        return {"entries": [{"scene_index": i, "status": "PASS"}], "remaining": left, "llm_down": down, "llm_error": error}

    def test_a_busy_moment_is_waited_out(self):
        t, asked = self.drive([self.r(1, 1, True, "Gemini can't answer right now"), self.r(1, 1), self.r(2, 0)])
        self.assertFalse(t["llm_down"]); self.assertTrue(asked[1]["recheck"]); self.assertEqual(len(asked), 3)

    def test_used_up_stops_early_but_not_on_the_last_try(self):
        down = [self.r(1, 1, True, llm.USED_UP), self.r(2, 0, True, llm.USED_UP)]
        self.assertEqual(len(self.drive(down)[1]), 1); self.assertEqual(len(self.drive(down, final=True)[1]), 2)


class Borrow(unittest.TestCase):
    def sel(self):
        it = lambda f, a: {"file": f, "download_url": "u" + f, "type": "video", "shot_start": a, "share_seconds": 2, "match_score": 80}
        return {"1": {"type": "multi", "items": [it("a", 0), it("b", 2)]}, "3": dict(it("c", 8), scene_index=3), "9": {"type": "multi", "items": [it("d", 30)]}}

    def test_empty_scene(self):
        s = borrow.fill_scene(self.sel(), {"index": 2, "duration": 6, "shots": [{}, {}, {}]})
        self.assertEqual([i["file"] for i in s["items"]], ["a", "b", "c"]); self.assertNotIn("shot_start", s["items"][0]); self.assertTrue(s["items"][0]["weak_match"])
        self.assertIsNone(borrow.fill_scene({}, {"index": 2}))

    def test_deleted_clips(self):
        s = self.sel()
        self.assertEqual(borrow.replace_unusable(s, lambda i: i["file"] not in "bc", 2), 2)
        self.assertEqual([i["file"] for i in s["1"]["items"]], ["a", "a"]); self.assertEqual(s["1"]["items"][1]["shot_start"], 2)
        self.assertEqual((s["3"]["file"], s["3"]["shot_start"], s["3"]["scene_index"]), ("a", 8, 3))
        s = self.sel(); self.assertEqual(borrow.replace_unusable(s, lambda i: False, 2), 0); self.assertEqual(s, self.sel())


class Release(unittest.TestCase):
    """A small fake of the gh program."""
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory(); self.d = Path(self.dir.name); self.addCleanup(self.dir.cleanup)
        (self.d / "output.mp4").write_bytes(b"v" * 5000); (self.d / "credits.txt").write_text("c")
        self.rel, self.log, self.fail = None, [], []

    def gh(self, *a, quiet=False):
        ok = lambda code=0, out="": mock.Mock(returncode=code, stdout=out, stderr="HTTP 502")
        self.log.append(a[1])
        if a[1] == "view":
            return ok(1) if self.rel is None else ok(0, json.dumps({"isDraft": False, "assets": [{"name": n, "size": len(b)} for n, b in self.rel.items()]}))
        if a[1] == "delete": self.rel = None; return ok()
        if a[1] == "create":
            files = [Path(f) for f in a[3:a.index("--target")]]
            how = self.fail.pop(0) if self.fail else ""
            if how == "nothing": return ok(1)
            self.rel = {f.name: f.read_bytes() for f in (files[:1] if how == "half" else files)}
            return ok(1 if how else 0)
        if a[1] == "download":
            n = a[a.index("-p") + 1]; (Path(a[a.index("-D") + 1]) / n).write_bytes(self.rel[n]); return ok()
        if a[1] == "upload": self.rel[Path(a[3]).name] = Path(a[3]).read_bytes(); return ok()

    def go(self, f, *a):
        with mock.patch.object(release, "gh", self.gh), mock.patch.object(release.time, "sleep", lambda s: None), contextlib.redirect_stdout(io.StringIO()):
            return f(self.d, "t", *a)

    def test_error_although_it_arrived(self):  # what happened to es/10-habit
        self.fail = ["late error"]; self.assertTrue(self.go(release.publish, "", "", "s")); self.assertEqual(self.log.count("create"), 1)

    def test_half_done_and_down(self):
        self.fail = ["half", "nothing"]; self.assertTrue(self.go(release.publish, "", "", "s")); self.assertEqual(self.log.count("create"), 3)
        self.fail = ["nothing"] * 9; self.rel = None; self.assertFalse(self.go(release.publish, "", "", "s"))

    def test_big_video_there_and_back(self):
        whole = os.urandom(5000); (self.d / "output.mp4").write_bytes(whole); env = self.d / "env"
        with mock.patch.object(release, "PART", 1900), mock.patch.dict(os.environ, {"GITHUB_ENV": str(env)}):
            self.assertTrue(self.go(release.publish, "", "", "s")); self.assertIn("output.mp4.02.part", self.rel); self.assertEqual(list(self.d.glob("*.part")), [])
            (self.d / "youtube_upload.json").write_text("{}"); self.go(release.record); (self.d / "youtube_upload.json").unlink(); (self.d / "output.mp4").unlink()
            self.go(release.fetch)
        self.assertEqual((self.d / "output.mp4").read_bytes(), whole); self.assertTrue((self.d / "youtube_upload.json").exists()); self.assertIn("VIDEO_READY=1", env.read_text())



class Upload(unittest.TestCase):
    """youtube_upload.run against a pretend YouTube."""
    def setUp(self):
        t = tempfile.TemporaryDirectory(); self.addCleanup(t.cleanup); self.d = Path(t.name) / "es" / "x"; self.d.mkdir(parents=True)
        (self.d / "output.mp4").write_bytes(b"v" * 9); (self.d / "video.json").write_text('{"channel": "c"}')
        self.there, self.sent, self.me = {}, 0, "ID"
        self.new = [{"uploadStatus": "uploaded"}, {"uploadStatus": "processed"}]

    def record(self, **o):
        (self.d / "youtube_upload.json").write_text(json.dumps({"video_id": "old", "url": "u/old", "channel": "c", "channel_id": "ID", **o}))

    def go(self, **o):
        def send(*a):
            self.sent += 1; self.there["new"] = {"privacyStatus": "private"}; return {"id": "new"}
        def status(token, vid, tries=4):
            if vid == "new" and self.new:
                self.there["new"] = self.new.pop(0)
            return self.there.get(vid)
        with mock.patch.multiple(yt, access_token=lambda k=None: "t", signed_in_channel=lambda t, tries=3: ("C", self.me), on_youtube=status,
                                 start_session=lambda *a: "s", upload_file=send, verify_private=lambda t, v, tries=6: {"privacyStatus": "private"},
                                 build_metadata=lambda *a, **k: {"title": "T", "description": "", "tags": [], "category": "27", "language": "es", "made_for_kids": False}), \
                mock.patch.object(yt.channels, "get", lambda k: {"key": k, "name": "C", "channel_id": "ID"}), \
                mock.patch.object(yt.time, "sleep"), contextlib.redirect_stdout(io.StringIO()):
            return yt.run(self.d, **o)

    def test_deleted_on_youtube_is_uploaded_again(self):
        for there in ({}, {"old": {"uploadStatus": "rejected"}}):
            for extra in ({}, {"unchecked": True}):
                self.setUp(); self.there = there; self.record(**extra)
                self.assertEqual((self.go()["video_id"], self.sent), ("new", 1))
                self.assertNotIn("unchecked", json.loads((self.d / "youtube_upload.json").read_text()))

    def test_still_there_is_never_sent_twice(self):
        self.there = {"old": {"uploadStatus": "processed"}}; self.record(); self.assertEqual((self.go()["video_id"], self.sent), ("old", 0))
        self.record(unchecked=True); self.assertEqual((self.go()["video_id"], self.sent), ("old", 0))
        self.there = {}; self.me = "OTHER"; self.record(); self.assertEqual((self.go()["video_id"], self.sent), ("old", 0))  # can't tell

    def test_refused_after_the_upload_is_an_error(self):
        self.new = [{"uploadStatus": "uploaded"}, {"uploadStatus": "rejected", "rejectionReason": "length"}]
        with self.assertRaisesRegex(yt.UploadError, "refused the video.*youtube.com/verify"):
            self.go()
        self.new = [self.there["new"], {"uploadStatus": "processed"}]; self.assertEqual(self.go()["video_id"], "new"); self.assertEqual(self.sent, 2)  # after the person fixed it


if __name__ == "__main__":
    unittest.main()
