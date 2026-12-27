"""The small red Subscribe button in the top left corner, moving all video long.

It floats gently, a hand clicks it, it turns into "Subscribed" with a ringing
bell, then it starts again. Every frame is drawn here (no picture files, nothing
generated), at three times the size and shrunk so the edges are smooth.

On by default. "subscribe": false in a project's video.json turns it off, and
so does step3_render_video.py --no-subscribe.
"""

import math

from PIL import Image, ImageChops, ImageDraw, ImageFilter

from channels import project_settings
from common import _get_font, caption_style

WORDS = {"en": ("Subscribe", "Subscribed"), "es": ("Suscríbete", "Suscrito")}
SECONDS = 9.0                 # one round; it repeats without a visible seam
MARGIN_X, MARGIN_Y = 44, 40   # button to the frame's edges, for 1080 lines
HEIGHT, PAD = 66, 34          # the button, and room around it for shadow and hand
RED, GREY = (255, 0, 0), (242, 242, 242)
SS = 3                        # drawn this much larger, then shrunk
ARRIVE, CLICK, BACK = 3.2, 4.2, 8.0  # seconds: hand comes, clicks, button returns


def wanted(project_dir):
    return project_settings(project_dir).get("subscribe") is not False


def _ease(t):
    t = min(1.0, max(0.0, t))
    return t * t * (3 - 2 * t)


def _tint(mask, rgb, strength=1.0):
    im = Image.new("RGBA", mask.size, (*rgb, 0))
    im.putalpha(mask.point(lambda a: round(a * strength)) if strength < 1 else mask)
    return im


def _pill(size, box):
    m = Image.new("L", size, 0)
    ImageDraw.Draw(m).rounded_rectangle(box, radius=(box[3] - box[1]) / 2, fill=255)
    return m


def _hand(h):
    """White pointing hand with a dark outline; the fingertip is at (x, 0)."""
    u = h / 100
    m = Image.new("L", (round(96 * u), round(118 * u)), 0)
    d = ImageDraw.Draw(m)

    def r(x0, y0, x1, y1, rad):
        d.rounded_rectangle([v * u for v in (x0, y0, x1, y1)], radius=rad * u, fill=255)
    r(30, 8, 46, 80, 8)                                       # pointing finger
    r(44, 40, 59, 80, 7); r(57, 44, 72, 82, 7); r(70, 50, 84, 84, 7)   # folded fingers
    r(30, 58, 84, 106, 16)                                    # palm
    d.line([(15 * u, 62 * u), (38 * u, 90 * u)], fill=255, width=round(15 * u))  # thumb
    d.ellipse([7.5 * u, 54.5 * u, 22.5 * u, 69.5 * u], fill=255)
    k = max(3, round(4 * u) * 2 + 1)
    out = _tint(m.filter(ImageFilter.MaxFilter(k)), (25, 25, 25))
    out.alpha_composite(_tint(m, (255, 255, 255)))
    d = ImageDraw.Draw(out)
    for x in (45, 58, 71):                                    # lines between the fingers
        d.line([(x * u, 56 * u), (x * u, 74 * u)], fill=(25, 25, 25, 255), width=max(1, round(2.6 * u)))
    return out, 38 * u, 5 * u


def _bell(h, rgb):
    u = h / 100
    m = Image.new("L", (round(h), round(h)), 0)
    d = ImageDraw.Draw(m)
    d.ellipse([44 * u, 4 * u, 56 * u, 18 * u], fill=255)
    d.pieslice([20 * u, 12 * u, 80 * u, 76 * u], 180, 360, fill=255)
    d.polygon([(x * u, y * u) for x, y in ((20, 43), (80, 43), (81, 62), (92, 78), (8, 78), (19, 62))], fill=255)
    d.pieslice([38 * u, 70 * u, 62 * u, 96 * u], 0, 180, fill=255)
    return _tint(m, rgb)


