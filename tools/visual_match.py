"""Eyes for the auto-matcher: plan each shot, then judge clips by LOOKING.

step2_pick_clips.py searches Pexels / Pixabay and picks a clip per shot. This
module gives it

  video_topic()  what the whole video is about, from the full script, so a clip
                 can be refused for belonging to another topic
  plan_scene()   per shot: what the camera shows, and short English searches
                 that stock libraries can answer (the script may be in any
                 language; idioms are never searched literally)
  judge()        scores candidates from their thumbnails, not their captions

Everything uses the Gemini key the matcher already has. No images are generated.
"""

import io
import json
import re
import threading
import urllib.error
import urllib.request
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor

USER_AGENT = "Mozilla/5.0 (compatible; VideoPipeline/1.0)"
THUMB_WIDTH = 384
_CACHE_MAX = 600
_cache, _lock = OrderedDict(), threading.Lock()


def small(url):
    """The same picture in a small size, so 18 of them load in a moment."""
    if "images.pexels.com/" in url:
        return url.split("?")[0] + f"?auto=compress&cs=tinysrgb&w={THUMB_WIDTH}"
    if "cdn.pixabay.com/video/" in url:
        return re.sub(r"_(?:large|medium|small)\.jpg$", "_tiny.jpg", url)
    return url


def thumb_bytes(url):
    """A thumbnail as a small JPEG, or None. Kept in memory for this run."""
    if not url:
        return None
    with _lock:
        if url in _cache:
            _cache.move_to_end(url)
            return _cache[url]
    data = None
    try:
        from PIL import Image
        for address in dict.fromkeys((small(url), url)):
            try:
                with urllib.request.urlopen(urllib.request.Request(address, headers={"User-Agent": USER_AGENT}), timeout=12) as r:
                    raw = r.read(6 * 1024 * 1024)
                break
            except urllib.error.HTTPError:
                raw = b""  # no small size: take the normal one
        with Image.open(io.BytesIO(raw)) as im:
            im = im.convert("RGB")
            im.thumbnail((THUMB_WIDTH, THUMB_WIDTH))
            out = io.BytesIO()
            im.save(out, "JPEG", quality=80)
            data = out.getvalue()
    except Exception:
        data = None  # judged from its caption instead
    with _lock:
        _cache[url] = data
        while len(_cache) > _CACHE_MAX:
            _cache.popitem(last=False)
    return data


def _ask(system, user, keys, images=None, max_tokens=4000, temperature=0.1):
    from llm_client import complete, strip_reasoning
    from semantic_timeline import _extract_json
    err = None
    for _ in range(2):  # a cut-off reply is usually a one-off
        reply = complete([{"role": "system", "content": system}, {"role": "user", "content": user, "images": images or []}],
                         keys, temperature=temperature, max_tokens=max_tokens, verbose=False)
        try:
            data = _extract_json(strip_reasoning(reply))
            if isinstance(data, dict):
                return data
        except (ValueError, json.JSONDecodeError) as e:
            err = e
    raise ValueError(f"reply unparseable after retry: {err}")


# ------------------------------------------------------------------ the topic
TOPIC_SYSTEM = """You brief a stock-footage researcher. Read the narration of one video and answer in English.
STRICT JSON only:
{"topic":"what the whole video is about, one plain sentence",
 "world":"the people, places, objects and era that belong in this video, max 30 words",
 "era":"only for a video about the past: the years and how things from then look different from later ones, max 20 words (e.g. 1900-1915: tall open cars, brass lamps, thin spoked wheels; not 1930s-50s cars). Empty for today's subjects",
 "off_topic":["4-8 kinds of footage that would look wrong in it, even if a word in the script matches"],
 "safe_queries":["5 stock-video searches of 2-3 English words, broad but clearly on this topic, that surely return real footage"]}"""


