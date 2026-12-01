"""Jump-cut: find pauses inside a clip and build a time map for cutting them out.

The threshold adapts to the clip: noise floor (quiet 15th percentile) and speech level (loud 90th percentile)
are measured on 50 ms windows, so a loud stream with constant game noise still gets its pauses detected."""
import numpy as np

from . import ffmpeg as ff

SR = 16000
WIN = 0.05


def _pcm(src: str, start: float, dur: float):
    r = ff.run([ff.find_tool(), "-hide_banner", "-loglevel", "error", "-ss", f"{start:.3f}", "-t", f"{dur:.3f}",
                "-i", str(src), "-vn", "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"], timeout=600)
    return np.frombuffer(r.stdout, dtype=np.float32)


def keep_intervals(src: str, start: float, dur: float, cfg: dict) -> list:
    """Clip-relative [(a, b), ...] to keep. Empty list = nothing worth cutting."""
    min_pause = max(0.2, float(cfg.get("min_pause", 0.7)))
    pad = 0.12
    pcm = _pcm(src, start, dur)
    n = int(SR * WIN)
    if pcm.size < n * 10:
        return []
    frames = pcm[: pcm.size // n * n].reshape(-1, n)
    db = 20 * np.log10(np.sqrt((frames ** 2).mean(axis=1)) + 1e-7)
    if cfg.get("threshold", "auto") == "auto":
        floor, speech = np.percentile(db, 15), np.percentile(db, 90)
        thr = floor + 0.4 * (speech - floor) if speech - floor > 6 else floor + 3
    else:
        thr = float(cfg.get("threshold_db", -35))
    quiet = db < thr
    pauses, i = [], 0
    while i < len(quiet):
        if quiet[i]:
            j = i
            while j < len(quiet) and quiet[j]:
                j += 1
            a, b = i * WIN, j * WIN
            if b - a >= min_pause:
                pauses.append((a + pad, b - pad))
            i = j
        else:
            i += 1
    if not pauses:
        return []
    keep, t = [], 0.0
    for a, b in pauses:
        if a - t > 0.05:
            keep.append((round(t, 3), round(a, 3)))
        t = b
    if dur - t > 0.05:
        keep.append((round(t, 3), round(dur, 3)))
    return keep if sum(b - a for a, b in keep) > 1.0 else []


def mapper(keep: list):
    """Clip time → time after the cut (None if the moment was removed)."""
    def f(t):
        acc = 0.0
        for a, b in keep:
            if t < a - 0.06:
                return acc if acc > 0 else None
            if t <= b + 0.06:
                return acc + min(max(t - a, 0.0), b - a)
            acc += b - a
        return None
    return f


def select_expr(keep: list) -> str:
    return "+".join(f"between(t,{a:.3f},{b:.3f})" for a, b in keep)
