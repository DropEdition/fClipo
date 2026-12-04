"""Speech recognition: local Faster-Whisper or cloud API (OpenAI / Groq compatible)."""
import os
import re
import shutil
import threading
from pathlib import Path

from . import ai
from . import ffmpeg as ff
from .util import app_root, data_dir, load_settings, log, new_id, temp_dir

_model_cache = {}
_model_lock = threading.Lock()


def whisper_available() -> bool:
    try:
        import faster_whisper  # noqa: F401
        return True
    except Exception:
        return False


def cuda_available() -> bool:
    _add_cuda_paths()
    try:
        import ctranslate2
        return ctranslate2.get_cuda_device_count() > 0 and cuda_libs_ok()
    except Exception:
        return False


def _add_cuda_paths():
    """Make cuBLAS/cuDNN DLLs from pip 'nvidia-*' packages (bundled or installed) visible on Windows."""
    if os.name != "nt" or getattr(_add_cuda_paths, "done", False):
        return
    _add_cuda_paths.done = True
    roots = [app_root() / "nvidia"]
    try:
        import nvidia  # type: ignore
        roots += [Path(p) for p in nvidia.__path__]
    except Exception:
        pass
    for r in roots:
        if r.is_dir():
            for b in r.glob("*/bin"):
                try:
                    os.add_dll_directory(str(b))
                    os.environ["PATH"] = str(b) + os.pathsep + os.environ.get("PATH", "")
                except Exception:
                    pass


def cuda_libs_ok() -> bool:
    """CUDA device alone is not enough: cuBLAS/cuDNN DLLs must be loadable too."""
    if os.name != "nt":
        return True
    _add_cuda_paths()
    import ctypes
    try:
        ctypes.WinDLL("cublas64_12.dll")
        return True
    except OSError:
        return False


def _get_model(name: str, device_pref: str):
    _add_cuda_paths()
    from faster_whisper import WhisperModel
    want_cuda = device_pref == "cuda" or (device_pref == "auto" and cuda_available())
    if want_cuda and not cuda_libs_ok():
        log.warning("Библиотеки CUDA (cuBLAS) не найдены — распознаю речь на процессоре")
        want_cuda = False
    device = "cuda" if want_cuda else "cpu"
    key = (name, device)
    with _model_lock:
        if key not in _model_cache:
            _model_cache.clear()
            ct = "float16" if device == "cuda" else "int8"
            log.info("Загружаю Whisper %s на %s (%s)", name, device, ct)
            try:
                _model_cache[key] = WhisperModel(name, device=device, compute_type=ct,
                                                 download_root=str(data_dir() / "models"))
            except Exception as e:
                if device == "cuda":
                    log.warning("CUDA не сработала (%s) — переключаюсь на CPU", e)
                    _model_cache[key] = WhisperModel(name, device="cpu", compute_type="int8",
                                                     download_root=str(data_dir() / "models"))
                else:
                    raise
        return _model_cache[key]


