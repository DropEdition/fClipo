"""Short topical titles for clips ("В пещере", "Нашёл алмазы") — from speech and/or frames via an LLM."""
import shutil

from . import ai
from . import ffmpeg as ff
from .util import log, new_id, temp_dir

SYS = ("Ты придумываешь короткие заголовки для вертикальных роликов (TikTok/Shorts), нарезанных из длинного видео. "
       "Заголовок описывает, что происходит ИМЕННО в этом фрагменте, 2–6 слов, по-русски, без кавычек, "
       "без хэштегов и эмодзи. Пример: видео «100 дней в Майнкрафт», во фрагменте герой в пещере → «В пещере». ")


def _excerpt(transcript, a, b, limit=500):
    segs = (transcript or {}).get("segments", [])
    return " ".join(s["text"] for s in segs if s["end"] > a and s["start"] < b)[:limit]


def topic_titles(src: str, clips: list, transcript: dict, video_title: str, vision: bool = False,
                 prog=None, cancel=None) -> dict:
    """Return {clip_id: title}. Uses one batched text request; frames for clips without speech (or if vision)."""
    pr = prog or (lambda f, m=None: None)
    if not ai.is_configured() or not clips:
        return {}
    out = {}
    texts = {c["id"]: _excerpt(transcript, c["start"], c["end"]) for c in clips}
    need_vision = [c for c in clips if vision or len(texts[c["id"]]) < 40]
    speech = [c for c in clips if c not in need_vision]

    # batched text-only titles
    for i in range(0, len(speech), 25):
        if cancel is not None and cancel.is_set():
            raise ff.Cancelled()
        part = speech[i:i + 25]
        pr(0.1 + 0.4 * i / max(1, len(speech)), "ИИ придумывает заголовки")
        lines = "\n".join(f'{k + 1}. «{texts[c["id"]]}»' for k, c in enumerate(part))
        prompt = (f"Видео называется «{video_title}». Ниже речь из {len(part)} фрагментов. "
                  f"Дай заголовок каждому. Ответ — JSON-массив строк той же длины.\n\n{lines}")
        try:
            arr = ai.extract_json(ai.chat([{"role": "user", "content": prompt}], SYS, 1500, 0.6))
            for c, t in zip(part, arr if isinstance(arr, list) else []):
                if isinstance(t, str) and t.strip():
                    out[c["id"]] = t.strip().strip('"«»')[:70]
        except ai.AIError as e:
            log.warning("Заголовки (текст): %s", e)
            need_vision += part

    # per-clip frames
    if need_vision:
        work = temp_dir() / f"ttl_{new_id()}"
        work.mkdir(parents=True, exist_ok=True)
        try:
            for i, c in enumerate(need_vision):
                if cancel is not None and cancel.is_set():
                    raise ff.Cancelled()
                pr(0.5 + 0.5 * i / len(need_vision), f"ИИ смотрит фрагмент {i + 1}/{len(need_vision)}")
                imgs = []
                for k, frac in enumerate((0.25, 0.6)):
                    p = work / f"{i}_{k}.jpg"
                    try:
                        ff.extract_frame(src, c["start"] + (c["end"] - c["start"]) * frac, str(p), 512)
                        imgs.append(ai.img_b64(str(p)))
                    except Exception:
                        pass
                prompt = (f"Видео называется «{video_title}». Это кадры из одного фрагмента"
                          + (f", речь: «{texts[c['id']]}»" if texts[c["id"]] else "") +
                          '. Ответ JSON: {"title": "заголовок"}')
                try:
                    r = ai.extract_json(ai.chat([{"role": "user", "content": prompt, "images": imgs}], SYS, 200, 0.6))
                    t = (r.get("title") if isinstance(r, dict) else None) or ""
                    if t.strip():
                        out[c["id"]] = t.strip().strip('"«»')[:70]
                except ai.AIError as e:
                    log.warning("Заголовки (кадры): %s", e)
                    if "HTTP 4" in str(e) or "не настроен" in str(e) or "image" in str(e).lower():
                        break
        finally:
            shutil.rmtree(work, ignore_errors=True)
    return out
