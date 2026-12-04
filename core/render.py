"""Clip rendering: 9:16 layouts, karaoke subtitles and scheduled ads (overlay / insert, chroma key)."""
import shutil
import threading
from pathlib import Path

from . import ffmpeg as ff
from .subtitles import words_in_range, write_ass
from .util import app_root, load_settings, log, new_id, temp_dir

OUT_W, OUT_H = 1080, 1920
IMAGE_EXT = {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"}


def _hex(c: str) -> str:
    c = (c or "#00FF00").lstrip("#")
    return "0x" + c[:6].upper()


def _even(v: float) -> int:
    v = int(round(v))
    return v - (v % 2)


# ---------------------------------------------------------------- schedule

def ad_occurrences(ad: dict, clip_dur: float, length: float = None) -> list:
    """Start times (clip-relative) at which this ad appears.
    when: start | middle | end | time (old ads have no `when` → time). A timed ad that would start after the clip
    ends is shown once at the end instead of silently skipped — short clips used to get no banner at all."""
    if not ad.get("enabled", True):
        return []
    if ad.get("mode") == "insert" and ad.get("anchor") == "end":
        return [clip_dur]
    if ad.get("whole") and ad.get("mode", "overlay") == "overlay":
        return [0.0]
    L = min(clip_dur, max(0.1, float(length if length is not None else (ad.get("duration") or 5))))
    last = max(0.0, clip_dur - L)  # latest start that still shows the whole ad
    when = ad.get("when") or "time"
    if when == "start":
        start = min(0.3, last)
    elif when == "middle":
        start = last / 2
    elif when == "end":
        start = max(0.0, last - 0.3)
    else:
        start = max(0.0, float(ad.get("start", 0)))
    times = []
    if ad.get("repeat") and when in ("time", "start"):
        step = max(1.0, float(ad.get("interval", 60)))
        n_max = int(ad.get("max_count") or 0)
        t = start
        while t < clip_dur - 0.05 and (n_max == 0 or len(times) < n_max) and len(times) < 500:
            times.append(t)
            t += step
    elif start < clip_dur - 0.05:
        times.append(start)
    if not times and ad.get("mode", "overlay") == "overlay":
        times = [last]
    return times


def plan_ads(ads: list, clip_dur: float, lengths: dict, heights: dict) -> dict:
    """Times and vertical positions of timed overlays so two banners never cover each other.
    lengths/heights: ad id → seconds / height as a share of the frame. A later banner that would overlap an earlier
    one in time and place waits until it is gone; if the clip is too short for that it moves up or down instead.
    Returns {ad id: {"times": [...], "y": y}}."""
    out, busy = {}, []  # busy: (t0, t1, y_top, y_bottom)
    order = sorted(ads, key=lambda a: (ad_occurrences(a, clip_dur, lengths.get(a["id"]))[:1] or [1e9])[0])
    for a in order:
        L = lengths.get(a["id"]) or 5.0
        h = heights.get(a["id"]) or 0.12
        y = float(a.get("y", 0.15))
        times = ad_occurrences(a, clip_dur, L)
        if a.get("whole"):
            out[a["id"]] = {"times": times, "y": y}
            busy.append((0.0, clip_dur, y - h / 2, y + h / 2))
            continue

        def clash(t, yy):
            return [b for b in busy if t < b[1] - 0.05 and t + L > b[0] + 0.05 and yy - h / 2 < b[3] and yy + h / 2 > b[2]]
        # one shift for all repeats of this banner (the renderer loops one period of it)
        hit = clash(times[0], y) if times else []
        if hit:
            t2 = max(b[1] for b in hit) + 0.3
            if t2 + L <= clip_dur + 0.05 and not clash(t2, y):
                d = t2 - times[0]
                times = [t + d for t in times if t + d < clip_dur - 0.05]
            else:  # no room later in the clip: put it above or below what is there
                for yy in sorted({min(0.95 - h / 2, max(b[3] + h / 2 + 0.01, 0.05 + h / 2)) for b in hit} |
                                 {max(0.05 + h / 2, min(b[2] - h / 2 - 0.01, 0.95 - h / 2)) for b in hit},
                                 key=lambda v: abs(v - y)):
                    if not clash(times[0], yy):
                        y = yy
                        break
        for t in times:
            busy.append((t, t + L, y - h / 2, y + h / 2))
        out[a["id"]] = {"times": times, "y": y}
    return out


def _ad_len(ad: dict, info: dict, clip_dur: float) -> float:
    d = float(ad.get("duration") or 0)
    if ad.get("whole"):
        return clip_dur
    if info["kind"] == "video":
        src_len = max(0.1, info["duration"])
        return min(d, src_len) if d > 0 else src_len
    return d if d > 0 else 5.0


def _ad_height(ad: dict, W: int, H: int) -> float:
    """Banner height as a share of the 9:16 frame (its width is W × scale)."""
    try:
        p = ff.probe(ad["file"])
        aw, ah = p.get("width") or 0, p.get("height") or 0
    except Exception:  # noqa: BLE001
        aw = ah = 0
    if not aw or not ah:
        return 0.12
    return min(1.0, W * float(ad.get("scale", 0.62)) * ah / aw / H)


def _ad_info(path: str) -> dict:
    ext = Path(path).suffix.lower()
    if ext in IMAGE_EXT and ext != ".gif":
        return {"kind": "image", "duration": 0, "has_audio": False, "width": 0, "height": 0}
    p = ff.probe(path)
    kind = "video" if p["duration"] > 0.2 else "image"
    return {"kind": kind, "duration": p["duration"], "has_audio": p["has_audio"],
            "width": p["width"], "height": p["height"]}


def _key_filters(ad: dict) -> list:
    k = ad.get("key") or {}
    if not k.get("enabled"):
        return []
    sim = max(0.01, min(1.0, float(k.get("similarity", 0.3))))
    blend = max(0.0, min(1.0, float(k.get("blend", 0.1))))
    f = [f"colorkey=color={_hex(k.get('color'))}:similarity={sim:.3f}:blend={blend:.3f}"]
    if k.get("despill"):
        c = k.get("color", "#00FF00").lstrip("#")
        r, g, b = int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)
        if g >= b and g > r:
            f.append("despill=type=green")
        elif b > g and b > r:
            f.append("despill=type=blue")
    return f