def video_topic(script, keys):
    d = _ask(TOPIC_SYSTEM, "NARRATION:\n" + script[:9000], keys, max_tokens=1500)
    return {"topic": _line(d.get("topic"), 300), "world": _line(d.get("world"), 300), "era": _line(d.get("era"), 200),
            "off_topic": _lines(d.get("off_topic"), 8), "safe_queries": _lines(d.get("safe_queries"), 5, 60)}


def _line(v, limit=200):
    return " ".join(str(v or "").split())[:limit]


def _lines(v, n, limit=120):
    return [x for x in (_line(i, limit) for i in (v if isinstance(v, list) else [])) if x][:n]


# ------------------------------------------------------------------- the plan
PLAN_SYSTEM = """You are a documentary editor choosing REAL stock footage from Pexels and Pixabay.
For every shot say what the viewer should see while those exact words are spoken, and how to find it.

- Show what the words MEAN in this video. Never search an idiom or a comparison literally: "curled like snakes" about a car horn is the horn, not snakes; "a storm of emotions" is a person, not weather; "fishing for a partner" is someone dating, not a fishing rod.
- Silent test: a viewer with the sound off, who knows only the topic, must feel that every shot belongs to this video. If a shot would make them think it is about something else, plan another one.
- Every shot must belong to the topic of the video.
- Stock libraries have no named people, historic events or exact models. Ask for the closest thing that is really filmed: a named 1907 car becomes a vintage car; a named battle becomes old soldiers or an old map.
- An abstract sentence needs a concrete human moment that expresses it: a face, a gesture, two people, a place.
- When an ERA is given, every shot shows that era, and at least three queries of each shot carry a word for it (antique, 1900s, brass era, medieval...).
- Neighbouring shots must not show the same picture: change the subject, distance or moment, but keep the same world.
- queries: 5 per shot, ENGLISH ONLY whatever the language of the script, 2-4 words, nouns and actions a camera can see. The first is the most exact, the last is broad but still on topic. No names, no abstract words.
- reject: what a search for this could wrongly return.

STRICT JSON only: {"shots":[{"n":1,"show":"one sentence","subject":"2-4 words","queries":["","","","",""],"reject":["",""]}]}
Exactly one entry for every shot, in order."""


def plan_scene(scene, topic, keys, before="", after=""):
    """[{show, subject, queries, reject}] aligned with the scene's shots (or one
    entry for a scene without shots)."""
    shots = scene.get("shots") or [scene]
    lines = [f"TOPIC OF THE VIDEO: {topic.get('topic', '')}", f"BELONGS IN IT: {topic.get('world', '')}"]
    if topic.get("era"):
        lines.append(f"ERA: {topic['era']}")
    if topic.get("off_topic"):
        lines.append("OFF TOPIC: " + "; ".join(topic["off_topic"]))
    if before:
        lines.append(f"\nSaid just before: \"{before[-300:]}\"")
    lines.append(f"\nTHIS PART: \"{scene.get('text', '')}\"")
    if after:
        lines.append(f"Said just after: \"{after[:200]}\"")
    lines.append("\nSHOTS:")
    for i, s in enumerate(shots, 1):
        lines.append(f"{i}. ({float(s.get('duration') or 0):.0f}s) \"{s.get('text') or ''}\"")
        idea = s.get("visual") or ""
        if idea and not idea.startswith("Continuing from:"):
            lines.append(f"   first idea (drop it if it takes a figure of speech literally): {idea[:200]}")
    d = _ask(PLAN_SYSTEM, "\n".join(lines), keys, max_tokens=600 + 260 * len(shots), temperature=0.3)
    by_n = {}
    for i, p in enumerate(d.get("shots") or [], 1):
        if isinstance(p, dict):
            try:
                n = int(p.get("n") or i)
            except (TypeError, ValueError):
                n = i
            qs = [q for q in (clean_query(q) for q in _lines(p.get("queries"), 6, 80)) if q]
            if qs and _line(p.get("show")):
                by_n.setdefault(n, {"show": _line(p.get("show"), 260), "subject": _line(p.get("subject"), 60),
                                    "queries": list(dict.fromkeys(qs)), "reject": _lines(p.get("reject"), 6, 80)})
    return [by_n.get(i) for i in range(1, len(shots) + 1)]


