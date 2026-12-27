"""Tell the web dashboard how far a cloud run is ("clip 12 of 40").

In GitHub Actions, with PROGRESS_TOKEN set, it writes a commit status called
"studio" on the commit that started the run; the dashboard reads it every few
seconds. Anywhere else it does nothing, and it never stops the work: a failed
report is simply skipped. GitHub allows 1,000 reports per commit, so they are
sent at most every EVERY seconds.
"""

import json
import os
import threading
import time
import urllib.request

EVERY = 15
_last = {"at": 0.0, "part": None}
_busy = threading.Lock()


def _send(body):
    try:
        repo, sha = os.environ["GITHUB_REPOSITORY"], os.environ["GITHUB_SHA"]
        api = os.environ.get("GITHUB_API_URL", "https://api.github.com")
        urllib.request.urlopen(urllib.request.Request(
            f"{api}/repos/{repo}/statuses/{sha}", data=json.dumps(body).encode(), method="POST",
            headers={"Authorization": f"Bearer {os.environ['PROGRESS_TOKEN']}", "Accept": "application/vnd.github+json",
                     "Content-Type": "application/json", "User-Agent": "video-studio"}), timeout=10).close()
    except Exception:
        pass
    finally:
        _busy.release()


def report(part, done, total):
    """part: listen | clips | download | scenes | final"""
    if not os.environ.get("PROGRESS_TOKEN") or not total:
        return
    now = time.time()
    if part == _last["part"] and now - _last["at"] < EVERY:
        return
    if not _busy.acquire(blocking=False):
        return
    _last.update(at=now, part=part)
    note = json.dumps({"part": part, "done": int(done), "of": int(total)})
    threading.Thread(target=_send, args=({"state": "success", "context": "studio", "description": note},), daemon=True).start()


class watch_ffmpeg:
    """with watch_ffmpeg(path, seconds): reports the encode ffmpeg writes to
    `path` through its -progress option."""

    def __init__(self, path, seconds):
        self.path, self.seconds, self.stop = path, seconds, threading.Event()

    def _run(self):
        while not self.stop.wait(5):
            try:
                with open(self.path, encoding="utf-8", errors="replace") as f:
                    times = [x[12:] for x in f.read()[-4000:].splitlines() if x.startswith("out_time_us=")]
                if times and times[-1].strip().isdigit():
                    report("final", min(100, int(times[-1]) / 10000 / max(1, self.seconds)), 100)
            except OSError:
                pass

    def __enter__(self):
        if os.environ.get("PROGRESS_TOKEN"):
            threading.Thread(target=self._run, daemon=True).start()

    def __exit__(self, *_):
        self.stop.set()
