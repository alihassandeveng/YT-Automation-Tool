"""Start failed cloud runs again by themselves.

.github/workflows/auto-retry.yml runs this when an "Auto video" or "Render
video" run fails, and every 15 minutes in case that signal got lost. Only the
failed job is run again, so finished work is kept.

  * first retry after 2 minutes, then 5, 15 and 45 (MAX_TRIES tries in all)
  * a used-up daily quota: 2 minutes, 30 minutes, then when the quota is new
    (midnight in California); sooner when the video's publish time is near
  * not retried: something only a person can fix (a missing key or login, a
    recording that can't be read), a run somebody stopped, an older run of a
    video that was started again, and runs from before this feature

What it decided is left as a commit status "studio-retry" for the dashboard.
Needs GITHUB_REPOSITORY and GH_TOKEN (actions, statuses: write). Standard
library only.
"""

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

WORKFLOWS = ("auto.yml", "render.yml")
MAX_TRIES = 5
DELAYS = (2, 5, 15, 45)        # minutes, after the 1st, 2nd, ... failure of a job
QUOTA_DELAYS = (2, 30)         # after these: when the quota is new
MAX_AGE = timedelta(hours=60)
STAY = 7 * 60                  # seconds this may wait for a retry that is nearly due
CONTEXT = "studio-retry"

QUOTA = re.compile(r"quota|uploadLimitExceeded|RESOURCE_EXHAUSTED", re.I)
TIMEOUT = re.compile(r"maximum execution time", re.I)
NEEDS_YOU_STEP = re.compile(r"^(Check keys and input|Which channel and format|Check the channel's login exists|Check the project was pushed)$")
NEEDS_YOU = re.compile(
    r"can't be used|Missing Actions secret|Channel not linked|rejected the key|invalid_grant|No YouTube credentials|"
    r"is damaged\. Connect|YT_COOKIES|has no YouTube channel|has no channel_id|youtubeSignupRequired|, not private|"
    r"Hardly any speech|ffmpeg couldn't read|refused the video|script\.txt is empty|Wrong channel", re.I)


