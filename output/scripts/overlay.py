"""Render all on-screen text (captions, hook headline, end card) as RGBA PNG states + an ffconcat list."""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

W, H, FPS = 1080, 1920, 30
FD = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fonts")
_fonts = {}

def font(size, weight="Black"):
    k = (size, weight)
    if k not in _fonts:
        _fonts[k] = ImageFont.truetype(f"{FD}/Vazirmatn-{weight}.ttf", size, layout_engine=ImageFont.Layout.RAQM)
    return _fonts[k]

YEL = (255, 212, 0, 255)
CYAN = (79, 210, 255, 255)
WHITE = (255, 255, 255, 255)
BLACK = (0, 0, 0, 255)

def wlen(f, w):
    return f.getlength(w, direction="rtl", features=["-liga"]) if False else f.getlength(w, direction="rtl")

def layout_lines(words, f, maxw):
    space = f.getlength(" ")
    lines, cur, curw = [], [], 0
    for i, w in enumerate(words):
        lw = wlen(f, w)
        add = lw if not cur else lw + space
        if cur and curw + add > maxw:
            lines.append(cur); cur, curw = [], 0; add = lw
        cur.append(i); curw += add
    if cur:
        lines.append(cur)
    return lines, space

def draw_caption(img, words, active, hi, scale, cy):
    size = int(100 * scale)
    f = font(size)
    lines, space = layout_lines(words, f, 960)
    lh = int(size * 1.45)
    top = cy - lh * len(lines) / 2
    shadow = Image.new("RGBA", img.size, (0, 0, 0, 0))
    sd = ImageDraw.Draw(shadow)
    d = ImageDraw.Draw(img)
    stroke = max(3, int(9 * scale))
    jobs = []
    for li, line in enumerate(lines):
        widths = [wlen(f, words[i]) for i in line]
        total = sum(widths) + space * (len(line) - 1)
        x = W / 2 + total / 2  # RTL: start at the right edge
        y = top + li * lh
        for i, wd in zip(line, widths):
            x -= wd
            jobs.append((x, y, words[i], i == active))
            x -= space
    for x, y, w, act in jobs:
        sd.text((x + 5, y + 8), w, font=f, fill=(0, 0, 0, 170), direction="rtl", stroke_width=stroke, stroke_fill=(0, 0, 0, 170))
    shadow = shadow.filter(ImageFilter.GaussianBlur(6))
    img.alpha_composite(shadow)
    for x, y, w, act in jobs:
        d.text((x, y), w, font=f, fill=hi if act else WHITE, direction="rtl", stroke_width=stroke, stroke_fill=BLACK)

def draw_box_text(img, text, size, cy, box=YEL, fg=BLACK, scale=1.0, pad=(42, 22)):
    f = font(int(size * scale))
    tw = wlen(f, text)
    asc, desc = f.getmetrics()
    th = asc + desc
    px, py = pad[0] * scale, pad[1] * scale
    x0, y0 = W / 2 - tw / 2 - px, cy - th / 2 - py
    x1, y1 = W / 2 + tw / 2 + px, cy + th / 2 + py
    sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((x0 + 6, y0 + 10, x1 + 6, y1 + 10), radius=int(26 * scale), fill=(0, 0, 0, 140))
    img.alpha_composite(sh.filter(ImageFilter.GaussianBlur(10)))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle((x0, y0, x1, y1), radius=int(26 * scale), fill=box)
    d.text((W / 2 - tw / 2, cy - th / 2 - size * scale * 0.06), text, font=f, fill=fg, direction="rtl")

def draw_plain(img, text, size, cy, fill=WHITE, alpha=1.0):
    f = font(size, "ExtraBold")
    tw = wlen(f, text)
    asc, desc = f.getmetrics()
    layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(layer).text((W / 2 - tw / 2, cy - (asc + desc) / 2), text, font=f, fill=fill, direction="rtl",
                                stroke_width=7, stroke_fill=BLACK)
    if alpha < 1:
        a = layer.getchannel("A").point(lambda v: int(v * alpha))
        layer.putalpha(a)
    img.alpha_composite(layer)

