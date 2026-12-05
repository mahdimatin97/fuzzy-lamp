import subprocess, sys

SRC = "/root/.claude/uploads/57f8f583-a7d6-5936-8dc4-2e0473defe3d/058f76b0-Dec-5-2026-1796477075_8039970.mov"
S = "/tmp/claude-0/s/945921268855/scratchpad"
OUT = sys.argv[1] if len(sys.argv) > 1 else "/home/user/fuzzy-lamp/output/toranj_viral.mp4"
FPS = 30
LOGO_Y = 1760  # watermarks live below this line in the source; keep them out of frame

# (src_start, src_end, zoom_start, zoom_end, shake, flash, focus_y, freeze)
SEGS = [
    (10.56, 11.64, 1.24, 1.36, True, False, 820, 0.35),   # cold-open hook
    (0.00, 6.50, 1.10, 1.24, False, True, 800, 0),        # gallery b-roll + setup dialog
    (6.50, 8.43, 1.12, 1.12, False, False, 800, 0),
    (8.43, 9.10, 1.20, 1.20, False, False, 760, 0),       # manager
    (9.10, 10.56, 1.10, 1.14, False, False, 820, 0),
    (10.56, 11.64, 1.30, 1.30, False, False, 820, 0),     # "نقدینگیم اینه" punch
    (11.64, 13.90, 1.12, 1.18, False, False, 820, 0),
    (13.90, 16.23, 1.30, 1.34, False, False, 820, 0),
    (16.23, 17.80, 1.15, 1.28, False, False, 760, 0),     # manager: installments
    (17.80, 18.92, 1.40, 1.40, True, False, 820, 0),      # "به جان مادرم"
    (18.92, 21.80, 1.15, 1.22, False, False, 820, 0),
    (21.80, 23.30, 1.10, 1.32, False, True, 700, 0),      # knife on the flyer
    (23.30, 24.32, 1.38, 1.38, True, False, 820, 0),      # "همین کارو می‌کنم"
    (25.50, 26.80, 1.15, 1.15, False, True, 800, 0),      # watermelon payoff
    (26.80, 27.40, 1.10, 1.16, False, True, 900, 1.6),    # signature end card
]

def out_starts():
    t, res = 0.0, []
    for s in SEGS:
        res.append(t)
        t += (s[1] - s[0]) + s[7]
    return res, t

STARTS, TOTAL = out_starts()

def src2out(x):
    """Map a story source time to output time (story segments only)."""
    for (a, b, *_r), o in zip(SEGS[1:], STARTS[1:]):
        if a - 1e-6 <= x <= b + 1e-6:
            return o + (x - a)
    raise ValueError(x)

# ---------------- subtitles ----------------
C, M = "C", "M"  # customer / manager-staff
CHUNKS = [
    (C, [(0.00, 0.34, "خانم"), (0.34, 0.62, "مدیر"), (0.62, 0.86, "اینجا"), (0.86, 1.28, "کیه؟")]),
    (M, [(1.28, 1.52, "آقا"), (1.52, 1.64, "چه"), (1.64, 2.06, "خبرته؟")]),
    (M, [(2.06, 2.24, "اینجا رو"), (2.24, 2.60, "گذاشتی"), (2.60, 2.76, "رو سرت!")]),
    (C, [(2.76, 3.12, "چی‌چی"), (3.12, 3.66, "چه خبرته؟")]),
    (C, [(3.66, 3.88, "من با"), (3.88, 4.12, "مدیر")]),
    (C, [(4.12, 4.78, "حرف دارم،"), (4.78, 5.22, "کار دارم!")]),
    (M, [(5.22, 5.40, "چی‌چی"), (5.40, 5.84, "می‌خوای؟")]),
    (C, [(5.84, 6.26, "به تو"), (6.26, 6.56, "ربطی"), (6.56, 7.02, "نداره!")]),
    (C, [(7.02, 7.40, "آقا"), (7.40, 7.70, "شما"), (7.70, 8.12, "مدیری؟")]),
    (M, [(8.12, 8.40, "بفرمایید،"), (8.40, 8.64, "چی شده؟")]),
    (C, [(8.64, 8.82, "آقا من"), (8.82, 9.24, "پولم")]),
    (C, [(9.24, 9.58, "بیشتر"), (9.58, 10.12, "از این‌قد"), (10.12, 10.56, "نمیده")]),
    (C, [(10.56, 10.74, "یعنی"), (10.74, 11.42, "نقدینگیم"), (11.42, 11.64, "اینه!")]),
    (C, [(11.64, 11.92, "یعنی"), (11.92, 12.30, "وضعیت"), (12.30, 13.04, "جامعه‌مون")]),
    (C, [(13.04, 13.68, "جوری"), (13.68, 13.90, "شده")]),
    (C, [(13.90, 14.20, "که من"), (14.20, 14.80, "با پول نقدم")]),
    (C, [(14.80, 15.36, "همین‌قد"), (15.36, 15.68, "می‌تونم"), (15.68, 16.08, "بخرم!")]),
    (M, [(16.08, 16.22, "آقا ما"), (16.22, 16.64, "شرایط"), (16.64, 17.00, "اقساط")]),
    (M, [(17.00, 17.50, "به دلخواه"), (17.50, 17.78, "داریم")]),
    (C, [(17.78, 18.42, "به جان"), (18.42, 18.92, "مادرم!")]),
    (C, [(18.92, 19.32, "اگه"), (19.32, 19.74, "شرایط"), (19.74, 20.18, "اقساط")]),
    (C, [(20.18, 20.52, "فرشو"), (20.52, 20.94, "به من"), (20.94, 21.48, "ندی...")]),
    (C, [(23.22, 23.90, "همین"), (23.90, 24.00, "کارو"), (24.00, 24.32, "می‌کنم!")]),
]
HOOK_CHUNK = (C, [(0.00, 0.18, "یعنی"), (0.18, 0.86, "نقدینگیم"), (0.86, SEGS[0][1] - SEGS[0][0] + SEGS[0][7], "اینه!")])

