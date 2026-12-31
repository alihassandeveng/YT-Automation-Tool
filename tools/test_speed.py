"""python tools/test_speed.py -- scenes matched side by side, joined shots and
the search limits, all against fakes (no network)."""
import json
import random
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest import mock

import llm_client as llm
import semantic_timeline as st
import step2_pick_clips as pick
import visual_match

BOTH = {"topic": "t", "world": "w", "era": "", "off_topic": [], "safe_queries": ["calm people"]}


def clip(i):
    return {"id": i, "source": "pixabay", "desc": f"person number{i} walking", "author": f"a{i}", "duration": 30, "width": 1920, "height": 1080,
            "download_url": f"http://x/{i}.mp4", "thumb": None, "kind": "video", "page_url": "", "author_url": ""}


class SideBySide(unittest.TestCase):
    """The real endpoint and matcher; only the searches and Gemini are pretended."""

    def setUp(self):
        t = tempfile.TemporaryDirectory(); self.addCleanup(t.cleanup); d = Path(t.name)
        for n in ("clips", "cache", "ai"): (d / n).mkdir()
        shot = lambda i, j: {"text": f"words {i} {j}", "query": "person walking", "duration": 5, "start": i * 10 + j * 5, "end": i * 10 + j * 5 + 5}
        scenes = [{"index": i, "text": f"scene {i}", "start": i * 10, "end": i * 10 + 10, "duration": 10, "query": "person walking",
                   "queries": ["person walking"], "shots": [shot(i, 0), shot(i, 1)] if i % 3 else []} for i in range(1, 13)]
        self.sel = d / "selections.json"
        state = {"scenes": scenes, "clips_dir": d / "clips", "cache_dir": d / "cache", "ai_cache_dir": d / "ai", "selections_path": self.sel,
                 "llm_down": None, "lock": threading.Lock(), "lang": "en", "llm_keys": ["k"], "project": "en/x", "ai_fallback": False}
        self.running = self.most = self.judged = self.topics = 0
        self.fail_after, self.lock = None, threading.Lock()

        def judge(brief, listing, batch, keys):
            with self.lock:
                self.running += 1; self.most = max(self.most, self.running); self.judged += 1; n = self.judged
            time.sleep(0.05 + random.random() * 0.03)
            with self.lock: self.running -= 1
            if self.fail_after is not None and n > self.fail_after: raise llm.LLMError(llm.USED_UP)
            return {f"C{i}": (90 - i, "strong", "x") for i in range(1, len(batch) + 1)}  # everyone wants the same clip

        def topic(*a):
            self.topics += 1; time.sleep(0.05); return BOTH
        plan = lambda scene, *a, **k: [{"show": "s", "subject": "person", "queries": ["person walking"], "reject": []} for _ in scene.get("shots") or [scene]]
        for p in (mock.patch.dict(pick.STATE, state, clear=True), mock.patch.object(pick, "refresh_llm_keys", lambda: ["k"]),
                  mock.patch.object(pick, "_automatch_search", lambda *a, **k: ([clip(i) for i in range(60)], [])),
                  mock.patch.object(visual_match, "judge", judge), mock.patch.object(visual_match, "video_topic", topic),
                  mock.patch.object(visual_match, "plan_scene", plan)):
            p.start(); self.addCleanup(p.stop)
        self.srv = ThreadingHTTPServer(("127.0.0.1", 0), pick.Handler); self.addCleanup(self.srv.server_close); self.addCleanup(self.srv.shutdown)
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def ask(self, **o):
        body = {"all": True, "limit": 12, "threshold": 60, "soft_floor": 45, "exclude": [], "must_fill": True, **o}
        req = urllib.request.Request(f"http://127.0.0.1:{self.srv.server_port}/api/automatch", json.dumps(body).encode(), {"Content-Type": "application/json"})
        t = time.time()
        with urllib.request.urlopen(req, timeout=60) as r: return json.load(r), time.time() - t

    def used(self):
        return [it["pexels_id"] for s in json.loads(self.sel.read_text(encoding="utf-8")).values() for it in s.get("items") or [s]]

    def test_no_clip_twice_and_faster(self):
        for _ in range(4):
            self.sel.unlink(missing_ok=True); self.judged = self.most = 0
            d, fast = self.ask(workers=3)
            self.assertEqual((d["matched"], d["failed"], d["remaining"]), (12, 0, 0), d["entries"])
            self.assertEqual(len(self.used()), 20); self.assertEqual(len(set(self.used())), 20); self.assertGreater(self.most, 1)
            calls = self.judged
        self.sel.unlink(); self.judged = self.most = 0
        _d, slow = self.ask()
        self.assertEqual((self.most, self.judged), (1, calls)); self.assertEqual(self.topics, 1); self.assertLess(fast, slow * 0.6)

    def test_quota_leaves_the_rest_for_later(self):
        self.fail_after = 6
        d, _ = self.ask(workers=3)
        self.assertTrue(d["llm_down"]); self.assertIn(llm.USED_UP, d["llm_error"]); self.assertLess(len(d["entries"]), 9)
        self.fail_after = None
        d, _ = self.ask(workers=3, recheck=True)
        self.assertEqual((d["remaining"], d["llm_down"]), (0, False))
        self.assertFalse(any(s.get("heuristic") for s in json.loads(self.sel.read_text(encoding="utf-8")).values()))