# ---------------------------------------------------------------- ad pre-render (overlay mode)

def _prerender_overlay(ad: dict, info: dict, period: float, length: float, fps: float,
                       out_w: int, work: Path, cancel) -> Path:
    """Render one ad cycle (ad + transparent tail up to `period`) to a MOV with alpha."""
    w = _even(max(16, float(ad.get("scale", 0.4)) * out_w))
    fi = 0.0 if ad.get("static") else min(float(ad.get("fade_in", 0.3)), length / 2)
    fo = 0.0 if ad.get("static") else min(float(ad.get("fade_out", 0.3)), length / 2)
    op = max(0.0, min(1.0, float(ad.get("opacity", 1.0))))
    src = ad["file"]
    args = []
    if info["kind"] == "image":
        args += ["-loop", "1", "-framerate", f"{fps}", "-t", f"{length:.3f}", "-i", src]
    else:
        # short GIF / video shown longer than itself (e.g. "весь ролик") → loop it instead of vanishing
        loop = ["-stream_loop", "-1"] if length > info["duration"] + 0.05 else []
        args += loop + ["-t", f"{length:.3f}", "-i", src]
    args += ["-f", "lavfi", "-t", f"{period:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
    vf = [f"fps={fps}", f"scale={w}:-2:flags=lanczos", "format=rgba"] + _key_filters(ad)
    if op < 0.999:
        vf.append(f"colorchannelmixer=aa={op:.3f}")
    if fi > 0:
        vf.append(f"fade=t=in:st=0:d={fi:.3f}:alpha=1")
    if fo > 0:
        vf.append(f"fade=t=out:st={max(0, length - fo):.3f}:d={fo:.3f}:alpha=1")
    vf.append(f"trim=duration={length:.3f}")
    tail = period - length
    if tail > 0.01:
        vf.append(f"tpad=stop_mode=add:stop_duration={tail:.3f}:color=black@0.0")
    graph = f"[0:v]{','.join(vf)},setpts=PTS-STARTPTS[v]"
    if info["kind"] == "video" and info["has_audio"] and ad.get("audio", True):
        vol = float(ad.get("volume", 1.0))
        graph += (f";[0:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:{length:.3f},"
                  f"volume={vol:.2f},afade=t=in:d={max(fi, 0.05):.3f},"
                  f"afade=t=out:st={max(0, length - max(fo, 0.05)):.3f}:d={max(fo, 0.05):.3f},"
                  f"apad=whole_dur={period:.3f},atrim=0:{period:.3f}[a]")
    else:
        graph += f";[1:a]atrim=0:{period:.3f}[a]"
    out = work / f"ad_{ad.get('id') or new_id()}.mov"
    ff.run_with_progress(args + ["-filter_complex", graph, "-map", "[v]", "-map", "[a]",
                                 "-c:v", "qtrle", "-c:a", "pcm_s16le", str(out)],
                         period, None, cancel)
    return out


def _prerender_insert(ad: dict, info: dict, fps: float, W: int, H: int, work: Path, cancel) -> tuple:
    length = _ad_len(ad, info, 1e9)
    src = ad["file"]
    args = (["-loop", "1", "-framerate", f"{fps}", "-t", f"{length:.3f}", "-i", src]
            if info["kind"] == "image" else ["-t", f"{length:.3f}", "-i", src])
    args += ["-f", "lavfi", "-t", f"{length:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
    fit = ad.get("fit", "blur")
    if fit == "cover":
        v = f"[0:v]scale={W}:{H}:force_original_aspect_ratio=increase,crop={W}:{H}"
    elif fit == "black":
        v = (f"[0:v]scale={W}:{H}:force_original_aspect_ratio=decrease,"
             f"pad={W}:{H}:(ow-iw)/2:(oh-ih)/2:black")
    else:
        v = (f"[0:v]split[a0][b0];[a0]scale={W}:{H}:force_original_aspect_ratio=increase,"
             f"crop={W}:{H},boxblur=30:3,eq=brightness=-0.15[bg];"
             f"[b0]scale={W}:{H}:force_original_aspect_ratio=decrease[fg];"
             f"[bg][fg]overlay=(W-w)/2:(H-h)/2")
    v += f",fps={fps},format=yuv420p,setsar=1,trim=duration={length:.3f},setpts=PTS-STARTPTS[v]"
    if info["kind"] == "video" and info["has_audio"] and ad.get("audio", True):
        a = (f"[0:a]aresample=48000,aformat=channel_layouts=stereo,volume={float(ad.get('volume', 1)):.2f},"
             f"apad=whole_dur={length:.3f},atrim=0:{length:.3f}[a]")
    else:
        a = "[1:a]anull[a]"
    out = work / f"ins_{ad.get('id') or new_id()}.mp4"
    ff.run_with_progress(args + ["-filter_complex", v + ";" + a, "-map", "[v]", "-map", "[a]",
                                 "-c:v", "libx264", "-preset", "veryfast", "-crf", "16",
                                 "-c:a", "aac", "-b:a", "192k", str(out)], length, None, cancel)
    return out, length


# ---------------------------------------------------------------- layouts

def _layout_graph(src_info: dict, layout: dict, W: int, H: int, inp: str = "0:v", out: str = "base",
                  tag: str = "") -> str:
    """Return filter chain string from [inp] to [out] (tag keeps inner labels unique)."""
    return (_layout_graph_raw(src_info, layout, W, H)
            .replace("[0:v]", f"[{inp}]").replace("[base]", f"[{out}]")
            .replace("[s1]", f"[s1{tag}]").replace("[s2]", f"[s2{tag}]").replace("[bg]", f"[bg{tag}]")
            .replace("[fg]", f"[fg{tag}]").replace("[t]", f"[t{tag}]").replace("[b]", f"[b{tag}]"))


def _layout_graph_raw(src_info: dict, layout: dict, W: int, H: int) -> str:
    mode = layout.get("mode", "blur")
    if mode == "original":
        return f"[0:v]scale={W}:{H},setsar=1[base]"
    if mode == "crop":
        cx = float(layout.get("crop_x", 0.5))
        zoom = max(1.0, float(layout.get("zoom", 1.0)))
        return (f"[0:v]crop=w='min(iw,ih*{W}/{H})/{zoom}':h='ih/{zoom}':"
                f"x='(iw-ow)*{cx:.4f}':y='(ih-oh)/2',scale={W}:{H}:flags=lanczos,setsar=1[base]")
    if mode == "split":
        g = layout.get("game", {})
        c = layout.get("cam", {})
        r = max(0.2, min(0.8, float(layout.get("split_ratio", 0.62))))
        gh = _even(H * r)
        ch = H - gh

        def crop(rect):
            return (f"crop=w='iw*{rect.get('w', 1):.4f}':h='ih*{rect.get('h', 1):.4f}':"
                    f"x='iw*{rect.get('x', 0):.4f}':y='ih*{rect.get('y', 0):.4f}'")
        top, bottom = ("cam", "game") if layout.get("cam_top") else ("game", "cam")
        parts = {
            "game": f"{crop(g)},scale={W}:{gh}:force_original_aspect_ratio=increase,crop={W}:{gh}",
            "cam": f"{crop(c)},scale={W}:{ch}:force_original_aspect_ratio=increase,crop={W}:{ch}",
        }
        return (f"[0:v]split[s1][s2];[s1]{parts[top]}[t];[s2]{parts[bottom]}[b];"
                f"[t][b]vstack,setsar=1[base]")
    # blur (default)
    zoom = max(1.0, float(layout.get("zoom", 1.0)))
    return (f"[0:v]split[s1][s2];"
            f"[s1]scale={W // 4}:{H // 4}:force_original_aspect_ratio=increase,crop={W // 4}:{H // 4},"
            f"boxblur=12:2,eq=brightness=-0.12:saturation=1.15,scale={W}:{H}[bg];"
            f"[s2]scale='{W}*{zoom}':-2:flags=lanczos,crop='min(iw,{W})':'min(ih,{H})'[fg];"
            f"[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[base]")


def sub_y(style: dict, layout: dict) -> float:
    """Vertical centre of the subtitles (share of the frame height). place: auto | top | middle | bottom | custom.
    auto in «Игра + вебка» = the seam between game and webcam, so the words never cover the streamer's face;
    in other layouts auto keeps the height set with the slider (old projects look the same)."""
    place = (style or {}).get("place", "auto")
    if place == "top":
        return 0.17
    if place == "middle":
        return 0.5
    if place == "bottom":
        return 0.84
    if place == "auto" and (layout or {}).get("mode") == "split":
        r = max(0.2, min(0.8, float(layout.get("split_ratio", 0.62))))
        return round(1 - r if layout.get("cam_top") else r, 4)
    return float((style or {}).get("position", 0.72))


def split_title_y(layout: dict, H: int) -> int:
    """«Игра + вебка»: the title sits in the game part, away from the webcam (and from the face in it)."""
    return int(H * 0.93) if layout.get("cam_top") else int(H * 0.07)


# ---------------------------------------------------------------- account branding templates

def _boundaries(info: dict, layout: dict, W: int, H: int) -> list:
    """Y coordinates of natural seams in the 9:16 frame (for divider lines)."""
    mode = layout.get("mode", "blur")
    if mode == "split":
        r = max(0.2, min(0.8, float(layout.get("split_ratio", 0.62))))
        return [_even(H * r)]
    if mode == "blur" and info.get("width"):
        zoom = max(1.0, float(layout.get("zoom", 1.0)))
        fh = min(H, W * zoom * info["height"] / info["width"])
        top = (H - fh) / 2
        return [int(top), int(top + fh)] if top > 4 else []
    return []


def brand_graph(brand: dict, cur: str, info: dict, layout: dict, W: int, H: int, n_in: int) -> tuple:
    """Return (filter parts, extra input args, new cur, n_in) for an account template."""
    parts, extra = [], []
    if not brand or brand.get("template", "none") == "none":
        return parts, extra, cur, n_in
    tpl = brand["template"]
    col = (brand.get("divider_color") or "#FFFFFF").lstrip("#")
    px = max(1, int(brand.get("divider_px", 4)))
    if tpl in ("divider", "banner_top", "banner_bottom") and brand.get("divider", tpl == "divider"):
        ys = _boundaries(info, layout, W, H) or [H // 2]
        boxes = ",".join(f"drawbox=x=0:y={max(0, y - px // 2)}:w={W}:h={px}:color=0x{col}@1:t=fill" for y in ys)
        parts.append(f"[{cur}]{boxes}[bd]")
        cur = "bd"
    if tpl == "frame":
        parts.append(f"[{cur}]drawbox=x=0:y=0:w={W}:h={H}:color=0x{col}@1:t={px * 3}[bf]")
        cur = "bf"
    banner = brand.get("banner_file")
    if tpl in ("banner_top", "banner_bottom") and banner and Path(banner).exists():
        bw = _even(W * float(brand.get("banner_scale", 1.0)))
        margin = int(H * float(brand.get("banner_margin", 0.0)))
        y = f"{margin}" if tpl == "banner_top" else f"H-h-{margin}"
        extra += ["-loop", "1", "-i", str(banner)]
        parts.append(f"[{n_in}:v]scale={bw}:-2,format=rgba[bn{n_in}]")
        parts.append(f"[{cur}][bn{n_in}]overlay=x=(W-w)/2:y={y}:shortest=1[bb]")
        cur = "bb"
        n_in += 1
    return parts, extra, cur, n_in


# ---------------------------------------------------------------- main render

def _music_cfg(m: dict) -> dict:
    if not m or not m.get("file") or not Path(m["file"]).exists():
        return {}
    return m


def render_clip(src: str, clip: dict, opts: dict, on_progress=None,
                cancel: threading.Event = None) -> str:
    """
    clip: {start, end, title, subs?:[{s,e,text}], frames?:[{at, layout}]}
    opts: {out_path, layout, subtitles(style|None), transcript, ads:[...], encoder, quality, vertical(bool),
           normalize_audio(bool), music{}, texts[], cut{}, fx{}, brand, title_overlay, title_text}
    """
    from . import fonts as fontreg
    from . import silence
    from .subtitles import build_texts_ass, build_title_ass, remap_words, words_from_lines

    s = load_settings()
    info = ff.probe(src)
    start = max(0.0, float(clip["start"]))
    end = min(float(clip["end"]), info["duration"] or float(clip["end"]))
    dur = max(0.5, end - start)
    fps = min(60.0, info["fps"] or 30.0)
    layout = opts.get("layout") or s["layout"]
    vertical = not (layout.get("mode") == "original" or not opts.get("vertical", True))
    if not vertical:
        layout = dict(layout, mode="original")
        W = _even(info["width"] or 1920)
        H = _even(info["height"] or 1080)
    else:
        W, H = OUT_W, OUT_H
        from . import camdetect
        layout = camdetect.apply(layout, src, start, end, info)  # «Игра + вебка»: find the webcam in this clip

    work = temp_dir() / f"r_{new_id()}"
    work.mkdir(parents=True, exist_ok=True)
    progress = on_progress or (lambda f, msg=None: None)
    try:
        inputs = ["-ss", f"{start:.3f}", "-t", f"{dur:.3f}", "-i", src]
        n_in = 1
        graph = []

        # ---- jump-cut: remove pauses (keep intervals are clip-relative)
        keep, tmap = [], (lambda t: t)
        cut = opts.get("cut") or {}
        if cut.get("enabled") and info["has_audio"]:
            progress(0.01, "Ищу паузы")
            try:
                keep = silence.keep_intervals(src, start, dur, cut)
            except Exception as e:
                log.warning("Поиск пауз не удался: %s", e)
                keep = []
        vsrc, asrc = "0:v", "0:a"
        if keep:
            sel = silence.select_expr(keep)
            graph.append(f"[0:v]fps={fps},select='{sel}',setpts=N/({fps}*TB)[vcut]")
            graph.append(f"[0:a]aselect='{sel}',asetpts=N/SR/TB[acut]")
            vsrc, asrc = "vcut", "acut"
            tmap = silence.mapper(keep)
            log.info("Склейка пауз: %d кусков, %.1f с вместо %.1f с", len(keep), sum(b - a for a, b in keep), dur)
            dur = sum(b - a for a, b in keep)

        # ---- hide what is burned into the source (the streamer's own captions, a chat box): blur that area
        cov = (layout or {}).get("cover") or {}
        if cov.get("enabled") and float(cov.get("w", 0)) > 0.01 and float(cov.get("h", 0)) > 0.01:
            cx, cy = max(0.0, float(cov.get("x", 0))), max(0.0, float(cov.get("y", 0)))
            cw, ch = min(1 - cx, float(cov["w"])), min(1 - cy, float(cov["h"]))
            graph.append(f"[{vsrc}]split[cva][cvb];[cvb]crop=w='iw*{cw:.4f}':h='ih*{ch:.4f}':x='iw*{cx:.4f}':y='ih*{cy:.4f}',"
                         f"gblur=sigma=28:steps=3,eq=brightness=-0.04[cvc];[cva][cvc]overlay=x='W*{cx:.4f}':y='H*{cy:.4f}'[cov]")
            vsrc = "cov"

        # ---- layout, optionally a different frame per segment ("кадр на отрезок")
        frames = [f for f in (clip.get("frames") or []) if isinstance(f, dict) and f.get("layout")] if vertical else []
        if vertical and not frames and layout.get("mode") == "split" and layout.get("cam_auto"):
            # a webcam that moves around the screen: one frame segment per camera position
            try:
                from . import camdetect
                moves = camdetect.track(src, start, end, info, layout.get("cam_ref"))
            except Exception as e:  # noqa: BLE001
                log.warning("Слежение за вебкой не удалось: %s", e)
                moves = []
            frames = [{"at": t, "layout": {"cam": box, "cam_auto": False}} for t, box in moves]
        frames.sort(key=lambda f: float(f.get("at", 0)))
        cuts = []
        for i, f in enumerate(frames):
            a = 0.0 if i == 0 else float(tmap(float(f.get("at", 0))) or 0)
            b = dur if i + 1 == len(frames) else float(tmap(float(frames[i + 1].get("at", 0))) or dur)
            if b - a > 0.05:
                L = dict(layout, **f["layout"])
                if L.get("mode") == "split" and L.get("cam_auto"):
                    from . import camdetect
                    L = camdetect.apply(L, src, start, end, info)
                cuts.append((a, min(b, dur), L))
        if len(cuts) > 1:
            graph.append(f"[{vsrc}]split={len(cuts)}" + "".join(f"[fs{i}]" for i in range(len(cuts))))
            for i, (a, b, L) in enumerate(cuts):
                graph.append(f"[fs{i}]trim={a:.3f}:{b:.3f},setpts=PTS-STARTPTS[ft{i}]")
                graph.append(_layout_graph(info, L, W, H, f"ft{i}", f"fl{i}", f"_{i}"))
            graph.append("".join(f"[fl{i}]" for i in range(len(cuts))) + f"concat=n={len(cuts)}:v=1:a=0[base]")
        else:
            graph.append(_layout_graph(info, cuts[0][2] if cuts else layout, W, H, vsrc))
        cur = "base"

        # account template (banner / divider / frame)
        bparts, bextra, cur, n_in = brand_graph(opts.get("brand"), cur, info, layout, W, H, n_in)
        graph += bparts
        inputs += bextra

        # ---- fonts used anywhere in this clip → copied into work/fonts (no fontconfig lookups)
        style = opts.get("subtitles")
        tcfg = opts.get("title_overlay") or {}
        texts = [t for t in (opts.get("texts") or []) if str(t.get("text") or "").strip()]
        fam = fontreg.prepare([(style or {}).get("font"), tcfg.get("font")] + [t.get("font") for t in texts], work)
        fontsdir = "fontsdir=fonts"

        # subtitles (manual lines win over the transcript)
        if style and style.get("enabled", True):
            if clip.get("subs"):
                words = words_from_lines(clip["subs"], start, end)
            elif opts.get("transcript"):
                words = words_in_range(opts["transcript"], start, end)
            else:
                words = []
            if keep:
                words = remap_words(words, tmap)
            if words:
                write_ass(work / "subs.ass", words, dict(style, _family=fam.get(style.get("font")),
                                                        position=sub_y(style, layout)), W, H, dur)
                graph.append(f"[{cur}]subtitles=subs.ass:{fontsdir}[sub]")
                cur = "sub"

        # title line (video name / clip topic) in the blurred zone
        ttext = (opts.get("title_text") or "").strip()
        if tcfg.get("enabled") and ttext:
            seams = _boundaries(info, layout, W, H)
            pos = tcfg.get("position", "bottom")
            brand = opts.get("brand") or {}
            if pos == "top" and brand.get("template") == "banner_top" and brand.get("banner_file"):
                pos = "bottom"
            if pos == "top":
                ty = int(seams[0] / 2) if len(seams) == 2 else int(H * 0.12)
            else:
                ty = int(seams[-1] + (H - seams[-1]) * 0.62) if len(seams) == 2 else int(H * 0.88)
                if brand.get("template") == "banner_bottom" and brand.get("banner_file"):
                    ty = int(H * 0.78)
            if layout.get("mode") == "split":
                ty = split_title_y(layout, H)
            (work / "title.ass").write_text(
                build_title_ass(ttext, dict(tcfg, _family=fam.get(tcfg.get("font"))), W, H, dur, ty), "utf-8-sig")
            graph.append(f"[{cur}]subtitles=title.ass:{fontsdir}[ttl]")
            cur = "ttl"

        # free text layers
        if texts:
            body = build_texts_ass(texts, W, H, dur, fam)
            if body:
                (work / "texts.ass").write_text(body, "utf-8-sig")
                graph.append(f"[{cur}]subtitles=texts.ass:{fontsdir}[txt]")
                cur = "txt"

        # progress bar
        pb = ((opts.get("fx") or {}).get("progress_bar") or {})
        if pb.get("enabled"):
            ph = max(2, int(float(pb.get("height", 10)) * H / 1920))
            col = (pb.get("color") or "#FFFFFF").lstrip("#")[:6]
            inputs += ["-f", "lavfi", "-t", f"{dur:.3f}", "-i", f"color=c=0x{col}:s={W}x{ph}:r={fps}"]
            py = "0" if pb.get("position") == "top" else f"H-{ph}"
            graph.append(f"[{cur}][{n_in}:v]overlay=x='-w+w*t/{dur:.3f}':y={py}:eof_action=pass[pbar]")
            cur = "pbar"
            n_in += 1

        # audio base
        if info["has_audio"]:
            graph.append(f"[{asrc}]aresample=48000,aformat=channel_layouts=stereo,asetpts=PTS-STARTPTS[a0]")
        else:
            inputs += ["-f", "lavfi", "-t", f"{dur:.3f}", "-i", "anullsrc=r=48000:cl=stereo"]
            graph.append(f"[{n_in}:a]anull[a0]")
            n_in += 1
        acur = "a0"
        mcfg = opts.get("music") or {}
        vvol = float(mcfg.get("video_volume", 1.0) if mcfg.get("video_volume") is not None else 1.0)
        if abs(vvol - 1.0) > 0.01:
            graph.append(f"[{acur}]volume={max(0.0, vvol):.3f}[avv]")
            acur = "avv"

        ads = [a for a in (opts.get("ads") or []) if a.get("enabled", True) and a.get("file")]
        overlays = [a for a in ads if a.get("mode", "overlay") == "overlay"]
        inserts = [a for a in ads if a.get("mode") == "insert"]
        pausing = [a for a in overlays if a.get("pause_main") and not a.get("whole")]
        overlays = [a for a in overlays if a not in pausing]
        n_pre = len(overlays) + len(inserts) + len(pausing)
        pre_done = 0
        # one schedule for all banners shown on top: none of them covers another
        a_info, a_len, a_h = {}, {}, {}
        for ad in overlays + pausing:
            ad.setdefault("id", new_id())
            a_info[ad["id"]] = _ad_info(ad["file"])
            a_len[ad["id"]] = _ad_len(ad, a_info[ad["id"]], dur)
            a_h[ad["id"]] = _ad_height(ad, W, H)
        plan = plan_ads(overlays + pausing, dur, a_len, a_h)

        # ---- "pause" ads: the clip freezes on its current frame (sound muted) while the ad plays on top,
        # then continues from the same spot. Freeze segments are spliced in, later times shift by their length.
        if pausing:
            stops = []  # (clip time, length, ad, info)
            for ad in pausing:
                ainfo, length = a_info[ad["id"]], a_len[ad["id"]]
                stops += [(t, length, dict(ad, y=plan[ad["id"]]["y"]), ainfo) for t in plan[ad["id"]]["times"]]
            stops.sort(key=lambda x: x[0])
            stops = stops[:30]
            if stops:
                k = len(stops)
                # k+1 running pieces [pv0..pvk] + k copies [pv(k+1)..pv(2k)] to grab the frozen frames from
                graph.append(f"[{cur}]fps={fps},format=yuv420p,split={2 * k + 1}" + "".join(f"[pv{i}]" for i in range(2 * k + 1)))
                graph.append(f"[{acur}]asplit={k + 1}" + "".join(f"[pa{i}]" for i in range(k + 1)))
                seq, prev, shift, new_times = [], 0.0, 0.0, []
                for i, (t, length, ad, ainfo) in enumerate(stops):
                    t = min(max(t, prev), dur)
                    graph.append(f"[pv{i}]trim={prev:.3f}:{t:.3f},setpts=PTS-STARTPTS[pm{i}]")
                    graph.append(f"[pa{i}]atrim={prev:.3f}:{t:.3f},asetpts=PTS-STARTPTS[pq{i}]")
                    fr = max(0.0, min(t, dur - 0.05))
                    graph.append(f"[pv{k + 1 + i}]trim=start={fr:.3f}:duration=0.05,setpts=PTS-STARTPTS,"
                                 f"tpad=stop_mode=clone:stop_duration={length:.3f},trim=duration={length:.3f},setpts=PTS-STARTPTS[pf{i}]")
                    graph.append(f"anullsrc=r=48000:cl=stereo,atrim=0:{length:.3f},asetpts=PTS-STARTPTS[ps{i}]")
                    seq += [f"[pm{i}][pq{i}]", f"[pf{i}][ps{i}]"]
                    new_times.append((t + shift, length, ad, ainfo))
                    shift += length
                    prev = t
                graph.append(f"[pv{k}]trim=start={prev:.3f},setpts=PTS-STARTPTS[pm{k}]")
                graph.append(f"[pa{k}]atrim=start={prev:.3f},asetpts=PTS-STARTPTS[pq{k}]")
                seq.append(f"[pm{k}][pq{k}]")
                graph.append("".join(seq) + f"concat=n={len(seq)}:v=1:a=1[pzv][pza]")
                cur, acur = "pzv", "pza"
                dur += shift
                for j, (t2, length, ad, ainfo) in enumerate(new_times):
                    progress(0.02 + 0.08 * pre_done / max(1, n_pre), f"Готовлю рекламу «{ad.get('name', '')}»")
                    piece = _prerender_overlay(ad, ainfo, length, length, fps, W, work, cancel)
                    inputs += ["-itsoffset", f"{t2:.3f}", "-i", str(piece)]
                    idx = n_in
                    n_in += 1
                    gate = f"between(t,{t2:.3f},{t2 + length:.3f})"
                    x, y = float(ad.get("x", 0.5)), float(ad.get("y", 0.5))
                    graph.append(f"[{cur}][{idx}:v]overlay=x='W*{x:.4f}-w/2':y='H*{y:.4f}-h/2':eof_action=pass:enable='{gate}'[pz{idx}]")
                    cur = f"pz{idx}"
                    if ainfo["kind"] == "video" and ainfo["has_audio"] and ad.get("audio", True):
                        graph.append(f"[{idx}:a]asetpts=PTS-STARTPTS,adelay={int(t2 * 1000)}:all=1,volume=0:enable='not({gate})'[pza{idx}]")
                        graph.append(f"[{acur}][pza{idx}]amix=inputs=2:duration=first:normalize=0[pzm{idx}]")
                        acur = f"pzm{idx}"
                pre_done += len(pausing)

        for ad in overlays:
            occ = plan[ad["id"]]["times"]
            if not occ:
                continue
            ad = dict(ad, y=plan[ad["id"]]["y"])
            ainfo, length = a_info[ad["id"]], a_len[ad["id"]]
            repeat = bool(ad.get("repeat")) and not ad.get("whole")
            period = max(length, float(ad.get("interval", 60))) if repeat else length
            progress(0.02 + 0.08 * pre_done / max(1, n_pre), f"Готовлю рекламу «{ad.get('name', '')}»")
            piece = _prerender_overlay(ad, ainfo, period, length, fps, W, work, cancel)
            pre_done += 1
            first = occ[0]
            last_end = occ[-1] + length
            loop = ["-stream_loop", "-1"] if repeat and len(occ) > 1 else []
            inputs += loop + ["-itsoffset", f"{first:.3f}", "-i", str(piece)]
            idx = n_in
            n_in += 1
            gate = f"between(t,{first:.3f},{last_end:.3f})"
            x = float(ad.get("x", 0.5))
            y = float(ad.get("y", 0.15))
            graph.append(f"[{cur}][{idx}:v]overlay=x='W*{x:.4f}-w/2':y='H*{y:.4f}-h/2':"
                         f"eof_action=pass:enable='{gate}'[ov{idx}]")
            cur = f"ov{idx}"
            if ainfo["kind"] == "video" and ainfo["has_audio"] and ad.get("audio", True):
                duck = float(ad.get("duck", 0.35))
                graph.append(f"[{idx}:a]asetpts=PTS-STARTPTS,adelay={int(first * 1000)}:all=1,volume=0:enable='not({gate})'[ada{idx}]")
                graph.append(f"[{acur}]volume={duck:.2f}:enable='" +
                             "+".join(f"between(t,{t:.3f},{t + length:.3f})" for t in occ) +
                             f"'[duck{idx}]")
                graph.append(f"[duck{idx}][ada{idx}]amix=inputs=2:duration=first:normalize=0[am{idx}]")
                acur = f"am{idx}"

        if opts.get("normalize_audio", True):
            graph.append(f"[{acur}]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[an]")
            acur = "an"

        # background music: auto level = 18 dB under the voice (-14 LUFS → -32 LUFS) ± user gain,
        # optional ducking (sidechain on the voice), fades; looped if shorter than the clip
        music = _music_cfg(mcfg)
        if music:
            gain = float(music.get("volume_db", 0) or 0)
            off = max(0.0, float(music.get("start", 0) or 0))
            inputs += ["-stream_loop", "-1", "-ss", f"{off:.3f}", "-i", music["file"]]
            mi = n_in
            n_in += 1
            fi = max(0.0, float(music.get("fade_in", 1.0) or 0))
            fo = max(0.0, float(music.get("fade_out", 1.5) or 0))
            chain = (f"[{mi}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:{dur:.3f},"
                     f"asetpts=PTS-STARTPTS")
            if music.get("auto", True):
                chain += f",loudnorm=I={-32 + gain:.1f}:TP=-3:LRA=11,aresample=48000"
            elif abs(gain) > 0.05:
                chain += f",volume={gain:.1f}dB"
            if fi > 0:
                chain += f",afade=t=in:d={min(fi, dur / 2):.2f}"
            if fo > 0:
                chain += f",afade=t=out:st={max(0.0, dur - fo):.2f}:d={min(fo, dur):.2f}"
            graph.append(chain + "[mus]")
            if music.get("duck", True) and vvol > 0.01:
                graph.append(f"[{acur}]asplit[vo1][vo2]")
                graph.append("[mus][vo2]sidechaincompress=threshold=0.04:ratio=5:attack=20:release=400[musd]")
                graph.append("[vo1][musd]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[amx]")
            else:
                graph.append(f"[{acur}][mus]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95[amx]")
            acur = "amx"

        # insert-mode ads (cut main video and splice ad in)
        total = dur
        ins_points = []
        for ad in inserts:
            ainfo = _ad_info(ad["file"])
            occ = ad_occurrences(ad, dur)
            if not occ:
                continue
            progress(0.02 + 0.08 * pre_done / max(1, n_pre), f"Готовлю вставку «{ad.get('name', '')}»")
            path, length = _prerender_insert(ad, ainfo, fps, W, H, work, cancel)
            pre_done += 1
            inputs += ["-i", str(path)]
            for t in occ:
                ins_points.append((min(t, dur), n_in, length))
            n_in += 1
        if ins_points:
            ins_points.sort()
            k = len(ins_points)
            graph.append(f"[{cur}]fps={fps},format=yuv420p,split={k + 1}" + "".join(f"[vs{i}]" for i in range(k + 1)))
            graph.append(f"[{acur}]asplit={k + 1}" + "".join(f"[as{i}]" for i in range(k + 1)))
            uses = {}
            for _, idx, _ in ins_points:
                uses[idx] = uses.get(idx, 0) + 1
            for idx, n in uses.items():
                graph.append(f"[{idx}:v]split={n}" + "".join(f"[iv{idx}_{j}]" for j in range(n)))
                graph.append(f"[{idx}:a]asplit={n}" + "".join(f"[ia{idx}_{j}]" for j in range(n)))
            seq = []
            prev = 0.0
            used = {i: 0 for i in uses}
            for i, (t, idx, length) in enumerate(ins_points):
                graph.append(f"[vs{i}]trim={prev:.3f}:{t:.3f},setpts=PTS-STARTPTS[mv{i}]")
                graph.append(f"[as{i}]atrim={prev:.3f}:{t:.3f},asetpts=PTS-STARTPTS[ma{i}]")
                j = used[idx]
                used[idx] += 1
                seq += [f"[mv{i}][ma{i}]", f"[iv{idx}_{j}][ia{idx}_{j}]"]
                prev = t
                total += length
            graph.append(f"[vs{k}]trim=start={prev:.3f},setpts=PTS-STARTPTS[mv{k}]")
            graph.append(f"[as{k}]atrim=start={prev:.3f},asetpts=PTS-STARTPTS[ma{k}]")
            seq.append(f"[mv{k}][ma{k}]")
            graph.append("".join(seq) + f"concat=n={len(seq)}:v=1:a=1[vout][aout]")
            cur, acur = "vout", "aout"
        else:
            graph.append(f"[{cur}]format=yuv420p[vout]")
            cur = "vout"

        enc = ff.pick_encoder(opts.get("encoder") or s["encoder"])
        out_path = Path(opts["out_path"])
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_out = work / "out.mp4"
        args = inputs + ["-filter_complex", ";".join(graph), "-map", f"[{cur}]", "-map", f"[{acur}]",
                         "-r", f"{fps}", "-t", f"{total:.3f}"]
        args += ff.encoder_args(enc, opts.get("quality") or s["quality"])
        args += ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart",
                 "-metadata", f"title={clip.get('title', '')}", str(tmp_out)]

        def _p(f):
            progress(0.1 + 0.9 * f, "Рендер")
        try:
            ff.run_with_progress(args, total, _p, cancel, cwd=str(work))
        except ff.FFError:
            if enc != "cpu":  # GPU encoder failed mid-way → retry on CPU
                log.warning("Кодировщик %s упал, повтор на CPU", enc)
                i = args.index("-c:v")
                j = args.index("-c:a")
                args = args[:i] + ff.encoder_args("cpu", opts.get("quality") or s["quality"]) + args[j:]
                ff.run_with_progress(args, total, _p, cancel, cwd=str(work))
            else:
                raise
        shutil.move(str(tmp_out), str(out_path))
        if opts.get("cover", s.get("cover_image", True)):
            # a cover picture next to the clip (same name, .jpg): a frame of the finished clip, title included
            try:
                ff.run([ff.find_tool(), "-v", "error", "-y", "-ss", f"{min(1.5, total / 3):.2f}", "-i", str(out_path),
                        "-frames:v", "1", "-q:v", "2", str(out_path.with_suffix(".jpg"))], timeout=60)
            except Exception as e:  # noqa: BLE001
                log.warning("Обложка не сохранилась: %s", e)
        progress(1.0, "Готово")
        return str(out_path)
    finally:
        shutil.rmtree(work, ignore_errors=True)
