"""Backend of the dashboard's "New auto video" page (auto.html).

create(): writes projects/<lang>/<name>/script.txt (or source.txt with a
YouTube link), commits it as "auto: <lang>/<name> [YYYY-MM-DD HH:MM]" and
pushes -- that commit is what starts .github/workflows/auto.yml.

status(): the recent Auto video runs from the GitHub API (the repo is
public, so no login is needed; inside a Codespace its GITHUB_TOKEN is used
for a higher rate limit), each with its current step, Release link and --
once uploaded -- the YouTube/Studio links from youtube_upload.json.
save_chunk(): receives the speaker form's recording and cutout in pieces;
create() with mode "speaker" then converts and pushes them in the background
(job()), as that can take longer than a browser request may.

Answers are cached briefly: anonymous GitHub API calls are limited to 60
an hour per address.
"""

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import unicodedata
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO_ROOT / "tools"))
import channels  # noqa: E402

PROJECTS_DIR = REPO_ROOT / "projects"
WORKFLOW = "auto.yml"
LANGS = {"en": "English", "es": "Spanish", "ur": "Urdu"}
NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,60}$")
CACHE_TTL = 45 if os.environ.get("GITHUB_TOKEN") else 120
_cache = {"at": 0.0, "data": None}
_lock = threading.Lock()


def _git(*args, timeout=180):
    return subprocess.run(["git", *args], cwd=REPO_ROOT, capture_output=True, text=True,
                          encoding="utf-8", errors="replace", timeout=timeout)


def repo_slug():
    url = _git("remote", "get-url", "origin", timeout=15).stdout.strip()
    m = re.search(r"github\.com[:/]+([^/]+/[^/]+?)(?:\.git)?/?$", url)
    return m.group(1) if m else None


def slugify(name):
    plain = unicodedata.normalize("NFKD", name or "").encode("ascii", "ignore").decode()  # ó -> o
    s = re.sub(r"[^a-z0-9]+", "-", plain.lower()).strip("-")
    return re.sub(r"-{2,}", "-", s)[:60]


def estimate_minutes(text):
    """(narration minutes, cloud processing minutes) for a script."""
    words = len((text or "").split())
    narration = words / 140.0  # edge-tts at -10%
    processing = 8 + narration * 10  # measured: 4 sentences ~8 min, 27 min ~4-5 h
    return round(narration, 1), round(processing)


# ------------------------------------------------------------------ uploads
UPLOAD_DIR = Path(tempfile.gettempdir()) / "ytat_uploads"
UPLOAD_ID_RE = re.compile(r"^[0-9a-f]{32}$")
MAX_UPLOAD = 600 * 1024 * 1024
MAX_CHUNK = 16 * 1024 * 1024
MAX_AUDIO_MINUTES = 90  # 128 kbit/s stays under GitHub's 100 MB per file
_create_lock = threading.Lock()
_jobs = {}


def save_chunk(upload_id, offset, data):
    """Write one piece of a file at `offset`; a repeated piece replaces itself."""
    if not UPLOAD_ID_RE.match(upload_id or ""):
        return {"ok": False, "error": "bad upload id"}
    if offset < 0 or offset + len(data) > MAX_UPLOAD:
        return {"ok": False, "error": "That file is too large (600 MB at most)."}
    UPLOAD_DIR.mkdir(parents=True, exist_ok=True)
    if offset == 0:  # forget uploads nobody finished
        for f in UPLOAD_DIR.iterdir():
            if f.is_file() and time.time() - f.stat().st_mtime > 86400:
                f.unlink(missing_ok=True)
    path = UPLOAD_DIR / upload_id
    have = path.stat().st_size if path.exists() else 0
    if offset > have:
        return {"ok": False, "error": "A piece of the upload is missing. Try again."}
    with open(path, "r+b" if path.exists() else "wb") as f:
        f.seek(offset)
        f.write(data)
        f.truncate()
    return {"ok": True, "size": offset + len(data)}


