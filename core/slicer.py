"""Cut a long video into consecutive parts (fixed or random length), snapping cuts to quiet moments."""
import random

import numpy as np

from .highlights import audio_signal
from .util import new_id


def plan(duration: float, opts: dict, loud: np.ndarray = None) -> list:
    mode = opts.get("mode", "fixed")
    fixed = float(opts.get("length", 60))
    lo = float(opts.get("min", 60))
    hi = max(lo, float(opts.get("max", 120)))
    a = max(0.0, float(opts.get("skip_start", 0)))
    b = max(a + 1, duration - max(0.0, float(opts.get("skip_end", 0))))
    snap = float(opts.get("snap_window", 4)) if opts.get("snap", True) and loud is not None and len(loud) else 0
    max_n = int(opts.get("max_clips") or 0)
    rnd = random.Random(opts.get("seed"))
    title = opts.get("title") or "Часть {n}"
    out = []
    t = a
    while t < b - 5 and (max_n == 0 or len(out) < max_n):
        L = fixed if mode == "fixed" else rnd.uniform(lo, hi)
        end = min(t + L, b)
        if snap and end < b - 1:
            i0, i1 = int(max(t + L * 0.8, end - snap)), int(min(b - 1, end + snap))
            if i1 > i0 and i1 < len(loud):
                end = float(i0 + int(np.argmin(loud[i0:i1 + 1]))) + 0.5
        if b - end < min(lo if mode != "fixed" else fixed, 60) * 0.35:  # tiny tail → glue to this part
            end = b
        n = len(out) + 1
        out.append({"id": new_id(), "start": round(t, 2), "end": round(end, 2), "score": 0,
                    "title": title.replace("{n}", str(n)), "source": "slice", "reason": ""})
        t = end
    return out


def slice_video(src: str, duration: float, opts: dict, prog=None, cancel=None) -> list:
    loud = None
    if opts.get("snap", True):
        loud = audio_signal(src, duration, cancel, (lambda f: prog(f * 0.9, "Ищу паузы для ровных склеек")) if prog else None)
    return plan(duration, opts, loud)


def pick_ads(ads: list, index: int, strategy: str = "rotate", rnd: random.Random = None) -> list:
    """Always-on ads + one banner from the rotation pool for this clip."""
    on = [a for a in ads if a.get("enabled", True)]
    always = [a for a in on if not a.get("rotate")]
    pool = [a for a in on if a.get("rotate")]
    if not pool:
        return always
    if strategy == "random":
        r = rnd or random.Random(index)
        choice = pool[r.randrange(len(pool))]
    else:
        choice = pool[index % len(pool)]
    return always + [choice]