POP = [0.78, 0.96, 1.07, 1.0]

def build(E):
    out = os.path.join(E.S, "ov")
    os.makedirs(out, exist_ok=True)
    for fn in os.listdir(out):
        os.remove(os.path.join(out, fn))
    nframes = int(round(E.TOTAL * FPS))

    # caption events on the output timeline: (start, end, words, active_idx, color, chunk_start)
    events = []
    def add_chunk(spk, words, conv, next_start):
        hi = YEL if spk == E.C else CYAN
        wo = [(conv(a), conv(b), w) for a, b, w in words]
        texts = [w for _, _, w in wo]
        cs = wo[0][0]
        for i, (a, b, _w) in enumerate(wo):
            end = wo[i + 1][0] if i + 1 < len(wo) else min(b + 0.25, next_start)
            events.append((a, end, texts, i, hi, cs))
    hook_spk, hook_words = E.HOOK_CHUNK
    add_chunk(hook_spk, hook_words, lambda x: x, E.STARTS[1])
    convs = [E.src2out(ws[0][0]) for _, ws in E.CHUNKS] + [1e9]
    for k, (spk, ws) in enumerate(E.CHUNKS):
        add_chunk(spk, ws, E.src2out, convs[k + 1])

    HEAD_END = 3.4
    END_START = E.STARTS[-1] + 0.15

    def state(fr):
        t = fr / FPS
        key = []
        ev = None
        for e in events:
            if e[0] <= t < e[1]:
                ev = e
        if ev:
            pf = int((t - ev[5]) * FPS)
            sc = POP[pf] if 0 <= pf < len(POP) else 1.0
            key.append(("cap", id(ev[2]), ev[3], sc))
        if t < HEAD_END:
            pf = fr
            sc = POP[pf] if pf < len(POP) else 1.0
            sub_a = min(1.0, max(0.0, (t - 0.3) / 0.2))
            key.append(("head", sc, round(sub_a, 2)))
        if t >= END_START:
            pf = int((t - END_START) * FPS)
            sc = POP[pf] if pf < len(POP) else 1.0
            sub_a = min(1.0, max(0.0, (t - END_START - 0.25) / 0.2))
            key.append(("end", sc, round(sub_a, 2)))
        return tuple(key), ev

    cache, seq = {}, []
    for fr in range(nframes):
        key, ev = state(fr)
        if key not in cache:
            img = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            for item in key:
                if item[0] == "cap":
                    draw_caption(img, ev[2], ev[3], ev[4], item[3], 1290)
                elif item[0] == "head":
                    draw_box_text(img, "وقتی پولت فقط", 78, 270, scale=item[1])
                    draw_box_text(img, "به یه پادری می‌رسه!", 78, 400, scale=item[1], box=WHITE)
                    if item[2] > 0:
                        draw_plain(img, "تا آخرش ببین 👇".replace(" 👇", "!"), 64, 540, alpha=item[2])
                elif item[0] == "end":
                    draw_box_text(img, "گالری فرش ترنج", 86, 820, scale=item[1])
                    if item[2] > 0:
                        draw_plain(img, "اقساط به دلخواه، بدون دردسر!", 64, 990, alpha=item[2])
            p = os.path.join(out, f"s{len(cache):04d}.png")
            img.save(p, compress_level=1)
            cache[key] = p
        if seq and seq[-1][0] == cache[key]:
            seq[-1][1] += 1
        else:
            seq.append([cache[key], 1])
    with open(os.path.join(out, "list.ffconcat"), "w") as fh:
        fh.write("ffconcat version 1.0\n")
        for p, n in seq:
            fh.write(f"file '{p}'\nduration {n / FPS:.6f}\n")
        fh.write(f"file '{seq[-1][0]}'\n")
    print("overlay states:", len(cache), "entries:", len(seq))
