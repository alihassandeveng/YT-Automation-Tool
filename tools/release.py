"""The finished video on GitHub Releases, safe to run again.

    python tools/release.py publish <project> <tag> --title .. --notes .. --target <sha>
    python tools/release.py fetch   <project> <tag>     # second try: what is already done?
    python tools/release.py record  <project> <tag>     # keep youtube_upload.json there

publish: GitHub sometimes answers with an error although the file arrived, so
the release itself is checked, and a half-made one is removed and sent again.
fetch: brings back a video an earlier try already rendered (writes
VIDEO_READY=1 to GITHUB_ENV) and the record of a finished YouTube upload, so
nothing is rendered or uploaded twice.
Needs the gh program and GH_TOKEN.
"""

import argparse
import json
import os
import subprocess
import sys
import time
from pathlib import Path

PROJECTS = Path(__file__).resolve().parent.parent / "projects"
PART = 1900 * 1024 * 1024  # a release file may have 2 GB
RECORD = "youtube_upload.json"


def gh(*args, quiet=False):
    r = subprocess.run(["gh", *args], capture_output=True, text=True, encoding="utf-8", errors="replace")
    if r.returncode and not quiet:
        print(f"  gh {args[0]} {args[1]}: {(r.stderr or r.stdout).strip()[-400:]}", flush=True)
    return r


def look(tag):
    """The release as {"draft": bool, "files": {name: size}}, or None."""
    r = gh("release", "view", tag, "--json", "isDraft,assets", quiet=True)
    if r.returncode:
        return None
    d = json.loads(r.stdout)
    return {"draft": d["isDraft"], "files": {a["name"]: a["size"] for a in d["assets"] if a.get("state", "uploaded") == "uploaded"}}


def complete(rel, files):
    return bool(rel) and not rel["draft"] and all(rel["files"].get(f.name) == f.stat().st_size for f in files)


def split(video):
    """[video], or its parts plus a note on how to join them."""
    if video.stat().st_size <= PART:
        return [video]
    parts = []
    with open(video, "rb") as src:
        while True:
            left, part = PART, video.with_name(f"output.mp4.{len(parts):02d}.part")
            data = src.read(min(left, 1 << 24))
            if not data:
                break
            with open(part, "wb") as out:
                while data:
                    out.write(data)
                    left -= len(data)
                    data = src.read(min(left, 1 << 24)) if left else b""
            parts.append(part)
    note = video.with_name("HOW_TO_JOIN.txt")
    note.write_text("Download every part into one folder, then join them:\n"
                    f"  Windows (Command Prompt):  copy /b {'+'.join(p.name for p in parts)} output.mp4\n"
                    "  Mac/Linux:                 cat output.mp4.*.part > output.mp4\n", encoding="utf-8")
    return parts + [note]


def publish(folder, tag, title, notes, target, tries=4, wait=30):
    video = folder / "output.mp4"
    files = split(video)
    files += [folder / f for f in ("credits.txt", "render_report.json", "auto_pick_report.json") if (folder / f).exists()]
    try:
        for n in range(1, tries + 1):
            rel = look(tag)
            if complete(rel, files):
                print(f"Published: {tag}")
                return True
            if rel:  # half made by an earlier try of this same run
                gh("release", "delete", tag, "--yes", "--cleanup-tag")
            gh("release", "create", tag, *map(str, files), "--target", target, "--title", title, "--notes", notes)
            if complete(look(tag), files):
                print(f"Published: {tag}")
                return True
            if n < tries:
                print(f"  the release isn't complete yet; trying again in {wait * n} s ({n} of {tries})", flush=True)
                time.sleep(wait * n)
    finally:
        for f in files:
            if f.name.endswith(".part") or f.name == "HOW_TO_JOIN.txt":
                f.unlink(missing_ok=True)
    print("ERROR: GitHub didn't accept the finished video.")
    return False


def fetch(folder, tag):
    rel = look(tag)
    if not rel or rel["draft"]:
        print("Nothing from an earlier try.")
        return
    names = rel["files"]
    if RECORD in names:
        gh("release", "download", tag, "-p", RECORD, "-D", str(folder), "--clobber")
        print("The YouTube upload was already done.")
    parts = sorted(n for n in names if n.startswith("output.mp4.") and n.endswith(".part"))
    if not ("output.mp4" in names or (parts and "HOW_TO_JOIN.txt" in names)):
        return
    for n in (["output.mp4"] if "output.mp4" in names else parts) + [n for n in ("credits.txt", "render_report.json") if n in names]:
        gh("release", "download", tag, "-p", n, "-D", str(folder), "--clobber")
    video = folder / "output.mp4"
    if "output.mp4" not in names:
        with open(video, "wb") as out:
            for p in (folder / n for n in parts):
                if p.exists():
                    with open(p, "rb") as src:
                        while data := src.read(1 << 24):
                            out.write(data)
                    p.unlink()
    want = names.get("output.mp4") or sum(names[p] for p in parts)
    if not video.exists() or video.stat().st_size != want:
        video.unlink(missing_ok=True)
        print("The earlier video didn't download completely; rendering it again.")
        return
    print(f"The video was already rendered ({want / 1e6:,.0f} MB); using it.")
    if os.environ.get("GITHUB_ENV"):
        with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as f:
            f.write(f"VIDEO_READY=1\nRELEASE_TAG={tag}\n")


def record(folder, tag):
    f = folder / RECORD
    if f.exists() and look(tag):
        gh("release", "upload", tag, str(f), "--clobber")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("what", choices=["publish", "fetch", "record"])
    ap.add_argument("project")
    ap.add_argument("tag")
    ap.add_argument("--title", default="")
    ap.add_argument("--notes", default="")
    ap.add_argument("--target", default="")
    a = ap.parse_args()
    folder = PROJECTS / a.project
    if a.what == "publish":
        sys.exit(0 if publish(folder, a.tag, a.title or a.tag, a.notes, a.target) else 1)
    (fetch if a.what == "fetch" else record)(folder, a.tag)


if __name__ == "__main__":
    main()