def moment(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00"))


def new_quota(now):
    """A little after the next midnight in California."""
    la = now.astimezone(ZoneInfo("America/Los_Angeles"))
    return (la + timedelta(days=1)).replace(hour=0, minute=10, second=0, microsecond=0).astimezone(timezone.utc)


def publish_time(title, tz):
    m = re.match(r"auto:\s*\S+\s+(\d{4}-\d\d-\d\d)[ T](\d{1,2}):(\d\d)", title or "")
    return datetime.fromisoformat(f"{m[1]}T{int(m[2]):02d}:{m[3]}").replace(tzinfo=ZoneInfo(tz)) if m else None


def decide(run, tries, notes, tz="Asia/Karachi"):
    """run: GitHub's run. tries: the jobs of each try, oldest first. notes: the
    failed job's messages. -> {"stop": why} or {"due": time, "try": n, "why": ..}"""
    now_jobs = tries[-1]
    text = "\n".join(notes)
    bad = [j for j in now_jobs if j["conclusion"] in ("failure", "timed_out")]
    if run["conclusion"] == "cancelled" or not bad:
        if not TIMEOUT.search(text):
            return {"stop": "cancelled"}
        bad = bad or [j for j in now_jobs if j["conclusion"] == "cancelled"]
    if not bad:
        return {"stop": "nothing"}
    job = bad[0]
    step = next((s["name"] for s in job.get("steps") or [] if s["conclusion"] == "failure"), "")
    if job["name"] == "check" or NEEDS_YOU_STEP.match(step) or NEEDS_YOU.search(text):
        return {"stop": "you"}
    failed = 0  # how often this same job failed in a row
    for jobs in reversed(tries):
        if any(j["name"] == job["name"] and j["conclusion"] in ("failure", "timed_out", "cancelled") for j in jobs):
            failed += 1
        else:
            break
    if failed >= MAX_TRIES:
        return {"stop": "tries"}
    ended = moment(job.get("completed_at") or run["updated_at"])
    quota = bool(QUOTA.search(text))
    if quota and failed > len(QUOTA_DELAYS):
        due, goal = new_quota(ended), publish_time(run.get("display_title"), tz)
        if goal and due > goal - timedelta(hours=3):
            due = ended + timedelta(minutes=2)
    else:
        due = ended + timedelta(minutes=(QUOTA_DELAYS if quota else DELAYS)[failed - 1])
    return {"due": due, "try": failed + 1, "why": "quota" if quota else "error"}


class GitHub:
    def __init__(self, repo, token, api="https://api.github.com"):
        self.base, self.token = f"{api}/repos/{repo}", token

    def __call__(self, path, body=None, method=None):
        req = urllib.request.Request(self.base + path, method=method or ("POST" if body is not None else "GET"),
                                     data=None if body is None else json.dumps(body).encode(),
                                     headers={"Authorization": f"Bearer {self.token}", "Accept": "application/vnd.github+json",
                                              "Content-Type": "application/json", "User-Agent": "video-studio"})
        for n in range(3):
            try:
                with urllib.request.urlopen(req, timeout=30) as r:
                    return json.loads(r.read() or "{}")
            except urllib.error.HTTPError as e:
                if e.code < 500 or n == 2:
                    raise
            except (urllib.error.URLError, TimeoutError):
                if n == 2:
                    raise
            time.sleep(3 * (n + 1))


def newest_failed(gh, now):
    """Failed runs that are the newest one of their video."""
    out = []
    for wf in WORKFLOWS:
        seen = set()
        for r in gh(f"/actions/workflows/{wf}/runs?per_page=100")["workflow_runs"]:
            m = re.match(r"(?:auto|render):\s*([\w-]+/[\w-]+)", r.get("display_title") or "")
            if not m or r["conclusion"] == "skipped" or m[1] in seen:
                continue
            seen.add(m[1])
            if (r["status"] == "completed" and r["conclusion"] in ("failure", "timed_out", "cancelled")
                    and now - moment(r["updated_at"]) < MAX_AGE):
                out.append(r)
    return out


def has_feature(gh, sha):
    try:
        gh(f"/contents/tools/auto_retry.py?ref={sha}")
        return True
    except urllib.error.HTTPError as e:
        if e.code == 404:
            return False
        raise


def tell(gh, run, d):
    note = {"run": run["id"], "a": run["run_attempt"], "of": MAX_TRIES,
            **({"stop": d["stop"]} if "stop" in d else {"try": d["try"], "due": int(d["due"].timestamp()), "why": d["why"]})}
    text = json.dumps(note, separators=(",", ":"))
    sha = run["head_sha"]
    old = next((s for s in gh(f"/commits/{sha}/statuses?per_page=30") if s["context"] == CONTEXT), None)
    if not old or old["description"] != text:
        gh(f"/statuses/{sha}", {"state": "success", "context": CONTEXT, "description": text})


def sweep(gh, tz, now, known):
    """Restart what is due. Returns when the next one is due (or None)."""
    later = []
    for run in newest_failed(gh, now):
        key, name = (run["id"], run["run_attempt"]), run["display_title"].split("\n")[0]
        try:
            if key not in known:
                if not has_feature(gh, run["head_sha"]):
                    known[key] = {"stop": "old"}
                    continue
                tries = [gh(f"/actions/runs/{run['id']}/attempts/{n}/jobs?per_page=30")["jobs"]
                         for n in range(max(1, run["run_attempt"] - MAX_TRIES), run["run_attempt"] + 1)]
                notes = []
                for j in tries[-1]:
                    if j["conclusion"] in ("failure", "timed_out", "cancelled"):
                        notes += [f"{a.get('title') or ''}: {a.get('message') or ''}" for a in gh(f"/check-runs/{j['id']}/annotations")
                                  if a["annotation_level"] == "failure"]
                known[key] = d = decide(run, tries, notes, tz)
                print(f"{name}: " + (f"not restarted ({d['stop']})" if "stop" in d else
                                     f"try {d['try']} of {MAX_TRIES} at {d['due']:%Y-%m-%d %H:%M} UTC ({d['why']})"), flush=True)
                if d.get("stop") != "cancelled":
                    tell(gh, run, d)
            d = known[key]
            if "stop" in d:
                continue
            if d["due"] <= now:
                gh(f"/actions/runs/{run['id']}/rerun-failed-jobs", {})
                known[key] = {"stop": "restarted"}
                print(f"{name}: started again.", flush=True)
            else:
                later.append(d["due"])
        except (urllib.error.URLError, KeyError, ValueError, TimeoutError) as e:
            print(f"::warning::{name}: {e}", flush=True)  # the others still get their turn
    return min(later, default=None)


def main():
    gh = GitHub(os.environ["GITHUB_REPOSITORY"], os.environ["GH_TOKEN"], os.environ.get("GITHUB_API_URL", "https://api.github.com"))
    tz, end, known = os.environ.get("YT_TIMEZONE") or "Asia/Karachi", time.time() + STAY, {}
    while True:
        due = sweep(gh, tz, datetime.now(timezone.utc), known)
        if due is None or due.timestamp() > end:
            break
        time.sleep(max(1, min(60, due.timestamp() - time.time() + 1)))
    print("Done." if due is None else f"Next one at {due:%Y-%m-%d %H:%M} UTC.")


if __name__ == "__main__":
    sys.exit(main())