def _pcm_chunks(path: str, duration: float, chunk: float, cancel=None, offset: float = 0.0):
    """Yields (absolute start, pcm) for [offset, offset + duration]."""
    import numpy as np
    st = 0.0
    while st < max(duration, 0.1):
        if cancel is not None and cancel.is_set():
            raise ff.Cancelled()
        ln = min(chunk, duration - st) if duration - st > 0.1 else chunk
        r = ff.run([ff.find_tool(), "-hide_banner", "-loglevel", "error", "-ss", f"{offset + st:.3f}", "-t", f"{ln:.3f}",
                    "-i", str(path), "-vn", "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], timeout=900)
        yield offset + st, np.frombuffer(r.stdout, dtype=np.float32).copy()
        st += chunk


# Phrases Whisper "hears" in silence / music (learned from subtitle credits) — dropped from the result.
_HALLUCINATIONS = re.compile(
    r"(субтитр\w*\s+(сделал|создавал|подготовил|делал)|редактор субтитров|корректор|продолжение следует|"
    r"спасибо за (просмотр|внимание)|подписывайтесь на (канал|наш)|dimatorzok|amara\.org|"
    r"thanks for watching|subtitles by|ставьте лайк)", re.I)

_PROMPTS = {
    "ru": "Привет, ребята! Ну что, погнали. Смотрите, что сейчас будет — это просто жесть, да?",
    "uk": "Привіт, друзі! Ну що, погнали. Дивіться, що зараз буде.",
    "en": "Hey guys! Okay, let's go. Look at this — that's insane, right?",
}


def resolve_model(name: str, device_pref: str) -> str:
    """«auto»: Turbo when the NVIDIA card can run it, Small on the processor (Turbo on a CPU is very slow)."""
    if name != "auto":
        return name
    gpu = device_pref != "cpu" and cuda_available() and cuda_libs_ok()
    return "large-v3-turbo" if gpu else "small"


def _context_words(context: str, limit: int = 12) -> str:
    """Names from the video / channel title («ZLOYn — МАРАФОН GTA») → hints so Whisper spells nicknames right."""
    if not context:
        return ""
    words, seen = [], set()
    for w in re.findall(r"[A-Za-zА-Яа-яЁё0-9][\w'’-]{2,}", context):
        k = w.lower()
        if k in seen or sum(c.isdigit() for c in k) >= 3 or k in ("стрим", "день", "часть", "the", "and", "для", "это", "как"):
            continue
        seen.add(k)
        words.append(w)
        if len(words) >= limit:
            break
    return ", ".join(words)


def _whisper_kwargs(s: dict, lang, context: str = None) -> dict:
    vocab = ", ".join(x for x in ((s.get("whisper_vocab") or "").strip(), _context_words(context)) if x)
    prompt = _PROMPTS.get(lang or "", "")
    if vocab:
        prompt = (prompt + " " + vocab).strip()
    kw = dict(
        language=lang, word_timestamps=True, beam_size=5, best_of=5,
        # each window is decoded on its own: no "stuck" repeated phrases on long streams
        condition_on_previous_text=False,
        vad_filter=True, vad_parameters={"min_silence_duration_ms": 500, "speech_pad_ms": 250, "threshold": 0.4},
        no_speech_threshold=0.6, compression_ratio_threshold=2.4, log_prob_threshold=-1.0,
        hallucination_silence_threshold=2.0,
        initial_prompt=prompt or None,
    )
    if vocab:
        kw["hotwords"] = vocab
    return kw


def _model_transcribe(model, pcm, kw, on_seg=None):
    """Runs Whisper on one chunk. Segments are produced lazily, so they are consumed here one by one and
    `on_seg(seg)` reports progress while the chunk is still being recognized."""
    try:
        segs, info = model.transcribe(pcm, **kw)
    except TypeError:  # older faster-whisper without some options
        for k in ("hotwords", "hallucination_silence_threshold"):
            kw.pop(k, None)
        segs, info = model.transcribe(pcm, **kw)
    out = []
    for seg in segs:
        out.append(seg)
        if on_seg:
            on_seg(seg)
    return out, info


def _clean_segments(out: list) -> list:
    res, prev = [], None
    for seg in out:
        t = seg["text"].strip()
        if not t or _HALLUCINATIONS.search(t):
            continue
        if prev and t == prev["text"] and seg["start"] - prev["end"] < 1.5:  # same phrase repeated in a row
            continue
        res.append(seg)
        prev = seg
    return res


def transcribe(path: str, on_progress=None, cancel: threading.Event = None, engine: str = None,
               start: float = 0.0, end: float = None, model_name: str = None, context: str = None) -> dict:
    """Whole file, or only [start, end] (re-recognize one clip more accurately). Times are absolute.
    context: video / channel title — its names are suggested to Whisper (nicknames, games)."""
    s = load_settings()
    engine = engine or s["whisper_engine"]
    lang = s.get("language") or None
    if lang == "auto":
        lang = None
    full = ff.probe(path)["duration"] or 1
    start = max(0.0, float(start or 0))
    end = min(full, float(end)) if end else full
    duration = max(0.1, end - start)
    prog = on_progress or (lambda f, m=None: None)

    if engine == "api":
        return _transcribe_api(path, duration, lang or "ru", prog, cancel, offset=start)

    if not whisper_available():
        raise RuntimeError("Faster-Whisper не установлен. Выберите в Настройках «Распознавание: через API» "
                           "или установите полную версию fClipo.")
    name = resolve_model(model_name or s["whisper_model"], s["whisper_device"])
    prog(0.01, f"Загрузка модели Whisper {name} (первый раз скачивается)")
    model = _get_model(name, s["whisper_device"])
    out = []
    detected = lang
    # Decode audio ourselves (ffmpeg → float32 PCM, 10-min chunks) instead of letting faster-whisper
    # open the file with PyAV: avoids PyAV version issues and keeps RAM low on very long streams.
    for st, pcm in _pcm_chunks(path, duration, 600.0, cancel, offset=start):
        if pcm.size < 1600:
            continue
        kw = _whisper_kwargs(s, detected, context)

        def on_seg(seg, st=st):
            if cancel is not None and cancel.is_set():
                raise ff.Cancelled()
            done = seg.end + st - start
            prog(min(0.99, done / duration), f"Распознавание речи {int(done // 60)}/{max(1, int(duration // 60))} мин")
        prog(min(0.99, (st - start) / duration + 0.01), f"Распознавание речи {int((st - start) // 60)}/{max(1, int(duration // 60))} мин")
        try:
            segments, info = _model_transcribe(model, pcm, kw, on_seg)
        except RuntimeError as e:
            if not any(k in str(e).lower() for k in ("cuda", "cublas", "cudnn")):
                raise
            log.warning("Whisper на видеокарте упал (%s) — повтор на процессоре", e)
            with _model_lock:
                _model_cache.clear()
                from faster_whisper import WhisperModel
                _model_cache[(name, "cpu")] = model = WhisperModel(
                    name, device="cpu", compute_type="int8", download_root=str(data_dir() / "models"))
            segments, info = _model_transcribe(model, pcm, _whisper_kwargs(s, detected, context), on_seg)
        detected = detected or info.language
        for seg in segments:
            if cancel is not None and cancel.is_set():
                raise ff.Cancelled()
            out.append({
                "start": round(seg.start + st, 2), "end": round(seg.end + st, 2), "text": seg.text.strip(),
                "words": [{"w": w.word.strip(), "s": round(w.start + st, 2), "e": round(w.end + st, 2)}
                          for w in (seg.words or []) if w.word.strip() and getattr(w, "probability", 1) > 0.05],
            })
            t_done = seg.end + st - start
            prog(min(0.99, t_done / duration), f"Распознавание речи {int(t_done // 60)}/{int(duration // 60)} мин")
    return {"language": detected, "segments": _clean_segments(out), "engine": f"whisper-{name}"}


def merge_range(tr: dict, part: dict, start: float, end: float) -> dict:
    """Replace transcript segments inside [start, end] with a freshly recognized part."""
    tr = dict(tr or {"language": part.get("language"), "segments": []})
    keep = [sg for sg in tr.get("segments", []) if sg["end"] <= start or sg["start"] >= end]
    tr["segments"] = sorted(keep + part.get("segments", []), key=lambda sg: sg["start"])
    return tr


def _transcribe_api(path, duration, lang, prog, cancel, offset: float = 0.0) -> dict:
    work = temp_dir() / f"stt_{new_id()}"
    work.mkdir(parents=True, exist_ok=True)
    try:
        chunk = 600.0
        segs = []
        n = int(duration // chunk) + 1
        for i in range(n):
            if cancel is not None and cancel.is_set():
                raise ff.Cancelled()
            st = i * chunk
            if st >= duration:
                break
            ln = min(chunk, duration - st)
            st += offset
            mp3 = work / f"c{i}.mp3"
            ff.run([ff.find_tool(), "-hide_banner", "-loglevel", "error", "-y", "-ss", f"{st}", "-t", f"{ln}",
                    "-i", path, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", str(mp3)], timeout=600)
            prog(i / n, f"Распознавание через API: часть {i + 1}/{n}")
            r = ai.transcribe_api(str(mp3), lang)
            words = r.get("words") or []
            for sg in r.get("segments") or []:
                ws = [{"w": w["word"].strip(), "s": round(w["start"] + st, 2), "e": round(w["end"] + st, 2)}
                      for w in words if sg["start"] - 0.05 <= w["start"] < sg["end"] + 0.05]
                segs.append({"start": round(sg["start"] + st, 2), "end": round(sg["end"] + st, 2),
                             "text": sg["text"].strip(), "words": ws})
            if not r.get("segments") and r.get("text"):
                segs.append({"start": st, "end": st + ln, "text": r["text"], "words": []})
        prog(1.0, "Распознавание завершено")
        return {"language": lang, "segments": _clean_segments(segs), "engine": "api"}
    finally:
        shutil.rmtree(work, ignore_errors=True)
