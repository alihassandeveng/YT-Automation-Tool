"""Backend of the "Add or connect a channel" panel on the /auto page.

The same Google sign-in as tools/youtube_auth.py, without the terminal:

    info()        is the Google client file here already?
    save_client() keep an uploaded client_secret*.json (git-ignored)
    start()       -> the Google link to open
    finish()      <- the address of the page Google ends on. Finds out which
                  channel it is, saves the login on this machine, adds the
                  channel to tools/channels.json and pushes that list, and
                  returns the one GitHub secret the user has to add.

The dashboard never writes GitHub secrets itself. The secret value is only
ever in finish()'s answer; no other request returns it.
"""

import json
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import auto_api  # noqa: E402
import channels  # noqa: E402
import youtube_auth as auth  # noqa: E402

CLIENT_FILE = channels.TOOLS / "client_secret_dashboard.json"
SIGNIN_TTL = 30 * 60
_pending = {}  # state -> sign-in waiting for its answer
_lock = threading.Lock()


def _client():
    """(client_id, client_secret) or None. The first channel's own login comes
    first: every channel must use the same client as the GitHub secrets."""
    try:
        d = json.loads(channels.token_file(channels.DEFAULT_KEY).read_text(encoding="utf-8"))
        return d["client_id"], d["client_secret"]
    except (OSError, ValueError, KeyError, TypeError):
        pass
    for f in auth.client_files():
        try:
            return auth.load_client(f)
        except auth.LinkError:
            continue
    return None


def info():
    slug = auto_api.repo_slug()
    return {"ok": True, "client": _client() is not None,
            "check_url": f"https://github.com/{slug}/actions/workflows/yt-check.yml" if slug else None}


def save_client(body):
    text = str(body.get("text") or "")
    if len(text) > 20000:
        return {"ok": False, "error": "That isn't the Google client file."}
    try:
        auth.parse_client(text)
    except auth.LinkError as e:
        return {"ok": False, "error": str(e)}
    CLIENT_FILE.write_text(text, encoding="utf-8")
    return {"ok": True}


def start():
    client = _client()
    if not client:
        return {"ok": False, "error": "Add the Google client file first."}
    s = auth.start_signin(client, auth.PASTE_REDIRECT)
    s["at"] = time.time()
    with _lock:
        for k in [k for k, v in _pending.items() if time.time() - v["at"] > SIGNIN_TTL]:
            del _pending[k]
        _pending[s["state"]] = s
    return {"ok": True, "url": s["url"]}


def finish(body):
    try:
        answer = auth.parse_answer(str(body.get("address") or ""))
        with _lock:
            s = _pending.get(answer.get("state"))
            if s and time.time() - s["at"] <= SIGNIN_TTL:
                del _pending[answer["state"]]  # a Google code works once
            else:
                s = None
        if not s:
            raise auth.LinkError("That address is from an older sign-in. Click \"Sign in with Google\" again "
                                 "and copy the new address.")
        login = auth.finish_signin(s, answer)
        if not login["channel_id"]:
            raise auth.LinkError(f"Signed in, but couldn't read the channel: {login['problem']}. Nothing was saved.")
        with auto_api._create_lock:  # not while a video is being pushed
            key = channels.key_for(login["channel"], login["channel_id"])
            auth.save_login(key, login)
            pushed, msg = auth.publish_channel_list()
    except (auth.LinkError, channels.ChannelError) as e:
        return {"ok": False, "error": str(e)}
    slug = auto_api.repo_slug()
    return {"ok": True, "key": key, "name": login["channel"], "channel_id": login["channel_id"],
            "secret": channels.secret_name(key), "value": login["refresh_token"],
            "secrets_url": f"https://github.com/{slug}/settings/secrets/actions" if slug else None,
            "new_secret_url": f"https://github.com/{slug}/settings/secrets/actions/new" if slug else None,
            "check_url": info()["check_url"], "pushed": pushed, "push_error": None if pushed else msg}