def ts(t):
    t = max(t, 0)
    h = int(t // 3600); m = int(t % 3600 // 60); s = t % 60
    return f"{h}:{m:02d}:{s:05.2f}"

YELLOW = "&H0000D4FF&"   # ASS is BGR
CYAN = "&H00FFD24F&"
WHITE = "&H00FFFFFF&"

def chunk_events(spk, words, conv):
    hi = YELLOW if spk == C else CYAN
    ev = []
    w_out = [(conv(a), conv(b), w) for a, b, w in words]
    first = w_out[0][0]
    for i, (a, b, _w) in enumerate(w_out):
        end = w_out[i + 1][0] if i + 1 < len(w_out) else b + 0.12
        parts = []
        for j, (_a, _b, w) in enumerate(w_out):
            col = hi if j == i else WHITE
            parts.append(f"{{\\c{col}}}{w}")
        pop = "{\\fscx118\\fscy118\\t(0,90,\\fscx100\\fscy100)}" if i == 0 else ""
        ev.append(f"Dialogue: 1,{ts(a)},{ts(end)},Sub,,0,0,0,,{pop}" + " ".join(parts))
    return ev

def build_ass():
    lines = [
        "[Script Info]", "ScriptType: v4.00+", "PlayResX: 1080", "PlayResY: 1920", "WrapStyle: 2",
        "ScaledBorderAndShadow: yes", "",
        "[V4+ Styles]",
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding",
        "Style: Sub,Vazirmatn Black,84,&H00FFFFFF,&H00FFFFFF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,7,3,2,60,60,560,1",
        "Style: Hook,Vazirmatn Black,70,&H00000000,&H00000000,&H0000D4FF,&H0000D4FF,0,0,0,0,100,100,0,0,3,22,0,8,80,80,300,1",
        "Style: Hook2,Vazirmatn Black,62,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,6,2,8,80,80,440,1",
        "Style: End,Vazirmatn Black,74,&H00000000,&H00000000,&H0000D4FF,&H0000D4FF,0,0,0,0,100,100,0,0,3,24,0,5,80,80,0,1",
        "Style: End2,Vazirmatn Black,60,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,6,2,5,80,80,0,1",
        "",
        "[Events]",
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text",
    ]
    # Hook headline over the cold open and first seconds of the story
    pop = "{\\fscx60\\fscy60\\t(0,140,\\fscx108\\fscy108)\\t(140,220,\\fscx100\\fscy100)}"
    lines.append(f"Dialogue: 2,{ts(0)},{ts(3.4)},Hook,,0,0,0,,{pop}وقتی پولت فقط به یه پادری می‌رسه")
    lines.append(f"Dialogue: 2,{ts(0.25)},{ts(3.4)},Hook2,,0,0,0,,{{\\fad(120,0)}}تا آخر ببین 👀".replace(" 👀", ""))
    lines += chunk_events(*HOOK_CHUNK, conv=lambda x: x)
    for spk, words in CHUNKS:
        lines += chunk_events(spk, words, conv=src2out)
    # end card
    e0 = STARTS[-1] + 0.15
    lines.append(f"Dialogue: 2,{ts(e0)},{ts(TOTAL)},End,,0,0,0,,{{\\pos(540,820)\\fscx60\\fscy60\\t(0,160,\\fscx100\\fscy100)}}گالری فرش ترنج")
    lines.append(f"Dialogue: 2,{ts(e0 + 0.2)},{ts(TOTAL)},End2,,0,0,0,,{{\\pos(540,990)\\fad(150,0)}}اقساط به دلخواه، بدون دردسر!")
    open(f"{S}/subs.ass", "w", encoding="utf-8").write("\n".join(lines) + "\n")

# ---------------- filtergraph ----------------
def build_graph():
    f = []
    up = 2  # zoompan on a 2x upscale for sub-pixel-smooth motion
    iw, ih = 1080 * up, 1920 * up
    f.append(f"[0:v]fps={FPS},scale={iw}:{ih}:flags=lanczos,setsar=1,split={len(SEGS)}" + "".join(f"[s{i}]" for i in range(len(SEGS))))
    f.append(f"[0:a]asplit={len(SEGS)}" + "".join(f"[a{i}]" for i in range(len(SEGS))))
    for i, (a, b, z0, z1, shake, flash, fy, freeze) in enumerate(SEGS):
        d = b - a
        dur = d + freeze
        zexpr = f"({z0}+({z1}-{z0})*min(on/{FPS}/{d:.3f},1))"
        sx = f"+{14*up}*sin(on*1.9)+{8*up}*sin(on*3.7)" if shake else ""
        sy = f"+{12*up}*cos(on*2.3)+{6*up}*sin(on*4.1)" if shake else ""
        x = f"(iw-iw/zoom)/2{sx}"
        y = f"max(0,min({fy*up}-ih/zoom/2,{LOGO_Y*up}-ih/zoom)){sy}"
        chain = (f"[s{i}]trim={a}:{b},setpts=PTS-STARTPTS,"
                 f"zoompan=z='{zexpr}':x='{x}':y='{y}':d=1:s=1080x1920:fps={FPS}")
        if freeze:
            chain += f",tpad=stop_mode=clone:stop_duration={freeze}"
        if flash:
            chain += ",fade=t=in:st=0:d=0.18:color=white"
        chain += f",trim=duration={dur:.3f},setpts=PTS-STARTPTS[v{i}]"
        f.append(chain)
        achain = f"[a{i}]atrim={a}:{b},asetpts=PTS-STARTPTS,afade=t=in:d=0.02,afade=t=out:st={d-0.03:.3f}:d=0.03"
        if freeze:
            achain += f",apad=pad_dur={freeze}"
        achain += f",atrim=duration={dur:.3f}[ac{i}]"
        f.append(achain)
    f.append("".join(f"[v{i}][ac{i}]" for i in range(len(SEGS))) + f"concat=n={len(SEGS)}:v=1:a=1[vc][acat]")
    # grade + subtitles + progress bar
    f.append(f"[vc]eq=contrast=1.07:saturation=1.18:brightness=0.01,unsharp=5:5:0.5,vignette=PI/6,"
             f"format=yuv420p[vg];[1:v]fps={FPS},format=rgba[ov];[vg][ov]overlay=0:0:eof_action=pass,"
             f"drawbox=x=0:y=0:w='iw*t/{TOTAL:.3f}':h=12:color=0xFFD400@0.95:t=fill,format=yuv420p[vout]")
    # sound design: whoosh into the story, hits on the punchlines
    sfx = []
    def add(label, src, at, vol):
        f.append(f"{src},volume={vol},adelay={int(at*1000)}:all=1[{label}]")
        sfx.append(f"[{label}]")
    whoosh = ("anoisesrc=d=0.45:c=pink:r=44100,bandpass=f=1800:w=1.2,"
              "afade=t=in:d=0.3:curve=exp,afade=t=out:st=0.3:d=0.15,aformat=channel_layouts=stereo")
    boom = ("aevalsrc='0.9*sin(2*PI*(45+140*exp(-t*18))*t)*exp(-t*5)':d=0.9:s=44100,"
            "aformat=channel_layouts=stereo")
    hit = ("aevalsrc='0.7*sin(2*PI*(80+300*exp(-t*30))*t)*exp(-t*9)':d=0.4:s=44100,"
           "aformat=channel_layouts=stereo")
    add("w1", whoosh, STARTS[1] - 0.3, 0.5)
    add("b1", boom, STARTS[11], 0.9)          # knife
    add("h1", hit, STARTS[9], 0.6)            # به جان مادرم
    add("w2", whoosh, STARTS[13] - 0.3, 0.45) # into watermelon
    add("b2", boom, STARTS[14], 0.6)          # end card
    f.append("[acat]aformat=channel_layouts=stereo:sample_rates=44100[am]")
    f.append(f"[am]{''.join(sfx)}amix=inputs={1+len(sfx)}:normalize=0:duration=first,"
             f"afade=t=out:st={TOTAL-0.6:.3f}:d=0.6,alimiter=limit=0.95,loudnorm=I=-14:TP=-1.0[aout]")
    return ";\n".join(f)

if __name__ == "__main__":
    import overlay; overlay.build(sys.modules[__name__])
    g = build_graph()
    open(f"{S}/graph.txt", "w").write(g)
    import os; os.makedirs(os.path.dirname(OUT), exist_ok=True)
    cmd = ["ffmpeg", "-y", "-hide_banner", "-loglevel", "error", "-stats", "-i", SRC, "-f", "concat", "-safe", "0", "-i", f"{S}/ov/list.ffconcat",
           "-filter_complex_script", f"{S}/graph.txt", "-map", "[vout]", "-map", "[aout]",
           "-c:v", "libx264", "-preset", "medium", "-crf", "18", "-profile:v", "high", "-r", str(FPS),
           "-c:a", "aac", "-b:a", "192k", "-ar", "44100", "-movflags", "+faststart", OUT]
    print("total", round(TOTAL, 2))
    subprocess.run(cmd, check=True)
