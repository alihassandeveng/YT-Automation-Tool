"""The YouTube channels this tool can upload to, and each project's choice.

tools/channels.json is the public list -- names and ids only, NO secrets:

    [{"key": "default", "name": "EXTREME EARTH LIFE", "channel_id": "UC..."},
     {"key": "motivacion", "name": "Motivacion Diaria", "channel_id": "UC..."}]

Each channel's login (refresh token) lives in its own GitHub Actions secret:

    default     -> YT_REFRESH_TOKEN
    motivacion  -> YT_REFRESH_TOKEN_MOTIVACION

YT_CLIENT_ID / YT_CLIENT_SECRET are shared by all channels. Add a channel on the
dashboard's "New auto video" page, or with

    python tools/youtube_auth.py --channel motivacion

A project's settings are in projects/<lang>/<name>/video.json, e.g.
{"channel": "motivacion", "format": "speaker", "speaker": "...", "side": "left"}.
No file, or no "channel" in it, means the default channel.

    python tools/channels.py secret en/my-video   # secret name (used by auto.yml)
"""

import json
import re
import sys
import unicodedata
from pathlib import Path

TOOLS = Path(__file__).resolve().parent
CHANNELS_FILE = TOOLS / "channels.json"
SETTINGS_NAME = "video.json"
DEFAULT_KEY = "default"
KEY_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,39}$")


class ChannelError(RuntimeError):
    pass


def load():
    try:
        items = json.loads(CHANNELS_FILE.read_text(encoding="utf-8"))
    except FileNotFoundError:
        items = []
    except ValueError as e:
        raise ChannelError(f"{CHANNELS_FILE} isn't valid JSON: {e}") from None
    out = [c for c in items if isinstance(c, dict) and KEY_RE.match(str(c.get("key") or ""))]
    if not any(c["key"] == DEFAULT_KEY for c in out):
        out.insert(0, {"key": DEFAULT_KEY, "name": "Default channel", "channel_id": None})
    return out


def get(key):
    key = key or DEFAULT_KEY
    for c in load():
        if c["key"] == key:
            return c
    raise ChannelError(f"Unknown channel {key!r}. Known: {', '.join(c['key'] for c in load())}. "
                       f"Add it with  python tools/youtube_auth.py --channel {key}")


def secret_name(key):
    if key in (None, "", DEFAULT_KEY):
        return "YT_REFRESH_TOKEN"
    return "YT_REFRESH_TOKEN_" + key.upper().replace("-", "_")


def token_file(key):
    """This computer's saved login for a channel (git-ignored)."""
    if key in (None, "", DEFAULT_KEY):
        return TOOLS / "youtube_token.json"
    return TOOLS / f"youtube_token_{key}.json"


def save_channel(key, name, channel_id):
    """Add or update one entry of the public list."""
    if not KEY_RE.match(key or ""):
        raise ChannelError("A channel key may only use small letters, digits and '-', e.g. motivacion")
    items = load()
    for c in items:
        if c["key"] == key:
            c.update(name=name or c.get("name") or key, channel_id=channel_id or c.get("channel_id"))
            break
    else:
        items.append({"key": key, "name": name or key, "channel_id": channel_id})
    CHANNELS_FILE.write_text(json.dumps(items, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def key_for(name, channel_id):
    """The key of the channel somebody signed in to: its own if it's already in
    the list, else a new one made from its name."""
    items = load()
    for c in items:
        if c.get("channel_id") == channel_id:
            return c["key"]
    for c in items:  # listed by name before its id was known
        if not c.get("channel_id") and (c.get("name") or "").strip().casefold() == name.strip().casefold():
            return c["key"]
    plain = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    base = re.sub(r"[^a-z0-9]+", "-", plain).strip("-")[:36].strip("-") or "channel"
    key, n, used = base, 2, {c["key"] for c in items}
    while key in used:
        key, n = f"{base}-{n}", n + 1
    return key


def project_settings(project_dir):
    path = Path(project_dir) / SETTINGS_NAME
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except ValueError as e:
        raise ChannelError(f"{path} isn't valid JSON: {e}") from None
    if not isinstance(data, dict):
        raise ChannelError(f"{path} must be a JSON object")
    return data


def main():
    if len(sys.argv) != 3 or sys.argv[1] != "secret":
        sys.exit("usage: python tools/channels.py secret <lang>/<name>")
    try:
        key = project_settings(TOOLS.parent / "projects" / sys.argv[2]).get("channel")
        print(secret_name(get(key)["key"]))
    except ChannelError as e:
        sys.exit(f"ERROR: {e}")


if __name__ == "__main__":
    main()