def clean_query(q):
    words = re.findall(r"[a-z0-9][a-z0-9'-]*", q.lower())
    return " ".join(dict.fromkeys(words[:5]))


# ------------------------------------------------------------------ the judge
JUDGE_SYSTEM = """You are a strict documentary editor. You SEE one frame of each candidate stock clip.
Decide which could play while the narration is spoken. Trust the picture, not the caption.

For each candidate:
- "sees": what is really in the frame, max 8 words
- "on_topic": true only if it belongs in a video about this topic. A clip that merely shares a word with the narration, or comes from another world, trade, animal, sport or era, is false. A figure of speech shown literally (a fishing rod for "fishing for a partner") is false.
- "planned_action": true only if the planned action or situation itself is visible, not just the same kind of people or place
- "era_ok": false if the briefing gives an ERA and what is seen is clearly from another time (a 1950s car in a video about 1905); otherwise true
- "verdict" and "score" 0-100:
  "strong" 80-97: shows the planned subject and moment
  "ok" 62-79: the planned main subject is really there, in the right world; a detail or the action differs. If the plan is about people, people must be visible (a cup on a table is not a conversation)
  "weak" 30-50: only the mood or theme fits
  "wrong" 0-25: off topic, another subject, contradicts the narration, or the wrong era (modern cars, phones or streets in a historic scene; a period costume in a modern one)

Also "wrong": big text, captions, a logo or watermark across the picture, a plain or green background, a screen recording, or a cartoon/3D render when real footage is asked for.
A beautiful clip of something else is wrong. An ordinary clip of the right thing is strong. Judge each one alone.

STRICT JSON only: {"scores":[{"id":"C1","sees":"","on_topic":true,"planned_action":true,"era_ok":true,"verdict":"ok","score":70}]}
Every candidate exactly once."""


def judge(brief, listing, batch, keys):
    """{"C1": (score, verdict, sees)}; None when too few pictures loaded, so the
    caller uses its caption judge instead."""
    with ThreadPoolExecutor(max_workers=8) as ex:
        pics = list(ex.map(lambda c: thumb_bytes(c.get("thumb")), batch))
    if sum(1 for p in pics if p) < max(1, len(batch) * 0.5):
        return None
    images = [(f"C{i}:", p) for i, p in enumerate(pics, 1) if p]
    user = brief + "\n\nCANDIDATES (captions can be wrong or missing):\n" + "\n".join(listing) + "\n\nTheir pictures follow."
    d = _ask(JUDGE_SYSTEM, user, keys, images=images, max_tokens=5000)
    out = {}
    for s in d.get("scores") or []:
        if not isinstance(s, dict):
            continue
        try:
            score = max(0, min(100, int(float(s.get("score")))))
        except (TypeError, ValueError):
            continue
        verdict = str(s.get("verdict") or "").strip().lower()
        if s.get("on_topic") is False:
            verdict = "wrong"
        elif verdict == "strong" and s.get("planned_action") is False:
            verdict = "ok"  # right people, but not doing what is said
        if s.get("era_ok") is False and verdict in ("strong", "ok"):
            verdict, score = "weak", 45  # right kind of thing, wrong time
        lo, hi = {"wrong": (0, 25), "weak": (30, 50), "ok": (60, 79), "strong": (80, 97)}.get(verdict, (0, 59))
        cid = str(s.get("id") or "").strip().upper().rstrip(":")
        i = int(cid[1:]) if re.fullmatch(r"C\d+", cid) else 0
        if 1 <= i <= len(batch):
            if not pics[i - 1]:
                hi = min(hi, 55)  # nobody saw it: never a confident pick
                lo = min(lo, hi)
            out[cid] = (max(lo, min(hi, score)), verdict or "ok", _line(s.get("sees"), 80))
    return out
