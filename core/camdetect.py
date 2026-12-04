"""Find the streamer's webcam in a recording for the «Игра + вебка» layout.

1. 12 frames of the range are decoded at 960 px by ffmpeg.
2. Faces: YuNet (OpenCV DNN, assets/models/face_detection_yunet_2023mar.onnx) — finds small, turned faces and faces
   in headphones; Haar cascades are the fallback when the model is missing.
3. Faces at the same spot in many frames form candidates. Static game scenes also have such faces, so every
   candidate is grown to a box and scored by overlay evidence: a webcam is a rectangle with sharp static borders
   (or touching the frame edge), which shows up as straight lines on the edge map averaged over the frames.
Returns normalised {x, y, w, h} (0..1) or None."""
import os
import threading

import numpy as np

from . import ffmpeg as ff
from .util import app_root, log

AW = 960  # analysis width: small duo-stream webcams have faces of ~20 px at 480
MODEL = "face_detection_yunet_2023mar.onnx"
REC_MODEL = "face_recognition_sface_2021dec.onnx"  # OpenCV SFace: "is this the streamer from the screenshot?"
SAME_PERSON = 0.30  # SFace cosine similarity; OpenCV's own threshold for the same person is 0.363
_cache = {}
_lock = threading.Lock()
_det = None
_rec = None
_ref_cache = {}


def _model_path(name=MODEL):
    p = app_root() / "assets" / "models" / name
    return p if p.exists() else None


def _recognizer():
    global _rec
    if _rec is None:
        import cv2
        mp = _model_path(REC_MODEL)
        _rec = cv2.FaceRecognizerSF.create(str(mp), "") if mp is not None and hasattr(cv2, "FaceRecognizerSF") else False
    return _rec or None


def _embed(img, row):
    rec = _recognizer()
    if rec is None or row is None:
        return None
    try:
        return rec.feature(rec.alignCrop(img, row))
    except Exception:  # noqa: BLE001
        return None


def _similar(a, b) -> float:
    import cv2
    rec = _recognizer()
    return float(rec.match(a, b, cv2.FaceRecognizerSF_FR_COSINE)) if rec is not None and a is not None and b is not None else -1.0


def ref_embedding(path: str):
    """Face from the screenshot the user pasted (the biggest face in it) → SFace feature, or None."""
    import cv2
    try:
        key = (path, os.path.getmtime(path))
    except OSError:
        return None
    if key in _ref_cache:
        return _ref_cache[key]
    emb = None
    try:
        img = cv2.imdecode(np.fromfile(path, np.uint8), cv2.IMREAD_COLOR)  # unicode-safe path
        kind, det = _detector()
        if img is not None and kind == "yunet":
            h, w = img.shape[:2]
            sc = min(1.0, 1280 / max(w, h))
            if sc < 1:
                img = cv2.resize(img, (int(w * sc), int(h * sc)))
            det.setInputSize((img.shape[1], img.shape[0]))
            _, faces = det.detect(img)
            if faces is not None and len(faces):
                row = max(faces, key=lambda r: r[2] * r[3])
                emb = _embed(img, row)
    except Exception as e:  # noqa: BLE001
        log.warning("Скриншот лица не прочитан: %s", e)
    _ref_cache[key] = emb
    return emb


def ref_check(path: str) -> dict:
    """For the UI: is there a usable face on the screenshot?"""
    if _recognizer() is None:
        return {"ok": False, "error": "Модель сравнения лиц не найдена"}
    return {"ok": True} if ref_embedding(path) is not None else {"ok": False, "error": "На скриншоте не нашлось лица — нужен кадр, где лицо видно крупно"}


def _detector():
    """('yunet', FaceDetectorYN) or ('haar', [CascadeClassifier…])."""
    global _det
    if _det is not None:
        return _det
    import cv2
    mp = _model_path()
    if mp is not None and hasattr(cv2, "FaceDetectorYN"):
        _det = ("yunet", cv2.FaceDetectorYN.create(str(mp), "", (AW, AW), 0.6, 0.3, 500))
        return _det
    cas = []
    try:
        base = type(app_root())(cv2.data.haarcascades)
        for name in ("haarcascade_frontalface_default.xml", "haarcascade_profileface.xml"):
            c = cv2.CascadeClassifier(str(base / name))
            if not c.empty():
                cas.append(c)
    except Exception:  # noqa: BLE001
        pass
    if not cas:
        raise RuntimeError("Не найдена модель распознавания лиц")
    _det = ("haar", cas)
    return _det


