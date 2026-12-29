"""Fill a gap with a clip the same video already uses close by.

Last resort of the cloud run: a scene nothing was found for, or a picked clip
its stock site has deleted since, must not stop a whole video. The borrowed
clip is on topic (it was picked for the next sentence) and marked weak, so the
video is still flagged for a look.
"""

TIMING = ("share_seconds", "shot_index", "shot_start", "shot_end", "shot_word_from", "shot_word_to", "shot_text")


def items_of(sel):
    return [i for i in ((sel.get("items") or []) if sel.get("type") == "multi" else [sel]) if i]


def nearby(selections, index, usable=lambda item: True, limit=6):
    """Usable clips of the closest scenes, nearest first, no clip twice."""
    out, seen = [], set()
    for k in sorted((k for k in selections if int(k) != index), key=lambda k: (abs(int(k) - index), int(k))):
        for item in items_of(selections[k]):
            if item.get("file") and item["file"] not in seen and usable(item):
                seen.add(item["file"])
                out.append(item)
                if len(out) >= limit:
                    return out
    return out


def lend(item, why):
    """A copy of `item` without the timing of the place it came from."""
    new = {k: v for k, v in item.items() if k not in TIMING and k not in ("scene_index", "query", "planned")}
    return dict(new, weak_match=True, match_score=0, match_reason=why)


def fill_scene(selections, scene):
    """A selection for a scene without one, or None when there is nothing to borrow."""
    shots = scene.get("shots") or []
    pool = nearby(selections, scene["index"])
    if not pool:
        return None
    why = "No clip was found for this scene; one from a scene nearby is shown."
    items = []
    for i in range(max(1, min(len(shots), len(pool)))):
        item = lend(pool[i], why)
        item["share_seconds"] = round(scene.get("duration", 0) / max(1, min(len(shots), len(pool))), 3)
        items.append(item)
    return {"scene_index": scene["index"], "type": "multi", "items": items, "query": scene.get("query"),
            "auto_matched": True, "soft_match": True, "heuristic": True, "ai_generated": False, "match_score": 0}


def replace_unusable(selections, usable, limit):
    """Swap unusable clips (deleted at the stock site) for a neighbour's.
    Returns how many; 0 and no change when there are more than `limit`."""
    bad = [(k, n) for k, sel in selections.items() for n, i in enumerate(items_of(sel)) if not usable(i)]
    if not bad or len(bad) > limit:
        return 0
    done = 0
    for k, n in bad:
        sel = selections[k]
        old = items_of(sel)[n]
        pool = [i for i in items_of(sel) if usable(i)] or nearby(selections, int(k), usable, 1)
        if not pool:
            continue
        new = lend(pool[0], "The picked clip is no longer available; one from nearby is shown.")
        new.update({t: old[t] for t in TIMING if t in old})
        if sel.get("type") == "multi":
            sel["items"][sel["items"].index(old)] = new
        else:
            selections[k] = dict(new, scene_index=int(k), query=sel.get("query"))
        done += 1
    return done