def make_frames(out_dir, lang, width, height, fps):
    """Draw one round as out_dir/0000.png... Returns (pattern, x, y)."""
    k = min(width, height) / 1080
    s = k * SS
    font = _get_font(caption_style("en")["font_path"], round(29 * s))
    before, after = WORDS.get(lang, WORDS["en"])
    icon_w, gap, side = 41 * s, 13 * s, 24 * s
    text_w = max(font.getlength(before), font.getlength(after))
    bw, bh = round(side * 2 + icon_w + gap + text_w), round(HEIGHT * s)
    pad = round(PAD * s)
    size = (bw + pad * 2, bh + pad * 2 + round(14 * s))
    box = (pad, pad, pad + bw, pad + bh)
    mid = pad + bh / 2
    shape = _pill(size, box)
    shadow = _tint(ImageChops.offset(shape, 0, round(5 * s)).filter(ImageFilter.GaussianBlur(8 * s)), (0, 0, 0), 0.42)

    def label(word, rgb):
        w = icon_w + gap + font.getlength(word)
        x = pad + (bw - w) / 2
        im = Image.new("RGBA", size, (*rgb, 0))
        ImageDraw.Draw(im).text((x + icon_w + gap, mid), word, font=font, fill=(*rgb, 255), anchor="lm")
        return im, x

    red = shadow.copy()
    red.alpha_composite(_tint(shape, RED))
    words, x = label(before, (255, 255, 255))
    d = ImageDraw.Draw(words)                                 # white screen, red play mark
    ih = 29 * s
    d.rounded_rectangle([x, mid - ih / 2, x + icon_w, mid + ih / 2], radius=8 * s, fill=(255, 255, 255, 255))
    cx = x + icon_w / 2 + 1.5 * s
    d.polygon([(cx - 6.5 * s, mid - 8 * s), (cx - 6.5 * s, mid + 8 * s), (cx + 7.5 * s, mid)], fill=(*RED, 255))
    red.alpha_composite(words)

    dark = (15, 15, 15)
    grey = shadow.copy()
    grey.alpha_composite(_tint(shape, GREY))
    words, bell_x = label(after, dark)
    grey.alpha_composite(words)
    bell = _bell(34 * s, dark)
    hand, tip_x, tip_y = _hand(50 * s)

    out_dir.mkdir(parents=True, exist_ok=True)
    n = round(SECONDS * fps)
    small = (round(size[0] / SS), round(size[1] / SS))
    for i in range(n):
        t = i / fps
        subscribed = _ease((t - CLICK - 0.08) / 0.22) * (1 - _ease((t - BACK) / 0.4))
        im = red if subscribed <= 0 else grey.copy() if subscribed >= 1 else Image.blend(red, grey, subscribed)
        im = im.copy()
        if subscribed > 0:                                    # the bell rings, then rests
            ring = t - CLICK - 0.3
            angle = 20 * math.sin(ring * 17) * math.exp(-ring * 1.5) if ring > 0 else 0
            b = bell.rotate(angle, Image.BICUBIC, center=(bell.width / 2, bell.height * 0.1))
            if subscribed < 1:
                b.putalpha(b.getchannel("A").point(lambda a: round(a * subscribed)))
            im.alpha_composite(b, (round(bell_x + 3 * s), round(mid - bell.height / 2)))
        shine = (t - 1.0) / 0.9                               # a light passes over the red
        if 0 < shine < 1:
            m = Image.new("L", size, 0)
            sx = pad - 60 * s + shine * (bw + 120 * s)
            ImageDraw.Draw(m).polygon([(sx, pad), (sx + 34 * s, pad), (sx + 10 * s, pad + bh), (sx - 24 * s, pad + bh)], fill=70)
            im.alpha_composite(_tint(ImageChops.multiply(m.filter(ImageFilter.GaussianBlur(6 * s)), shape), (255, 255, 255)))
        # always a little alive: two soft beats and a slow float per round
        beat = 0.035 * max(0.0, math.sin(2 * math.pi * t / SECONDS * 4)) ** 2
        press = -0.07 * math.exp(-((t - CLICK) / 0.09) ** 2)
        z = 1 + beat + press
        dx = 0.0
        dy = 3.2 * s * math.sin(2 * math.pi * t / SECONDS * 3)
        c = (pad + bw / 2, mid)
        im = im.transform(size, Image.AFFINE, (1 / z, 0, c[0] - (c[0] + dx) / z, 0, 1 / z, c[1] - (c[1] + dy) / z), Image.BICUBIC)
        come = _ease((t - ARRIVE) / 0.8) * (1 - _ease((t - CLICK - 0.55) / 0.6))
        if come > 0:
            hx = pad + bw * 0.70 + (1 - come) * 46 * s
            hy = mid + 4 * s + (1 - come) * 34 * s + (4 * s * math.exp(-((t - CLICK) / 0.1) ** 2))
            layer = Image.new("RGBA", size, (0, 0, 0, 0))
            layer.paste(hand, (round(hx - tip_x), round(hy - tip_y)))
            if come < 1:
                layer.putalpha(layer.getchannel("A").point(lambda a: round(a * min(1, come * 1.6))))
            im.alpha_composite(layer)
        im.resize(small, Image.LANCZOS).save(out_dir / f"{i:04d}.png", compress_level=1)
    return out_dir / "%04d.png", round((MARGIN_X - PAD) * k), round((MARGIN_Y - PAD) * k)
