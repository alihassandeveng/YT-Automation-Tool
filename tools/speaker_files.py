"""The recording and cutout of a speaker video, from upload to project files.

prepare() checks and converts them; both dashboards use it. In the cloud,

    python tools/speaker_files.py es/my-talk

collects what the web dashboard (web/) uploaded: upload.json names a draft
GitHub release holding the files in pieces (audio.000, audio.001, ...). It
writes audio.mp3 and cutout.png, removes upload.json and prints the release
id, which the workflow deletes once the files are safely in the repo.
"""

import json
import os
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
MAX_AUDIO_MINUTES = 90  # 128 kbit/s stays under GitHub's 100 MB per file


def prepare(audio, cutout, out):
    """Write out/audio.mp3 and out/cutout.png. Returns an error message or None."""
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


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a, **k):
        return None


def _github(url, accept="application/vnd.github+json"):
    """GET with the workflow's token. File downloads redirect to a storage
    address that must not be sent the token."""
    req = urllib.request.Request(url, headers={"Authorization": f"Bearer {os.environ['GH_TOKEN']}", "Accept": accept,
                                               "User-Agent": "yt-automation"})
    try:
        with urllib.request.build_opener(_NoRedirect).open(req, timeout=120) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        if e.code in (301, 302, 303, 307, 308):
            with urllib.request.urlopen(e.headers["Location"], timeout=300) as r:
                return r.read()
        raise


def collect(project_dir):
    note = project_dir / "upload.json"
    want = json.loads(note.read_text(encoding="utf-8"))
    base = f"{os.environ.get('GITHUB_API_URL', 'https://api.github.com')}/repos/{os.environ['GITHUB_REPOSITORY']}/releases"
    release = int(want["release"])
    assets, page = {}, 1
    while True:
        batch = json.loads(_github(f"{base}/{release}/assets?per_page=100&page={page}"))
        assets.update({a["name"]: a["url"] for a in batch})
        if len(batch) < 100:
            break
        page += 1
    with tempfile.TemporaryDirectory() as tmp:
        for kind in ("audio", "cutout"):
            with open(Path(tmp) / kind, "wb") as f:
                for i in range(int(want[kind])):
                    name = f"{kind}.{i:03d}"
                    if name not in assets:
                        sys.exit(f"Part of the upload is missing ({name}). Make the video again in the dashboard.")
                    f.write(_github(assets[name], "application/octet-stream"))
        error = prepare(Path(tmp) / "audio", Path(tmp) / "cutout", project_dir)
    if error:
        sys.exit(error)
    note.unlink()
    return release


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit("usage: python tools/speaker_files.py <lang>/<name>")
    print(collect(TOOLS.parent / "projects" / sys.argv[1]))