def _uploaded(upload_id):
    path = UPLOAD_DIR / upload_id if UPLOAD_ID_RE.match(upload_id or "") else None
    return path if path and path.is_file() else None


def _prepare_speaker_files(body, out):
    """Check + convert the uploads into out/audio.mp3 and out/cutout.png.
    Returns an error message or None."""
    audio, cutout = _uploaded(body.get("audio_id")), _uploaded(body.get("cutout_id"))
    if not audio:
        return "Choose the audio file."
    if not cutout:
        return "Choose the cutout image."
    from speaker_layout import prepare_cutout
    try:
        prepare_cutout(cutout, out / "cutout.png")
    except ValueError as e:
        return str(e)
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries",
                            "stream=codec_type:format=duration", "-of", "json", str(audio)],
                           capture_output=True, text=True, timeout=60)
    try:
        info = json.loads(probe.stdout or "{}")
        seconds = float(info["format"]["duration"]) if info.get("streams") else 0
    except (ValueError, KeyError):
        seconds = 0
    if seconds < 5:
        return "That file has no usable audio (it must be at least 5 seconds)."
    if seconds > MAX_AUDIO_MINUTES * 60:
        return f"The audio is {seconds / 60:.0f} minutes long; the limit is {MAX_AUDIO_MINUTES}."
    r = subprocess.run(["ffmpeg", "-y", "-v", "error", "-i", str(audio), "-map", "0:a:0", "-map_metadata", "-1",
                        "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "44100", "-ac", "2",
                        "-c:a", "libmp3lame", "-b:a", "128k", str(out / "audio.mp3")],
                       capture_output=True, text=True, timeout=1800)
    if r.returncode != 0:
        return "The audio couldn't be converted: " + (r.stderr or "")[-300:]
    return None


def job(job_id):
    return _jobs.get(job_id) or {"ok": False, "done": True, "error": "Unknown job (was the dashboard restarted?)"}


def create(body):
    """Start a video. Speaker videos run in the background and return {"job"}."""
    if body.get("mode") != "speaker":
        with _create_lock:
            return _create(body)
    import uuid
    job_id = uuid.uuid4().hex
    _jobs[job_id] = {"ok": True, "done": False}

    def work():
        try:
            with _create_lock:
                res = _create(body)
        except Exception as e:
            res = {"ok": False, "error": f"Couldn't start it: {e}"}
        if res.get("ok"):
            for k in ("audio_id", "cutout_id"):
                f = _uploaded(body.get(k))
                if f:
                    f.unlink(missing_ok=True)
        _jobs[job_id] = dict(res, done=True)

    threading.Thread(target=work, daemon=True).start()
    return {"ok": True, "job": job_id}


