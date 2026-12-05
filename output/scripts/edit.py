import subprocess, sys

SRC = "/root/.claude/uploads/57f8f583-a7d6-5936-8dc4-2e0473defe3d/058f76b0-Dec-5-2026-1796477075_8039970.mov"
S = "/tmp/claude-0/s/945921268855/scratchpad"
OUT = sys.argv[1] if len(sys.argv) > 1 else "/home/user/fuzzy-lamp/output/toranj_viral.mp4"
FPS = 30
LOGO_Y = 1760  # watermarks live below this line in the source; keep them out of frame

# (src_start, src_end, zoom_start, zoom_end, shake, flash, focus_y, freeze, punch_in)
SEGS = [
    (7.00, 8.43, 1.14, 1.22, False, True, 820, 0, 0.45),    # open straight on "آقای محترم، شما مدیری؟"
    (8.43, 9.10, 1.20, 1.24, False, False, 760, 0, 0.20),   # manager
    (9.10, 10.56, 1.10, 1.15, False, False, 820, 0, 0.15),
    (10.56, 11.64, 1.32, 1.32, False, False, 820, 0, 0),    # "نقدینگیم اینه" punch
    (11.64, 13.90, 1.12, 1.19, False, False, 820, 0, 0),
    (13.90, 16.23, 1.30, 1.35, False, False, 820, 0, 0),
    (16.23, 17.80, 1.15, 1.28, False, False, 760, 0, 0.25), # manager: installments
    (17.80, 18.92, 1.42, 1.42, True, False, 820, 0, 0.20),  # "به جان مادرم"
    (18.92, 21.80, 1.15, 1.24, False, False, 820, 0, 0),
    (21.80, 23.30, 1.10, 1.34, False, True, 700, 0, 0.40),  # knife on the flyer
    (23.30, 24.50, 1.38, 1.42, True, False, 820, 0, 0.20),  # "همین کارو می‌کنم تو کو..."
    (24.50, 25.50, 1.12, 1.26, False, False, 800, 0, 0.30), # black & white walk-off
    (25.50, 26.80, 1.15, 1.20, False, True, 800, 0, 0.40),  # watermelon payoff
    (26.80, 27.40, 1.10, 1.16, False, True, 900, 1.6, 0.25),# signature end card
]

VSTART = {0: 7.2}  # source scene change; audio starts at 7.0 on «آقای»

def out_starts():
    t, res = 0.0, []
    for s in SEGS:
        res.append(t)
        t += (s[1] - s[0]) + s[7]
    return res, t

STARTS, TOTAL = out_starts()

def src2out(x):
    """Map a story source time to output time (story segments only)."""
    for (a, b, *_r), o in zip(SEGS, STARTS):
        if a - 1e-6 <= x <= b + 1e-6:
            return o + (x - a)
    raise ValueError(x)

# ---------------- subtitles ----------------
C, M = "C", "M"  # customer / manager-staff
CHUNKS = [
    (C, [(7.00, 7.38, "آقای"), (7.38, 7.60, "محترم،"), (7.60, 7.72, "شما"), (7.72, 8.16, "مدیری؟")]),
    (M, [(8.16, 8.45, "بفرمایید،"), (8.45, 8.64, "چی شده؟")]),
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
    (C, [(23.36, 23.92, "همین"), (23.92, 24.02, "کارو"), (24.02, 24.30, "می‌کنم")]),
    (C, [(24.30, 24.75, "تو"), (24.75, 25.48, "کو...")]),
]

# ---------------- filtergraph ----------------
def build_graph():
    f = []
    up = 2  # zoompan on a 2x upscale for sub-pixel-smooth motion
    iw, ih = 1080 * up, 1920 * up
    f.append(f"[0:v]fps={FPS},scale={iw}:{ih}:flags=lanczos,setsar=1,split={len(SEGS)}" + "".join(f"[s{i}]" for i in range(len(SEGS))))
    f.append(f"[0:a]asplit={len(SEGS)}" + "".join(f"[a{i}]" for i in range(len(SEGS))))
    for i, (a, b, z0, z1, shake, flash, fy, freeze, punch) in enumerate(SEGS):
        d = b - a
        dur = d + freeze
        zexpr = f"({z0}+({z1}-{z0})*min(on/{FPS}/{d:.3f},1)+{punch}*pow(max(0,1-on/7),2))"
        sx = f"+{14*up}*sin(on*1.9)+{8*up}*sin(on*3.7)" if shake else ""
        sy = f"+{12*up}*cos(on*2.3)+{6*up}*sin(on*4.1)" if shake else ""
        x = f"(iw-iw/zoom)/2{sx}"
        y = f"max(0,min({fy*up}-ih/zoom/2,{LOGO_Y*up}-ih/zoom)){sy}"
        va = VSTART.get(i, a)  # video may start later than audio (first frame is held)
        hold = f",tpad=start_mode=clone:start_duration={va - a:.3f}" if va > a else ""
        chain = (f"[s{i}]trim={va}:{b},setpts=PTS-STARTPTS{hold},"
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
    add("b0", hit, 0.0, 0.5)                  # opening impact
    for k in (1, 6, 7, 11, 12):               # whoosh into speaker / scene changes
        add(f"w{k}", whoosh, max(0, STARTS[k] - 0.3), 0.32)
    add("b1", boom, STARTS[9], 0.9)           # knife
    add("h1", hit, STARTS[7], 0.6)            # به جان مادرم
    add("h2", hit, STARTS[10] + (23.36 - 23.30), 0.45)  # همین کارو
    add("b2", boom, STARTS[13], 0.6)          # end card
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
