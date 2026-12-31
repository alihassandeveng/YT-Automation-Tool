"""The "speaker" format: a cutout of the speaker on one side; big captions and
a live audio wave on the other; the matched clips darkened behind.

Used when projects/<lang>/<name>/video.json has "format": "speaker":

    {"format": "speaker", "channel": "motivacion", "speaker": "Name shown",
     "watermark": "Channel name, top right",
     "side": "left", "accent": "#FFC400"}

with cutout.png (transparent background) and audio.mp3 next to it. Step 1
calls write_captions(); step 3 calls make_overlay() and video_filters().
All measurements are for a 1920x1080 frame and scale with it.
"""

import re

from PIL import Image, ImageDraw, ImageFilter

from channels import project_settings
from common import (_cap_hold, _get_font, ass_header, caption_style, format_ass_time, group_captions,
                    long_gap_starts, rgb_to_ass_color)

DEFAULT_ACCENT = "#FFC400"
W, H = 1920, 1080
CUTOUT_W, CUTOUT_H = 750, 860        # the cutout's largest size
CUTOUT_CENTER = 450                  # from its own edge of the frame
TEXT_CENTER = 1360                   # caption centre when the speaker is on the left
TEXT_W = 980
CAPTION_Y, CAPTION_SIZE = 430, 92
WAVE_W, WAVE_H, WAVE_Y, BARS = 600, 110, 760, 40
DARK_MIN, DARK_MAX = 60, 145         # darkening over the clips (0-255): speaker side, caption side
NAME_Y, NAME_SIZE = 965, 44
MARK_MARGIN, MARK_SIZE, MARK_OPACITY = 48, 40, 0.6  # channel name, top right corner


def settings(project_dir):
    """This project's speaker settings with defaults, or None for any other format."""
    s = project_settings(project_dir)
    if s.get("format") != "speaker":
        return None
    accent = str(s.get("accent") or DEFAULT_ACCENT)
    return {
        "side": "right" if s.get("side") == "right" else "left",
        "accent": accent if re.fullmatch(r"#[0-9A-Fa-f]{6}", accent) else DEFAULT_ACCENT,
        "speaker": " ".join(str(s.get("speaker") or "").split())[:60],
        "watermark": " ".join(str(s.get("watermark") or "").split())[:60],
    }


def _text_x(cfg):
    return TEXT_CENTER if cfg["side"] == "left" else W - TEXT_CENTER


# ---------------------------------------------------------------- captions
def _ass_text(s):
    return s.replace("\\", "/").replace("{", "(").replace("}", ")")


def break_lines(texts, font, max_width):
    """Word indices per line: as few lines as fit, evened out so a lone word
    isn't left at the end."""
    def width(idx):
        return font.getlength(" ".join(texts[i] for i in idx))

    def fill(limit):
        lines = [[0]]
        for i in range(1, len(texts)):
            if width(lines[-1] + [i]) <= limit:
                lines[-1].append(i)
            else:
                lines.append([i])
        return lines

    best = fill(max_width)
    limit = max_width
    while limit > max_width * 0.5:
        limit -= max_width * 0.05
        tighter = fill(limit)
        if len(tighter) != len(best):
            break
        best = tighter
    return best


def write_captions(words, sentence_ends, path, cfg, lang):
    """captions.ass: a few big words at a time, the spoken one in the accent
    colour, plus the speaker's and the channel's name if given. Returns the number of cards."""
    style = dict(caption_style(lang), font_size=CAPTION_SIZE)
    font = _get_font(style["font_path"], CAPTION_SIZE)
    # break at the real sentence ends ("raw" keeps the punctuation)
    cards = group_captions(words, sentence_ends, max_chars=34, max_words=7, max_duration=4.0)
    pauses = long_gap_starts(words)
    accent = rgb_to_ass_color(cfg["accent"])
    x = _text_x(cfg)
    flat = [w for c in cards for w in c["words"]]
    n = 0
    with open(path, "w", encoding="utf-8-sig") as f:
        f.write(ass_header(style, outline_width=5, alignment=5, width=W, height=H))
        if cfg["speaker"]:
            f.write(f"Dialogue: 0,{format_ass_time(0)},9:59:59.00,Default,,0,0,0,,"
                    f"{{\\an5\\pos({x},{NAME_Y})\\fs{NAME_SIZE}\\bord2}}{_ass_text(cfg['speaker'])}\n")
        if cfg["watermark"]:
            f.write(f"Dialogue: 0,{format_ass_time(0)},9:59:59.00,Default,,0,0,0,,"
                    f"{{\\an9\\pos({W - MARK_MARGIN},{MARK_MARGIN})\\fs{MARK_SIZE}\\bord2"
                    f"\\alpha&H{round(255 * (1 - MARK_OPACITY)):02X}&}}{_ass_text(cfg['watermark'])}\n")
        for card in cards:
            texts = [_ass_text(w.get("raw") or w["text"]) for w in card["words"]]
            lines = break_lines(texts, font, TEXT_W)
            for i, w in enumerate(card["words"]):
                n += 1
                natural = flat[n]["start"] if n < len(flat) else w["end"]
                end = _cap_hold(w["end"], natural, pauses)
                body = "\\N".join(
                    " ".join(f"{{\\c{accent}}}{texts[j]}{{\\c&H00FFFFFF}}" if j == i else texts[j] for j in line)
                    for line in lines)
                f.write(f"Dialogue: 0,{format_ass_time(w['start'])},{format_ass_time(end)},Default,,0,0,0,,"
                        f"{{\\an5\\pos({x},{CAPTION_Y})}}{body}\n")
    return len(cards)