class Limits(unittest.TestCase):
    def test_pexels_rests_after_a_refusal(self):
        n = []
        def refuse(*a, **k): n.append(1); raise urllib.error.HTTPError("u", 429, "", {}, None)
        with mock.patch.object(pick.urllib.request, "urlopen", refuse), mock.patch.dict(pick._limits, {"pexels_until": 0.0}):
            self.assertRaises(urllib.error.HTTPError, pick._open_limited, "pexels", "r")
            self.assertRaises(pick.ProviderPause, pick._open_limited, "pexels", "r")
        self.assertEqual(len(n), 1)

    def test_pixabay_stays_under_its_limit(self):
        clock = [1000.0]; sent = []
        with mock.patch.object(pick.time, "time", lambda: clock[0]), mock.patch.object(pick.time, "sleep", lambda s: clock.__setitem__(0, clock[0] + s)), \
                mock.patch.object(pick.urllib.request, "urlopen", lambda *a, **k: sent.append(clock[0])), mock.patch.dict(pick._limits, {"pixabay": []}):
            for _ in range(200): pick._open_limited("pixabay", "r")
        self.assertLessEqual(max(sum(1 for t in sent if a <= t < a + 60) for a in sent), 100)

    def test_gemini_spacing_holds_for_all_threads(self):
        with mock.patch.object(llm, "MIN_REQUEST_SPACING", 0.05):
            b, at = llm._TokenBudget(), []
            ts = [threading.Thread(target=lambda: (b.reserve(1), at.append(b.last_request))) for _ in range(8)]
            [t.start() for t in ts]; [t.join() for t in ts]
        times = sorted(e[0] for e in b.events)
        self.assertTrue(all(y - x > 0.04 for x, y in zip(times, times[1:])))


class Shots(unittest.TestCase):
    def test_joined_shots_still_cover_every_word(self):
        rnd = random.Random(1)
        for _ in range(200):
            t, words, shots, a = 0.0, [], [], 0
            for _s in range(rnd.randint(1, 9)):
                n = rnd.randint(1, 20)
                for _w in range(n):
                    words.append({"text": "w", "start": t, "end": t + 0.35}); t += 0.4
                shots.append({"word_from": a, "word_to": a + n - 1, "text": " ".join(["w"] * n)}); a += n
            sc = {"word_from": 0, "word_to": a - 1, "shots": shots}
            st.join_short_shots([sc], words, 8, 12)
            self.assertEqual([k for s in sc["shots"] for k in range(s["word_from"], s["word_to"] + 1)], list(range(a)))
            for s in sc["shots"]:
                self.assertEqual(len(s["text"].split()), s["word_to"] - s["word_from"] + 1)
                self.assertLessEqual(words[s["word_to"]]["end"] - words[s["word_from"]]["start"], 12)


if __name__ == "__main__":
    unittest.main()
