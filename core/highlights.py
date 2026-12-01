"""Highlight detection.

Heuristic engine (no neural net): loudness spikes, chat activity, speech rate & emotional words,
scene-change density. Optional AI engine: LLM ranks transcript windows; optional vision check
lets a multimodal model "look" at frames of every candidate.
"""
import json
import math
import re
import subprocess
from pathlib import Path

import numpy as np

from . import ai
from . import ffmpeg as ff
from .util import fmt_time, load_settings, log, new_id, temp_dir

EMO_WORDS = [
    "аха", "ахах", "хах", "хаха", "лол", "ору", "жесть", "капец", "ого", "вау", "офигеть", "охренеть",
    "нифига", "чего", "что?!", "не может быть", "да ладно", "го", "погнали", "имба", "гг", "клатч",
    "эйс", "минус", "убил", "кринж", "база", "ужас", "блин", "кошмар", "ааа", "ыы", "смотри", "смотрите",
    "lol", "lmao", "omg", "wtf", "no way", "let's go", "lets go", "insane", "crazy", "clutch", "ace",
    "what", "holy", "bro", "dude", "haha", "wow",
]
_emo_re = re.compile("|".join(re.escape(w) for w in sorted(EMO_WORDS, key=len, reverse=True)), re.I)


# ---------------------------------------------------------------- signals