def available() -> bool:
    try:
        _detector()
        return True
    except Exception:  # noqa: BLE001
        return False


def _frames(src: str, times: list, w: int, h: int) -> list:
    out = []
    for t in times:
        r = ff.run([ff.find_tool(), "-hide_banner", "-loglevel", "error", "-ss", f"{max(0.0, t):.3f}", "-i", src,
                    "-frames:v", "1", "-vf", f"scale={w}:{h}", "-pix_fmt", "bgr24", "-f", "rawvideo", "-"],
                   timeout=60, check=False)
        if r.returncode == 0 and len(r.stdout) >= w * h * 3:
            out.append(np.frombuffer(r.stdout[:w * h * 3], np.uint8).reshape(h, w, 3))
    return out


def _faces(frames: list) -> list:
    """[(frame index, x, y, fw, fh)] — one face per spot per frame."""
    import cv2
    kind, det = _detector()
    h, w = frames[0].shape[:2]
    res = []
    for i, f in enumerate(frames):
        found = []
        if kind == "yunet":
            det.setInputSize((w, h))
            _, faces = det.detect(f)
            for row in faces if faces is not None else []:
                x, y, fw, fh = (float(v) for v in row[:4])
                if fw >= 10 and fh >= 10:
                    found.append((x, y, fw, fh, float(row[14]), row))
        else:
            g = cv2.equalizeHist(cv2.cvtColor(f, cv2.COLOR_BGR2GRAY))
            mn = max(16, int(w * 0.016))
            for k, c in enumerate(det):
                for img, flip in ((g, False), (cv2.flip(g, 1), True)) if k == 1 else ((g, False),):
                    for (x, y, fw, fh) in c.detectMultiScale(img, 1.1, 5, minSize=(mn, mn)):
                        found.append((float(w - x - fw) if flip else float(x), float(y), float(fw), float(fh), 0.8, None))
        for x, y, fw, fh, conf, row in found:
            cx, cy = x + fw / 2, y + fh / 2
            if not any(r[0] == i and abs(cx - (r[1] + r[3] / 2)) < fw and abs(cy - (r[2] + r[4] / 2)) < fh for r in res):
                res.append((i, x, y, fw, fh, conf, row))
    return res


def _clusters(faces: list, n_frames: int) -> list:
    """Spots where a face is seen in many frames: [{box, s, seen, conf}], most seen first."""
    out, used = [], set()
    order = sorted(range(len(faces)), key=lambda k: -faces[k][3])
    for k in order:
        if k in used:
            continue
        x, y, fw, fh = faces[k][1:5]
        cx, cy, s = x + fw / 2, y + fh / 2, max(fw, fh)
        group = [m for m, f in enumerate(faces) if m not in used
                 and abs(f[1] + f[3] / 2 - cx) < s * 0.6 and abs(f[2] + f[4] / 2 - cy) < s * 0.6]
        seen = len({faces[m][0] for m in group})
        used.update(group)
        if seen >= max(2, int(n_frames * 0.25)):
            arr = np.array([faces[m][1:5] for m in group], float)
            box = np.median(arr, axis=0)
            reps = sorted(group, key=lambda m: -faces[m][5])[:3]  # the clearest views, for face matching
            out.append({"box": box, "s": float(max(box[2], box[3])), "seen": seen,
                        "conf": float(np.mean([faces[m][5] for m in group])),
                        "reps": [(faces[m][0], faces[m][6]) for m in reps]})
    return sorted(out, key=lambda c: -c["seen"])


def _merge(cands: list) -> list:
    """Two people in one webcam: neighbouring static faces of similar size at the same height → one region."""
    out = []
    for c in cands:
        x, y, fw, fh = c["box"]
        for o in out:
            ox, oy, ow, oh = o["box"]
            s = max(c["s"], o["s"])
            gap = max(ox - (x + fw), x - (ox + ow))
            if abs((y + fh / 2) - (oy + oh / 2)) < s * 0.9 and gap < s * 2.2 and 0.4 < c["s"] / o["s"] < 2.5:
                nx, ny = min(x, ox), min(y, oy)
                o["box"] = np.array([nx, ny, max(x + fw, ox + ow) - nx, max(y + fh, oy + oh) - ny])
                o["s"] = s
                o["seen"] = max(o["seen"], c["seen"])
                o["reps"] = o.get("reps", []) + c.get("reps", [])
                break
        else:
            out.append(dict(c))
    return out