# ---------------------------------------------------------------- picture
def prepare_cutout(src, dest, max_height=1600):
    """Check an uploaded image really has a transparent background, trim the
    empty border and save it. Raises ValueError with a plain message."""
    try:
        with Image.open(src) as im:
            if im.width * im.height > 60_000_000:
                raise ValueError("The cutout image is too large. Use one under 60 megapixels.")
            im = im.convert("RGBA")
    except ValueError:
        raise
    except Exception:
        raise ValueError("The cutout couldn't be read. Save it as a PNG and try again.") from None
    alpha = im.getchannel("A")
    see_through = sum(alpha.histogram()[:32]) / (im.width * im.height)
    if see_through < 0.02:
        raise ValueError("The cutout has no transparent background. Remove the background first "
                         "(for example with remove.bg or Canva) and save it as a PNG.")
    box = alpha.point(lambda a: 255 if a > 24 else 0).getbbox()
    if not box:
        raise ValueError("The cutout image is completely transparent.")
    im = im.crop(box)
    if im.height > max_height:
        im = im.resize((max(1, round(im.width * max_height / im.height)), max_height), Image.LANCZOS)
    im.save(dest, "PNG", optimize=True)
    return im.size


def make_overlay(project_dir, cfg, width, height, tmp_dir):
    """Two pictures for the final pass: overlay.png (darkening + the cutout with
    a soft shadow) and bars.png (cuts the wave into bars)."""
    cutout_path = project_dir / "cutout.png"
    if not cutout_path.exists():
        raise SystemExit(f"Missing {cutout_path} -- the speaker format needs a cutout.")
    k = width / W
    left = cfg["side"] == "left"

    # darker towards the captions, so they read over any clip
    ramp = Image.new("L", (256, 1))
    for i in range(256):
        t = i / 255 if left else 1 - i / 255
        ramp.putpixel((i, 0), round(DARK_MIN + (DARK_MAX - DARK_MIN) * min(1.0, t * 1.5)))
    overlay = Image.new("RGBA", (width, height), (6, 8, 14, 255))
    overlay.putalpha(ramp.resize((width, height), Image.BICUBIC))

    with Image.open(cutout_path) as im:
        cut = im.convert("RGBA")
    scale = min(CUTOUT_W * k / cut.width, CUTOUT_H * k / cut.height)
    cut = cut.resize((max(1, round(cut.width * scale)), max(1, round(cut.height * scale))), Image.LANCZOS)
    centre = CUTOUT_CENTER * k if left else width - CUTOUT_CENTER * k
    pos = (round(centre - cut.width / 2), height - cut.height)
    shape = Image.new("L", (width, height), 0)
    shape.paste(cut.getchannel("A"), pos)
    shadow = Image.new("RGBA", (width, height), (0, 0, 0, 255))
    shadow.putalpha(shape.filter(ImageFilter.GaussianBlur(26 * k)).point(lambda a: round(a * 0.75)))
    overlay = Image.alpha_composite(overlay, shadow)
    person = Image.new("RGBA", (width, height), (0, 0, 0, 0))
    person.paste(cut, pos)
    overlay = Image.alpha_composite(overlay, person)
    overlay_path = tmp_dir / "overlay.png"
    overlay.save(overlay_path)

    bw, bh = _even(WAVE_W * k), _even(WAVE_H * k)
    bars = Image.new("L", (bw, bh), 0)
    draw = ImageDraw.Draw(bars)
    step = bw / BARS
    for i in range(BARS):
        draw.rectangle([round(i * step + step * 0.22), 0, round(i * step + step * 0.78), bh], fill=255)
    bars_path = tmp_dir / "bars.png"
    bars.save(bars_path)
    return overlay_path, bars_path


def _even(v):
    return max(2, round(v / 2) * 2)


def video_filters(cfg, width, fps, overlay_arg, bars_arg, ass_arg):
    """filter_complex parts: [0:v] (clips) + [1:a] (voice) -> [vout].

    overlay_arg and bars_arg are the two pictures' paths, escaped for a filter.
    They are read by movie= inside the graph, not as -i inputs: ffmpeg rebuilds
    the graph when a clip's colour format changes, and a one-picture input is
    already used up by then, so the cutout vanished for the rest of the video.
    movie= opens the picture again on every rebuild."""
    k = width / W
    bw, bh = _even(WAVE_W * k), _even(WAVE_H * k)
    r, g, b = (int(cfg["accent"][i:i + 2], 16) for i in (1, 3, 5))
    x, y = round(_text_x(cfg) * k - bw / 2), round(WAVE_Y * k)
    # One sample column per bar, drawn small and blown up so each is a solid
    # bar; the wave's brightness becomes the transparency of the accent colour.
    return [
        f"[1:a]aformat=channel_layouts=mono,dynaudnorm=f=200:g=11,volume=2.5,"
        f"showwaves=s={BARS}x{bh}:mode=cline:rate={fps}:colors=white:draw=full:scale=sqrt,"
        f"format=gray,scale={bw}:{bh}:flags=neighbor[wv]",
        f"movie={bars_arg},format=gray[bars]",
        f"movie={overlay_arg}[person]",
        "[wv][bars]blend=all_mode=multiply:eof_action=repeat,split[wa][wb]",
        f"[wa]format=rgb24,lutrgb=r={r}:g={g}:b={b}[wc]",
        "[wc][wb]alphamerge[wave]",
        f"[0:v][person]overlay=0:0:eof_action=repeat[base]",
        f"[base][wave]overlay={x}:{y}:eof_action=pass[mix]",
        f"[mix]{ass_arg},format=yuv420p[vout]",
    ]