def _rolling_median(x: np.ndarray, win: int) -> np.ndarray:
    if len(x) == 0:
        return x
    win = max(3, min(win, len(x) // 2 * 2 + 1))
    pad = win // 2
    xp = np.pad(x, pad, mode="edge")
    # median on decimated windows for speed on very long streams
    step = 1 if len(x) < 20000 else 5
    idx = np.arange(0, len(x), step)
    from numpy.lib.stride_tricks import sliding_window_view
    w = sliding_window_view(xp, win)[idx]
    med = np.median(w, axis=1)
    return np.interp(np.arange(len(x)), idx, med)


def _smooth(x: np.ndarray, k: int) -> np.ndarray:
    if k <= 1 or len(x) < k:
        return x
    return np.convolve(x, np.ones(k) / k, mode="same")


def _z(x: np.ndarray, base_win: int = 180) -> np.ndarray:
    if len(x) == 0 or not np.any(x):
        return np.zeros_like(x, dtype=float)
    med = _rolling_median(x, base_win)
    mad = np.median(np.abs(x - np.median(x))) * 1.4826 + 1e-6
    return np.clip((x - med) / mad, 0, 6)


def audio_signal(src: str, duration: float, cancel=None, prog=None) -> np.ndarray:
    """Loudness (dB RMS) per second, streamed — works on 12h+ recordings with little RAM."""
    sr = 4000
    p = ff.popen([ff.find_tool(), "-hide_banner", "-loglevel", "error", "-i", src, "-vn", "-ac", "1",
                  "-ar", str(sr), "-f", "s16le", "-"], stdout=subprocess.PIPE)
    out = []
    block = sr * 2 * 30  # 30 s
    buf = b""
    sec = 0
    try:
        while True:
            if cancel is not None and cancel.is_set():
                p.kill()
                raise ff.Cancelled()
            chunk = p.stdout.read(block)
            if not chunk:
                break
            buf += chunk
            n = len(buf) // (sr * 2)
            if n:
                a = np.frombuffer(buf[:n * sr * 2], dtype=np.int16).astype(np.float32).reshape(n, sr)
                rms = np.sqrt(np.mean(a * a, axis=1)) + 1.0
                out.extend((20 * np.log10(rms / 32768.0)).tolist())
                buf = buf[n * sr * 2:]
                sec += n
                if prog and duration:
                    prog(min(0.99, sec / duration))
    finally:
        p.stdout.close()
        p.wait()
    return np.array(out, dtype=float)


def chat_signal(chat_file: str, n: int) -> np.ndarray:
    arr = np.zeros(n)
    if not chat_file or not Path(chat_file).exists():
        return arr
    keys_s = ("content_offset_seconds", "contentOffsetSeconds", "offset_seconds")
    keys_ms = ("videoOffsetTimeMsec", "offsetMs", "timeOffsetMs")
    times = []

    def walk(o):
        if isinstance(o, dict):
            for k in keys_s:
                if k in o:
                    try:
                        times.append(float(o[k]))
                        return
                    except Exception:
                        pass
            for k in keys_ms:
                if k in o:
                    try:
                        times.append(float(o[k]) / 1000)
                        return
                    except Exception:
                        pass
            for v in o.values():
                walk(v)
        elif isinstance(o, list):
            for v in o:
                walk(v)

    txt = Path(chat_file).read_text("utf-8", "replace")
    try:
        walk(json.loads(txt))
    except Exception:
        for line in txt.splitlines():
            try:
                walk(json.loads(line))
            except Exception:
                continue
    for t in times:
        i = int(t)
        if 0 <= i < n:
            arr[i] += 1
    log.info("Чат: %d сообщений", len(times))
    return arr


def speech_signal(transcript: dict, n: int) -> tuple:
    rate = np.zeros(n)
    emo = np.zeros(n)
    for seg in (transcript or {}).get("segments", []):
        ws = seg.get("words") or []
        if ws:
            for w in ws:
                i = int(w["s"])
                if 0 <= i < n:
                    rate[i] += 1
        else:
            toks = seg["text"].split()
            a, b = int(seg["start"]), max(int(seg["start"]) + 1, int(seg["end"]))
            for i in range(a, min(b, n)):
                rate[i] += len(toks) / max(1, b - a)
        hits = len(_emo_re.findall(seg["text"])) + seg["text"].count("!") * 0.5
        if hits:
            a, b = int(seg["start"]), max(int(seg["start"]) + 1, int(seg["end"]))
            emo[a:min(b, n)] += hits
    return rate, emo


def scene_signal(src: str, n: int, cancel=None) -> np.ndarray:
    arr = np.zeros(n)
    p = ff.popen([ff.find_tool(), "-hide_banner", "-i", src, "-an", "-vf",
                  "fps=2,scale=160:-2,select='gt(scene,0.35)',showinfo", "-f", "null", "-"],
                 stderr=subprocess.PIPE)
    rx = re.compile(r"pts_time:([\d.]+)")
    for line in iter(p.stderr.readline, b""):
        if cancel is not None and cancel.is_set():
            p.kill()
            raise ff.Cancelled()
        m = rx.search(line.decode("utf-8", "replace"))
        if m:
            i = int(float(m.group(1)))
            if 0 <= i < n:
                arr[i] += 1
    p.wait()
    return arr


# ---------------------------------------------------------------- peak picking

def _snap(t: float, transcript: dict, which: str, tol: float = 3.0) -> float:
    best, bd = t, tol
    for seg in (transcript or {}).get("segments", []):
        v = seg["start"] if which == "start" else seg["end"]
        d = abs(v - t)
        if d < bd:
            best, bd = v, d
    return best


def _mmss(t):
    t = int(t)
    return f"{t // 3600}:{t % 3600 // 60:02d}:{t % 60:02d}" if t >= 3600 else f"{t // 60:02d}:{t % 60:02d}"


def _text_in(transcript, a, b, limit=400):
    parts = [s["text"] for s in (transcript or {}).get("segments", []) if s["end"] > a and s["start"] < b]
    return " ".join(parts)[:limit]


def pick_windows(score: np.ndarray, count: int, min_len: float, max_len: float, duration: float,
                 transcript: dict = None) -> list:
    if len(score) == 0:
        return []
    order = np.argsort(-score)
    chosen = []
    target = (min_len + max_len) / 2
    for i in order:
        if len(chosen) >= count:
            break
        if score[i] <= 0.05:
            break
        if any(abs(i - c["peak"]) < target * 0.9 for c in chosen):
            continue
        st = max(0.0, i - target * 0.65)
        en = min(duration, st + target)
        st = _snap(st, transcript, "start")
        en = _snap(en, transcript, "end")
        if en - st < min_len:
            en = min(duration, st + min_len)
        if en - st > max_len:
            en = st + max_len
        chosen.append({"peak": int(i), "start": round(st, 2), "end": round(en, 2), "raw": float(score[i])})
    if not chosen:
        return []
    mx = max(c["raw"] for c in chosen) or 1
    out = []
    for c in chosen:
        txt = _text_in(transcript, c["start"], c["end"], 80)
        title = (txt.split(".")[0][:60] if txt else f"Момент {_mmss(c['peak'])}").strip()
        out.append({"id": new_id(), "start": c["start"], "end": c["end"], "score": round(10 * c["raw"] / mx, 1),
                    "title": title or f"Момент {_mmss(c['peak'])}", "reason": "", "source": "heuristic"})
    return sorted(out, key=lambda x: -x["score"])


def heuristic(src, duration, transcript=None, chat_file=None, opts=None, prog=None, cancel=None):
    o = dict(load_settings()["highlights"])
    o.update(opts or {})
    pr = prog or (lambda f, m=None: None)
    n = int(math.ceil(duration)) + 1
    total = np.zeros(n)
    detail = {}
    if o.get("use_audio", True):
        pr(0.02, "Анализ громкости")
        a = audio_signal(src, duration, cancel, lambda f: pr(0.02 + 0.5 * f, "Анализ громкости"))
        a = np.resize(a, n) if len(a) else np.zeros(n)
        za = _z(_smooth(a, 3))
        total += 1.0 * za
        detail["audio"] = za
    if o.get("use_chat", True) and chat_file:
        pr(0.55, "Анализ чата")
        c = _smooth(chat_signal(chat_file, n), 10)
        zc = _z(c)
        total += 1.4 * zc
        detail["chat"] = zc
    if o.get("use_speech", True) and transcript:
        pr(0.6, "Анализ речи")
        rate, emo = speech_signal(transcript, n)
        total += 0.6 * _z(_smooth(rate, 5)) + 1.0 * np.clip(_smooth(emo, 6) * 2, 0, 6)
    if o.get("use_scenes"):
        pr(0.65, "Анализ динамики кадра")
        total += 0.5 * _z(_smooth(scene_signal(src, n, cancel), 10))
    total = _smooth(total, 5)
    pr(0.9, "Выбор лучших моментов")
    res = pick_windows(total, int(o["count"]), float(o["min_len"]), float(o["max_len"]), duration, transcript)
    curve = _downsample(total, 600)
    return res, curve


def _downsample(x, m):
    if len(x) <= m:
        return [round(float(v), 3) for v in x]
    idx = np.linspace(0, len(x), m + 1).astype(int)
    return [round(float(x[a:b].max()), 3) for a, b in zip(idx[:-1], idx[1:])]


# ---------------------------------------------------------------- AI engine

SYS_HL = ("Ты — опытный редактор коротких вертикальных видео (TikTok, Shorts, Reels) по стримам. "
          "Ищешь моменты с сильным крючком в первые 2 секунды: смешное, эмоции, неожиданность, "
          "клатчи, конфликты, полезные советы, яркие цитаты. Момент должен быть законченным по смыслу. "
          "Отвечай ТОЛЬКО JSON-массивом без пояснений.")


def ai_rank(src, duration, transcript, heur: list, opts=None, prog=None, cancel=None):
    o = dict(load_settings()["highlights"])
    o.update(opts or {})
    pr = prog or (lambda f, m=None: None)
    segs = (transcript or {}).get("segments", [])
    count = int(o["count"])
    cands = []
    if segs:
        win = 900.0
        n_win = max(1, int(math.ceil(duration / win)))
        per = max(2, int(math.ceil(count * 1.6 / n_win)))
        for wi in range(n_win):
            if cancel is not None and cancel.is_set():
                raise ff.Cancelled()
            a, b = wi * win, (wi + 1) * win
            lines = [f"[{fmt_time(s['start'])[:-3]}|{s['start']:.0f}-{s['end']:.0f}] {s['text']}"
                     for s in segs if a <= s["start"] < b]
            if not lines:
                continue
            hints = [f"{h['start']:.0f}-{h['end']:.0f} (сила {h['score']})" for h in heur if a <= h["start"] < b]
            prompt = (f"Фрагмент стрима {fmt_time(a)}–{fmt_time(min(b, duration))}. "
                      f"Длина клипа: от {o['min_len']} до {o['max_len']} секунд.\n"
                      f"Сигналы (всплески громкости/чата): {', '.join(hints) or 'нет'}\n\n"
                      "Транскрипт (в скобках — секунды начала-конца):\n" + "\n".join(lines)[:24000] +
                      f"\n\nВыбери до {per} лучших моментов. Формат: "
                      '[{"start": сек, "end": сек, "title": "цепляющий заголовок до 60 символов", '
                      '"score": 1-10, "reason": "почему зайдёт", "hook": "первая фраза-крючок"}]')
            pr(0.05 + 0.75 * wi / n_win, f"ИИ анализирует часть {wi + 1}/{n_win}")
            try:
                arr = ai.extract_json(ai.chat([{"role": "user", "content": prompt}], SYS_HL, 2500))
                for x in arr if isinstance(arr, list) else arr.get("moments", []):
                    st, en = float(x["start"]), float(x["end"])
                    if en - st < 3:
                        continue
                    en = min(en, st + float(o["max_len"]))
                    if en - st < float(o["min_len"]):
                        en = min(duration, st + float(o["min_len"]))
                    cands.append({"id": new_id(), "start": round(st, 2), "end": round(en, 2),
                                  "score": float(x.get("score", 5)), "title": str(x.get("title", ""))[:80],
                                  "reason": str(x.get("reason", ""))[:300], "hook": str(x.get("hook", ""))[:120],
                                  "source": "ai"})
            except ai.AIError as e:
                log.warning("ИИ часть %d: %s", wi, e)
                if wi == 0 and not cands:
                    raise
    else:
        cands = [dict(h) for h in heur]
    # boost candidates that coincide with heuristic peaks
    for c in cands:
        for h in heur:
            if h["start"] < c["end"] and c["start"] < h["end"]:
                c["score"] = round(min(10.0, c["score"] + 0.15 * h["score"]), 1)
                break
    if o.get("vision") or load_settings()["ai"].get("vision"):
        cands = vision_check(src, cands[:count * 2], transcript, pr, cancel)
    cands.sort(key=lambda x: -x["score"])
    final = []
    for c in cands:
        if all(c["end"] <= f["start"] or c["start"] >= f["end"] for f in final):
            final.append(c)
        if len(final) >= count:
            break
    return final


def vision_check(src, cands, transcript, prog=None, cancel=None):
    """Let a vision model look at frames of each candidate and re-score it."""
    work = temp_dir() / f"vis_{new_id()}"
    work.mkdir(parents=True, exist_ok=True)
    pr = prog or (lambda f, m=None: None)
    fails = 0
    try:
        for i, c in enumerate(cands):
            if cancel is not None and cancel.is_set():
                raise ff.Cancelled()
            pr(0.8 + 0.18 * i / max(1, len(cands)), f"ИИ смотрит кадры {i + 1}/{len(cands)}")
            imgs = []
            for k, frac in enumerate((0.15, 0.5, 0.85)):
                t = c["start"] + (c["end"] - c["start"]) * frac
                pth = work / f"{i}_{k}.jpg"
                try:
                    ff.extract_frame(src, t, str(pth), 512)
                    imgs.append(ai.img_b64(str(pth)))
                except Exception:
                    pass
            if not imgs:
                continue
            txt = _text_in(transcript, c["start"], c["end"], 700)
            prompt = (f"Это 3 кадра из потенциального клипа ({c['end'] - c['start']:.0f} сек) со стрима. "
                      f"Речь: «{txt or 'нет речи'}». Оцени, насколько это зайдёт как вертикальный клип. "
                      'Ответ JSON: {"score": 1-10, "title": "заголовок до 60 символов", "reason": "кратко"}')
            try:
                r = ai.extract_json(ai.chat([{"role": "user", "content": prompt, "images": imgs}], max_tokens=300,
                                            timeout=75))
                fails = 0
                c["score"] = round((c["score"] + float(r.get("score", c["score"]))) / 2, 1)
                if r.get("title"):
                    c["title"] = str(r["title"])[:80]
                if r.get("reason"):
                    c["reason"] = str(r["reason"])[:300]
                c["source"] = "ai+vision"
            except ai.AIError as e:
                log.warning("Vision: %s", e)
                fails += 1
                if "не настроен" in str(e) or "HTTP 4" in str(e) or fails >= 2:
                    log.warning("Проверка кадров пропущена — провайдер не отвечает, остаются оценки по тексту")
                    break
        return cands
    finally:
        import shutil
        shutil.rmtree(work, ignore_errors=True)


def detect(src, duration, transcript=None, chat_file=None, opts=None, prog=None, cancel=None):
    o = dict(load_settings()["highlights"])
    o.update(opts or {})
    pr = prog or (lambda f, m=None: None)
    mode = o.get("mode", "auto")
    use_ai = mode == "ai" or (mode == "auto" and ai.is_configured())
    has_speech = bool((transcript or {}).get("segments"))
    if use_ai and not has_speech and not (o.get("vision") or load_settings()["ai"].get("vision")):
        use_ai = False  # nothing for the model to read — the signal-based engine decides
    heur, curve = heuristic(src, duration, transcript, chat_file, o,
                            (lambda f, m=None: pr(f * (0.4 if use_ai else 1.0), m)), cancel)
    if not use_ai:
        return {"moments": heur, "curve": curve, "engine": "heuristic"}
    try:
        res = ai_rank(src, duration, transcript, heur, o, lambda f, m=None: pr(0.4 + 0.6 * f, m), cancel)
        return {"moments": res or heur, "curve": curve, "engine": "ai"}
    except ai.AIError as e:
        log.warning("ИИ недоступен (%s) — использую алгоритм без нейросети", e)
        return {"moments": heur, "curve": curve, "engine": "heuristic", "warning": str(e)}