def _content(frames: list):
    """Picture area without black letterbox / pillarbox bars: (x0, y0, x1, y1)."""
    # a real bar is black in EVERY frame; a dark game scene gets brighter somewhere in some frame
    m = np.stack([f.max(axis=2) for f in frames]).max(axis=0).astype(np.float32)
    h, w = m.shape
    rows, cols = np.percentile(m, 98, axis=1), np.percentile(m, 98, axis=0)
    y0 = next((i for i in range(h // 4) if rows[i] > 24), 0)
    y1 = next((h - i for i in range(h // 4) if rows[h - 1 - i] > 24), h)
    x0 = next((i for i in range(w // 4) if cols[i] > 24), 0)
    x1 = next((w - i for i in range(w // 4) if cols[w - 1 - i] > 24), w)
    return x0, y0, x1, y1


def _edge_maps(frames: list):
    st = np.stack([f.mean(axis=2).astype(np.float32) for f in frames])
    gx = np.abs(np.diff(st, axis=2)).mean(axis=0)  # vertical lines, shape (h, w-1)
    gy = np.abs(np.diff(st, axis=1)).mean(axis=0)  # horizontal lines, shape (h-1, w)
    return gx, gy


def _line(prof: np.ndarray, lo: int, hi: int, base: float):
    """Sharpest static line inside [lo, hi): index or None if nothing stands out. An overlay border is a 1–3 px
    peak above its neighbourhood; soft edges of the game scene are wider and score lower."""
    lo, hi = max(0, lo), min(len(prof), hi)
    if hi - lo < 2:
        return None
    pad = np.pad(prof, 6, mode="edge")
    best, bk = 0.0, None
    for k in range(lo, hi):
        around = np.r_[pad[k:k + 3], pad[k + 10:k + 13]].mean()  # 4–6 px to each side
        sc = prof[k] - around
        if sc > best:
            best, bk = sc, k
    return bk if bk is not None and best > max(base * 1.6, 5.0) else None


def _grow(face, s, gx, gy, w, h, content):
    """Box around the face region snapped to the webcam borders → (normalised box, sides with overlay evidence 0..4).
    The face region may hold two people of one webcam; s is the face size."""
    fx, fy, fw, fh = face
    X0, Y0, X1, Y1 = content
    # how far a webcam border can be from the face: a webcam is a few face sizes across
    lim = (fx - 3.6 * s, fx + fw + 3.6 * s, fy - 2.6 * s, fy + fh + 4.0 * s)
    L, R = fx - 1.9 * s, fx + fw + 1.9 * s  # first guess: a typical webcam box, face in the upper middle
    T, B = fy - 1.1 * s, fy + fh + 1.5 * s
    ev = 0
    for _ in range(2):
        r0, r1 = int(max(Y0, T)), int(min(Y1 - 1, B))
        c0, c1 = int(max(X0, L)), int(min(X1 - 1, R))
        colp = gx[r0:r1].mean(axis=0) if r1 > r0 else gx.mean(axis=0)
        rowp = gy[:, c0:c1].mean(axis=1) if c1 > c0 else gy.mean(axis=1)
        bc, br = float(np.median(colp)), float(np.median(rowp))
        # stay off the letterbox bars: their edge is the strongest line of all and is never the webcam
        sides = ((max(lim[0], X0 + 3), fx - 0.4 * s, colp, bc), (fx + fw + 0.4 * s, min(lim[1], X1 - 3), colp, bc),
                 (max(lim[2], Y0 + 3), fy - 0.3 * s, rowp, br), (fy + fh + 0.6 * s, min(lim[3], Y1 - 3), rowp, br))
        found = [_line(p, int(a), int(b), base) for a, b, p, base in sides]
        edge = [lim[0] <= X0 + 3, lim[1] >= X1 - 3, lim[2] <= Y0 + 3, lim[3] >= Y1 - 3]
        ev = sum(1 for f, e in zip(found, edge) if f is not None or e)
        l, r, t, b = found
        L = l + 1 if l is not None else (X0 if edge[0] else L)
        R = r + 1 if r is not None else (X1 if edge[1] else R)
        T = t + 1 if t is not None else (Y0 if edge[2] else T)
        B = b + 1 if b is not None else (Y1 if edge[3] else B)
    L, R = max(float(X0), L), min(float(X1), R)
    T, B = max(float(Y0), T), min(float(Y1), B)
    bw, bh = R - L, B - T
    # sanity: webcams are roughly 4:3 … 21:9; otherwise fall back to a 16:9 box around the face
    if bw <= s or bh <= s or not (0.6 <= bw / bh <= 2.6):
        ev = 0
        cx, cy = fx + fw / 2, fy + fh / 2
        bw = max(4.6 * s, fw + 2 * s)
        bh = bw * 9 / 16
        L = min(max(float(X0), cx - bw / 2), X1 - bw)
        T = min(max(float(Y0), cy - bh * 0.42), Y1 - bh)
    snapl = lambda v, a, m: float(a) if v - a < m * 0.03 else v  # noqa: E731
    snapr = lambda v, b, m: float(b) if b - v < m * 0.03 else v  # noqa: E731
    R, B = snapr(L + bw, X1, w), snapr(T + bh, Y1, h)
    L, T = snapl(L, X0, w), snapl(T, Y0, h)
    box = {"x": round(float(L) / w, 4), "y": round(float(T) / h, 4),
           "w": round(float(R - L) / w, 4), "h": round(float(B - T) / h, 4)}
    return box, ev


def detect(src: str, start: float = 0.0, end: float = None, info: dict = None, ref: str = None, n: int = 12) -> dict:
    """{cam: {x,y,w,h}, frames, sides, match?, alts: [other likely webcams]} or {cam: None, reason, fullcam?}.
    ref: screenshot with the streamer's face — the candidate that looks like it wins, even without visible borders."""
    info = info or ff.probe(src)
    dur = float(info.get("duration") or 0)
    a = max(0.0, float(start or 0))
    b = min(dur, float(end)) if end else dur
    if b - a < 1:
        a, b = 0.0, dur
    ref_emb = ref_embedding(ref) if ref and os.path.exists(ref) else None
    key = (os.path.abspath(src), int(a), int(b), ref if ref_emb is not None else None, n)
    with _lock:
        if key in _cache:
            return _cache[key]
    vw, vh = info.get("width") or 1920, info.get("height") or 1080
    w = AW
    h = int(round(w * vh / vw / 2)) * 2
    frames = _frames(src, [a + (b - a) * (i + 0.5) / n for i in range(n)], w, h)
    res = {"cam": None, "reason": "лицо стримера не найдено"}
    if len(frames) < 3:
        res = {"cam": None, "reason": "не удалось прочитать кадры"}
    else:
        faces = _faces(frames)
        cands = [c for c in _merge(_clusters(faces, len(frames))) if c["s"] < w * 0.14]
        best, scored = None, []
        content = _content(frames)
        if cands:
            gx, gy = _edge_maps(frames)
            for c in cands[:8]:
                box, ev = _grow(c["box"], c["s"], gx, gy, w, h, content)
                score = c["seen"] / len(frames) * c["conf"] + 0.35 * ev
                sim = -1.0
                if ref_emb is not None:
                    sim = max([_similar(ref_emb, _embed(frames[fi], row)) for fi, row in c.get("reps", []) if row is not None]
                              or [-1.0])
                    if sim >= SAME_PERSON:
                        score += 3 + 3 * sim  # the face from the screenshot beats every other cue
                scored.append((score, box, c["seen"], ev, sim))
                if best is None or score > best[0]:
                    best = (score, box, c["seen"], ev, sim)
        matched = best is not None and best[4] >= SAME_PERSON
        # a webcam either has visible borders, the face is there almost all the time (chroma-keyed cam),
        # or it is the face from the user's screenshot
        if best and (matched or best[3] >= 2 or best[2] >= len(frames) * 0.75):
            res = {"cam": best[1], "frames": best[2], "sides": best[3]}
            bc = next((c for c, sc in zip(cands[:8], scored) if sc is best), None)
            embs = [_embed(frames[fi], row) for fi, row in (bc or {}).get("reps", [])[:1] if row is not None]
            if embs and embs[0] is not None:
                res["_emb"] = embs[0]  # whose face this is — track() checks that a moved webcam shows the same person
            # other places that look like a webcam too (a second camera, a face in the game) — «Другая вебка»
            alts = []
            for sc in sorted(scored, key=lambda t: -t[0]):
                if sc is best or not (sc[3] >= 2 or sc[2] >= len(frames) * 0.5 or sc[4] >= SAME_PERSON):
                    continue
                if all(_far(sc[1], o) for o in [best[1]] + alts):
                    alts.append(sc[1])
            res["alts"] = alts[:4]
            if ref_emb is not None:
                res["match"] = round(best[4], 3)
                if not matched:
                    res["note"] = "лицо со скриншота в кадре не найдено — рамка по окну камеры"
        elif len({f[0] for f in faces if max(f[3], f[4]) > w * 0.1}) >= len(frames) * 0.5:
            res = {"cam": None, "fullcam": True, "reason": "камера на весь экран — лучше «Кроп» или «Размытый фон»"}
        elif best:
            res = {"cam": None, "reason": "не нашёл окно камеры — поставьте рамку вручную"}
        x0, y0, x1, y1 = content
        if (x1 - x0) < w * 0.98 or (y1 - y0) < h * 0.98:  # letterboxed source: the game area without black bars
            res["game"] = {"x": round(x0 / w, 4), "y": round(y0 / h, 4), "w": round((x1 - x0) / w, 4), "h": round((y1 - y0) / h, 4)}
    log.info("Поиск вебки %s [%d–%d с]: %s", os.path.basename(src), int(a), int(b), res)
    with _lock:
        _cache[key] = res
    return res


def _far(c1: dict, c2: dict) -> bool:
    """Two webcam boxes in clearly different places (centres apart by more than half a box)."""
    dx = abs((c1["x"] + c1["w"] / 2) - (c2["x"] + c2["w"] / 2))
    dy = abs((c1["y"] + c1["h"] / 2) - (c2["y"] + c2["h"] / 2))
    return dx > 0.5 * min(c1["w"], c2["w"]) or dy > 0.5 * min(c1["h"], c2["h"])


def track(src: str, start: float, end: float, info: dict = None, ref: str = None, step: float = 10.0) -> list:
    """A webcam that moves during the clip: [(seconds from clip start, box), …] — one entry per position,
    or [] when the camera stays in one place (or nothing reliable was found)."""
    info = info or ff.probe(src)
    a = max(0.0, float(start or 0))
    b = min(float(info.get("duration") or end or 0), float(end)) if end else float(info.get("duration") or 0)
    if b - a < step * 1.6:
        return []
    base = detect(src, a, b, info, ref)
    if not base.get("cam"):
        return []
    k = max(2, min(8, int(round((b - a) / step))))
    who = base.get("_emb")

    def look(s0, s1):
        r = detect(src, s0, s1, info, ref, n=6)
        # trust a window only with clear evidence (its borders, or the face from the screenshot)
        # and only when it shows the same person as the whole clip — not a face in the game
        if not r.get("cam") or not (r.get("sides", 0) >= 3 or r.get("match", -1) >= SAME_PERSON):
            return None
        if who is not None and r.get("_emb") is not None and _similar(who, r["_emb"]) < SAME_PERSON:
            return None
        return r["cam"]

    segs = []
    for i in range(k):
        s0, s1 = a + (b - a) * i / k, a + (b - a) * (i + 1) / k
        cam = look(s0, s1) or (segs[-1][1] if segs else base["cam"])
        if not segs:
            segs.append((0.0, cam))
        elif _far(cam, segs[-1][1]):
            # the move happened somewhere in the previous window: narrow it down by halves
            lo, hi = a + (b - a) * (i - 1) / k, s0
            for _ in range(2):
                mid = (lo + hi) / 2
                c = look(mid, hi)
                if c is not None and not _far(c, cam):
                    hi = mid
                else:
                    lo = mid
            segs.append((round(hi - a, 2), cam))
    if len(segs) < 2:
        return []
    log.info("Вебка двигается в %s [%d–%d с]: %d положений", os.path.basename(src), int(a), int(b), len(segs))
    return segs


def apply(layout: dict, src: str, start: float, end: float, info: dict = None) -> dict:
    """Layout with the detected webcam box when «Игра + вебка» asks for automatic search."""
    if not layout or layout.get("mode") != "split" or not layout.get("cam_auto"):
        return layout
    try:
        r = detect(src, start, end, info, layout.get("cam_ref"))
    except Exception as e:  # noqa: BLE001
        log.warning("Поиск вебки не удался: %s", e)
        return layout
    out = dict(layout, cam=r["cam"]) if r.get("cam") else dict(layout)
    g = layout.get("game") or {}
    if r.get("game") and g.get("w", 1) >= 0.99 and g.get("h", 1) >= 0.99:  # untouched full-frame game box
        out["game"] = r["game"]
    return out