# ------------------------------------------------------------------ create
def _create(body):
    lang = (body.get("lang") or "en").strip()
    if lang not in LANGS:
        return {"ok": False, "error": f"Unknown language {lang!r}."}
    name = slugify(body.get("name"))
    if not NAME_RE.match(name or ""):
        return {"ok": False, "error": "Give the video a name (letters and numbers, at least 2)."}
    mode = body.get("mode") or "script"
    text = (body.get("text") or "").replace("\r\n", "\n").strip()
    if mode == "script":
        if len(text.split()) < 8:
            return {"ok": False, "error": "The script is empty or too short."}
    elif mode == "link":
        if not re.match(r"^https?://(www\.|m\.)?(youtube\.com|youtu\.be)/", text):
            return {"ok": False, "error": "Paste a YouTube video link (https://www.youtube.com/... or https://youtu.be/...)."}
    elif mode == "speaker":
        pass  # its files are checked below
    else:
        return {"ok": False, "error": "bad mode"}

    when = (body.get("publish_at") or "").strip().replace("T", " ")
    if when:
        if not re.match(r"^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}$", when):
            return {"ok": False, "error": "Publish time must look like 2026-11-20 18:00."}

    # Latest state first, so the name check sees projects made elsewhere.
    pull = _git("pull", "--rebase", "--autostash", "origin", "main")
    if pull.returncode != 0:
        _git("rebase", "--abort", timeout=30)
        return {"ok": False, "error": "Couldn't get the latest version from GitHub (git pull failed).",
                "log": (pull.stdout + pull.stderr)[-1500:]}
    project = f"{lang}/{name}"
    pdir = PROJECTS_DIR / lang / name
    if pdir.exists() and any(pdir.iterdir()):
        return {"ok": False, "error": f"A project called {project} already exists. Choose another name."}
    try:
        channel = channels.get(body.get("channel"))
    except channels.ChannelError as e:
        return {"ok": False, "error": str(e)}
    settings = {"channel": channel["key"]}
    added = [pdir / channels.SETTINGS_NAME]
    if mode == "speaker":
        settings.update(format="speaker", speaker=" ".join(str(body.get("speaker") or "").split())[:60],
                        watermark=" ".join(str(body.get("watermark") or "").split())[:60],
                        side="right" if body.get("side") == "right" else "left")
        if re.match(r"^#[0-9A-Fa-f]{6}$", str(body.get("accent") or "")):
            settings["accent"] = body["accent"]
        with tempfile.TemporaryDirectory() as tmp:
            err = _prepare_speaker_files(body, Path(tmp))
            if err:
                return {"ok": False, "error": err}
            pdir.mkdir(parents=True, exist_ok=True)
            for f in ("audio.mp3", "cutout.png"):
                shutil.copyfile(Path(tmp) / f, pdir / f)
                added.append(pdir / f)
    pdir.mkdir(parents=True, exist_ok=True)
    added[0].write_text(json.dumps(settings, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    if mode == "script":
        (pdir / "script.txt").write_text(text + "\n", encoding="utf-8")
        added.append(pdir / "script.txt")
    elif mode == "link":
        lines = [text.split()[0]]
        if body.get("documentary"):
            lines.append("documentary")
        (pdir / "source.txt").write_text("\n".join(lines) + "\n", encoding="utf-8")
        added.append(pdir / "source.txt")

    msg = f"auto: {project}" + (f" {when}" if when else "")
    paths = [str(p.relative_to(REPO_ROOT)) for p in added]
    steps = [
        ("add", ["add", "--", *paths]),
        ("commit", ["commit", "-m", msg, "--", *paths]),
    ]
    for label, args in steps:
        r = _git(*args)
        if r.returncode != 0:
            return {"ok": False, "error": f"git {label} failed.", "log": (r.stdout + r.stderr)[-1500:]}
    for attempt in range(4):
        r = _git("push", "origin", "HEAD:main", timeout=900)  # a long recording is up to 90 MB
        if r.returncode == 0:
            break
        _git("pull", "--rebase", "--autostash", "origin", "main")
        time.sleep(2 + attempt * 3)
    else:
        return {"ok": False, "error": "Saved on this machine, but pushing to GitHub failed. "
                "Check the internet / GitHub login, then click Sync code or run 'git push'.",
                "log": (r.stdout + r.stderr)[-1500:]}
    with _lock:
        _cache["at"] = 0.0  # show the new run on the next poll
    slug = repo_slug()
    return {"ok": True, "project": project, "commit": msg, "channel": channel["name"],
            "actions": f"https://github.com/{slug}/actions/workflows/{WORKFLOW}" if slug else None}


# ------------------------------------------------------------------ status
def _get(url, raw=False, timeout=15):
    headers = {"User-Agent": "yt-automation-dashboard", "Accept": "application/vnd.github+json"}
    tok = os.environ.get("GITHUB_TOKEN")
    if tok and "api.github.com" in url:
        headers["Authorization"] = f"Bearer {tok}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        data = r.read().decode("utf-8", "replace")
    return data if raw else json.loads(data)


TITLE_RE = re.compile(r"^auto:\s*(\S+)\s*(.*)$")


def _raw_json(slug, sha, path):
    try:
        return json.loads(_get(f"https://raw.githubusercontent.com/{slug}/{sha}/{path}", raw=True))
    except Exception:
        return None


_failure_cache = {}  # run id -> reason (a finished run never changes)
GENERIC = ("Process completed with exit code", "Node.js 20 is deprecated", "ubuntu-latest label")


def _failure_reason(slug, run):
    """Which step failed and the error it posted (public annotations), so the
    page can say why without opening GitHub."""
    rid = run.get("id")
    if rid in _failure_cache:
        return _failure_cache[rid]
    reason = None
    try:
        for j in _get(run["jobs_url"]).get("jobs") or []:
            if j.get("conclusion") != "failure":
                continue
            step = next((s["name"] for s in j.get("steps") or [] if s.get("conclusion") == "failure"), None)
            notes = []
            for a in _get(f"https://api.github.com/repos/{slug}/check-runs/{j['id']}/annotations"):
                msg = (a.get("message") or "").strip()
                if a.get("annotation_level") == "failure" and msg and not msg.startswith(GENERIC):
                    notes.append(((a.get("title") or "") + "\n" + msg).strip())
            text = notes[0] if notes else ""
            # keep the end of a long log tail: that's where the error is
            if len(text) > 900:
                text = "..." + text[-900:]
            reason = {"step": step or j.get("name"), "message": text}
            break
    except Exception:
        return None  # try again on the next refresh
    _failure_cache[rid] = reason
    return reason


def retry(body):
    """Start the same project again: an empty 'auto: <project> [time]' commit.
    Finished parts (script, voice, picks) are kept and skipped."""
    project = (body.get("project") or "").strip()
    if not re.match(r"^[A-Za-z0-9_-]+/[A-Za-z0-9_-]+$", project) or not (PROJECTS_DIR / project).is_dir():
        pull = _git("pull", "--rebase", "--autostash", "origin", "main")
        if not (PROJECTS_DIR / project).is_dir():
            return {"ok": False, "error": f"Unknown project {project!r}."}
    when = (body.get("publish_at") or "").strip().replace("T", " ")
    if when and not re.match(r"^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2}$", when):
        return {"ok": False, "error": "Publish time must look like 2026-11-20 18:00."}
    pull = _git("pull", "--rebase", "--autostash", "origin", "main")
    if pull.returncode != 0:
        _git("rebase", "--abort", timeout=30)
        return {"ok": False, "error": "Couldn't get the latest version from GitHub (git pull failed).",
                "log": (pull.stdout + pull.stderr)[-1500:]}
    msg = f"auto: {project}" + (f" {when}" if when else "")
    r = _git("commit", "--allow-empty", "-m", msg)
    if r.returncode != 0:
        return {"ok": False, "error": "git commit failed.", "log": (r.stdout + r.stderr)[-1500:]}
    for attempt in range(4):
        r = _git("push", "origin", "HEAD:main")
        if r.returncode == 0:
            break
        _git("pull", "--rebase", "--autostash", "origin", "main")
        time.sleep(2 + attempt * 3)
    else:
        return {"ok": False, "error": "Pushing to GitHub failed.", "log": (r.stdout + r.stderr)[-1500:]}
    with _lock:
        _cache["at"] = 0.0
    return {"ok": True, "project": project, "commit": msg}


def _fetch_status():
    slug = repo_slug()
    if not slug:
        return {"ok": False, "error": "This folder isn't linked to a GitHub repo."}
    runs = _get(f"https://api.github.com/repos/{slug}/actions/workflows/{WORKFLOW}/runs?per_page=30")
    out = []
    for run in runs.get("workflow_runs") or []:
        first = (run.get("display_title") or "").splitlines()[0:1]
        m = TITLE_RE.match(first[0].strip() if first else "")
        if not m:
            continue  # pushes that weren't auto requests (skipped runs)
        if run.get("conclusion") == "skipped":
            continue
        project, when = m.group(1), m.group(2).strip()
        item = {
            "project": project, "publish_at": when or None,
            "status": run.get("status"), "conclusion": run.get("conclusion"),
            "started": run.get("run_started_at") or run.get("created_at"),
            "updated": run.get("updated_at"), "run_url": run.get("html_url"),
            "run_number": run.get("run_number"), "step": None,
        }
        if run.get("status") != "completed":
            try:
                jobs = _get(run["jobs_url"]).get("jobs") or []
                for j in jobs:
                    if j.get("status") == "in_progress":
                        cur = next((s["name"] for s in j.get("steps") or [] if s.get("status") == "in_progress"), None)
                        item["step"] = cur or j.get("name")
                        break
                else:
                    item["step"] = "waiting for a GitHub machine"
            except Exception:
                pass
        if run.get("conclusion") == "success":
            item["release"] = (f"https://github.com/{slug}/releases/tag/"
                               f"video-{project.replace('/', '-')}-{run.get('run_number')}")
        out.append(item)

    # One record per project: its latest run. Add upload + review info.
    seen, latest = set(), []
    for it in out:
        if it["project"] in seen:
            continue
        seen.add(it["project"])
        latest.append(it)
    for it in latest[:12]:
        if it["conclusion"] == "success" or it["status"] != "completed":
            up = _raw_json(slug, "main", f"projects/{it['project']}/youtube_upload.json")
            if up:
                it["youtube"] = {k: up.get(k) for k in ("url", "studio", "title", "privacy", "publish_at", "channel_name")}
            rep = _raw_json(slug, "main", f"projects/{it['project']}/auto_pick_report.json")
            if rep and rep.get("needs_review"):
                it["review"] = rep.get("reasons") or ["needs a look"]
        elif it["conclusion"] == "failure":
            run = next((r for r in runs.get("workflow_runs") or [] if r.get("html_url") == it["run_url"]), None)
            if run:
                it["failure"] = _failure_reason(slug, run)
    return {"ok": True, "repo": slug, "runs": latest[:12],
            "actions": f"https://github.com/{slug}/actions/workflows/{WORKFLOW}",
            "checked": datetime.now(timezone.utc).isoformat(timespec="seconds")}


def status(force=False):
    with _lock:
        age = time.time() - _cache["at"]
        # a forced refresh still waits 15 s between real checks (rate limit)
        if _cache["data"] and age < (15 if force else CACHE_TTL):
            return _cache["data"]
    try:
        data = _fetch_status()
    except urllib.error.HTTPError as e:
        msg = "GitHub's hourly limit for status checks is used up -- it refreshes within the hour." \
            if e.code in (403, 429) else f"GitHub answered {e.code}."
        data = {"ok": False, "error": msg}
        with _lock:
            if _cache["data"]:
                stale = dict(_cache["data"], stale=msg)
                _cache["at"] = time.time()
                return stale
    except Exception as e:
        data = {"ok": False, "error": f"Couldn't reach GitHub: {e}"}
    with _lock:
        _cache.update(at=time.time(), data=data)
    return data


def defaults():
    tomorrow = (datetime.now() + timedelta(days=1)).replace(hour=18, minute=0, second=0, microsecond=0)
    return {"langs": LANGS, "channels": [{"key": c["key"], "name": c.get("name") or c["key"]} for c in channels.load()],
            "max_audio_minutes": MAX_AUDIO_MINUTES, "default_publish": tomorrow.strftime("%Y-%m-%dT%H:%M"),
            "timezone": os.environ.get("YT_TIMEZONE") or "Asia/Karachi",
            "names": sorted(f"{p.parent.name}/{p.name}" for p in PROJECTS_DIR.glob("*/*") if p.is_dir())}
