"""LLM providers (OpenAI-compatible + Anthropic) without third-party deps."""
import base64
import json
import mimetypes
import re
import ssl
import urllib.error
import urllib.request
import uuid

from .util import load_settings, log

PROVIDERS = {
    # ---- бесплатные (free tier / без ключа / локально)
    "groq": {"name": "Groq", "base": "https://api.groq.com/openai/v1", "proto": "openai", "free": True,
             "key_url": "https://console.groq.com/keys",
             "models": ["llama-3.3-70b-versatile", "openai/gpt-oss-120b", "meta-llama/llama-4-scout-17b-16e-instruct"],
             "stt": "whisper-large-v3-turbo", "note": "Бесплатно с лимитами. Есть быстрое распознавание речи."},
    "gemini": {"name": "Google Gemini", "base": "https://generativelanguage.googleapis.com/v1beta/openai",
               "proto": "openai", "free": True, "key_url": "https://aistudio.google.com/apikey",
               "models": ["gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.8-flash", "gemini-3.5-flash"],
               "stt": "",
               "note": "Бесплатный тариф. Понимает картинки — подходит для «ИИ смотрит кадры»."},
    "openrouter": {"name": "OpenRouter", "base": "https://openrouter.ai/api/v1", "proto": "openai", "free": True,
                   "key_url": "https://openrouter.ai/keys",
                   "models": ["openrouter/free", "openai/gpt-4o-mini", "anthropic/claude-sonnet-4.5",
                              "google/gemini-2.5-flash", "deepseek/deepseek-chat"], "stt": "",
                   "note": "Модель openrouter/free — бесплатная, сама выбирает свободную модель. Ключ бесплатный."},
    "pollinations": {"name": "Pollinations", "base": "https://text.pollinations.ai/openai", "proto": "openai",
                     "free": True, "nokey": True, "key_url": "https://enter.pollinations.ai",
                     "models": ["openai", "mistral", "deepseek"], "stt": "",
                     "note": "Работает без ключа (медленнее, с лимитами). Ключ можно получить на enter.pollinations.ai."},
    "cerebras": {"name": "Cerebras", "base": "https://api.cerebras.ai/v1", "proto": "openai", "free": True,
                 "key_url": "https://cloud.cerebras.ai", "models": ["llama-3.3-70b", "gpt-oss-120b"], "stt": "",
                 "note": "Бесплатный тариф, очень быстро."},
    "mistral": {"name": "Mistral", "base": "https://api.mistral.ai/v1", "proto": "openai", "free": True,
                "key_url": "https://console.mistral.ai/api-keys",
                "models": ["mistral-small-latest", "mistral-large-latest", "pixtral-large-latest"], "stt": "",
                "note": "Бесплатный план Experiment."},
    "ollama": {"name": "Ollama (на ПК)", "base": "http://localhost:11434/v1", "proto": "openai", "free": True,
               "nokey": True, "key_url": "https://ollama.com/download",
               "models": ["llama3.1", "qwen2.5", "gemma3", "llava"], "stt": "",
               "note": "Полностью бесплатно и офлайн, модель работает на вашем компьютере."},
    "lmstudio": {"name": "LM Studio (на ПК)", "base": "http://localhost:1234/v1", "proto": "openai", "free": True,
                 "nokey": True, "key_url": "https://lmstudio.ai", "models": ["local-model"], "stt": "",
                 "note": "Бесплатно и офлайн."},
    # ---- платные
    "openai": {"name": "OpenAI", "base": "https://api.openai.com/v1", "proto": "openai",
               "key_url": "https://platform.openai.com/api-keys",
               "models": ["gpt-4.1-mini", "gpt-4.1", "gpt-4o", "gpt-4o-mini", "o4-mini"], "stt": "whisper-1"},
    "anthropic": {"name": "Anthropic (Claude)", "base": "https://api.anthropic.com/v1", "proto": "anthropic",
                  "key_url": "https://console.anthropic.com/settings/keys",
                  "models": ["claude-sonnet-5-5", "claude-haiku-5-5", "claude-opus-5-5"], "stt": ""},
    "deepseek": {"name": "DeepSeek", "base": "https://api.deepseek.com/v1", "proto": "openai",
                 "key_url": "https://platform.deepseek.com/api_keys", "models": ["deepseek-chat", "deepseek-reasoner"],
                 "stt": ""},
    "xai": {"name": "xAI (Grok)", "base": "https://api.x.ai/v1", "proto": "openai", "key_url": "https://console.x.ai",
            "models": ["grok-4", "grok-3-mini"], "stt": ""},
    "custom": {"name": "Свой (OpenAI-совместимый)", "base": "", "proto": "openai", "models": [], "stt": ""},
}


class AIError(RuntimeError):
    def __init__(self, msg, code=0, retry_after=0):
        super().__init__(msg)
        self.code = code
        self.retry_after = retry_after


# Spare models tried (same provider, same key) when the chosen one is overloaded or retired.
FALLBACKS = {
    "gemini": ["gemini-flash-latest", "gemini-flash-lite-latest", "gemini-3.8-flash", "gemini-3.5-flash",
               "gemini-3.1-flash-lite", "gemini-2.5-flash-lite"],
    "groq": ["llama-3.3-70b-versatile", "openai/gpt-oss-120b", "openai/gpt-oss-20b", "llama-3.1-8b-instant"],
    "openrouter": ["openrouter/free"],
    "pollinations": ["openai", "openai-fast"],
    "cerebras": ["gpt-oss-120b", "llama-3.3-70b", "qwen-3-32b"],
    "mistral": ["mistral-small-latest", "mistral-medium-latest", "mistral-large-latest"],
}
TRANSIENT = (408, 409, 425, 429, 500, 502, 503, 504, 529)
_working = {}  # provider → model that answered last (used first next time)


def cfg(override: dict = None) -> dict:
    a = dict(load_settings()["ai"])
    if override:
        a.update({k: v for k, v in override.items() if v is not None})
    p = PROVIDERS.get(a.get("provider"), PROVIDERS["custom"])
    a["base"] = (a.get("base_url") or p["base"]).rstrip("/")
    a["proto"] = p["proto"]
    a["nokey"] = p.get("nokey", False)
    return a


def is_configured(c: dict = None) -> bool:
    c = c or cfg()
    return bool(c["base"] and c.get("model") and (c.get("api_key") or c["nokey"]))


def _request(url, body=None, headers=None, timeout=180, raw=None, method=None):
    data = raw if raw is not None else (json.dumps(body).encode("utf-8") if body is not None else None)
    req = urllib.request.Request(url, data=data, method=method or ("POST" if data else "GET"))
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    if raw is None and body is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=ssl.create_default_context()) as r:
            return json.loads(r.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        txt = e.read().decode("utf-8", "replace")[:800]
        try:
            j = json.loads(txt)
            txt = (j.get("error") or {}).get("message") if isinstance(j.get("error"), dict) else j.get("error") or txt
        except Exception:
            pass
        hint = {401: "Неверный API-ключ", 403: "Доступ запрещён (ключ/регион)", 404: "Модель или адрес не найдены",
                429: "Превышен лимит запросов", 503: "Нейросеть перегружена"}.get(e.code, f"HTTP {e.code}")
        m = re.search(r"[Rr]etry after (\d+)", str(txt))
        code = e.code
        if code == 402 and m:  # Pollinations: "1 reply every 45 seconds per IP"
            code = 429
        if code == 400 and re.search(r"no longer available|not found|does not exist|deprecated", str(txt), re.I):
            code = 404
        raise AIError(f"{hint}: {txt}", code, int(m.group(1)) if m else 0)
    except urllib.error.URLError as e:
        raise AIError(f"Нет соединения с {url.split('/')[2]}: {e.reason}", 599)
    except (TimeoutError, OSError) as e:
        # read timeout / dropped connection: report as an AI error so callers fall back instead of failing the job
        raise AIError(f"Нейросеть не ответила вовремя ({url.split('/')[2]}): {e}", 504)
    except ValueError as e:
        raise AIError(f"Нейросеть вернула не JSON: {e}")


def _headers(c):
    if c["proto"] == "anthropic":
        return {"x-api-key": c.get("api_key", ""), "anthropic-version": "2023-06-01"}
    h = {}
    if c.get("api_key"):
        h["Authorization"] = f"Bearer {c['api_key']}"
    if c.get("provider") == "openrouter":
        h["HTTP-Referer"] = "https://fclipo.app"
        h["X-Title"] = "fClipo"
    return h


_BAD_MODEL = re.compile(r"(tts|image|audio|embed|whisper|guard|moderation|vision-preview|live|native|aqa|imagen|veo|"
                        r"learnlm|robotics|computer-use|search|transcribe|realtime|omni)", re.I)
_PREFER = {"gemini": ["flash-lite-latest", "flash-latest", "flash"], "groq": ["70b", "gpt-oss-120b", "llama"],
           "mistral": ["small-latest", "medium-latest"], "cerebras": ["gpt-oss", "llama"]}


def _auto_model(c: dict) -> list:
    """Live model list of the provider → chat-capable candidates, best first (for retired model names)."""
    try:
        ids = [m.split("/", 1)[1] if m.startswith("models/") else m for m in list_models(c)]
    except Exception as e:
        log.warning("Список моделей не получен: %s", e)
        return []
    ids = [m for m in ids if not _BAD_MODEL.search(m)]
    pref = _PREFER.get(c.get("provider"), [])
    return sorted(ids, key=lambda m: next((i for i, p in enumerate(pref) if p in m), len(pref)))[:6]


def _persist_model(model: str):
    from .util import save_settings
    try:
        s = load_settings()
        if s["ai"].get("model") != model:
            s["ai"]["model"] = model
            save_settings(s)
            log.info("Модель нейросети заменена на рабочую: %s", model)
    except Exception as e:
        log.warning("Не удалось сохранить модель: %s", e)


def chat(messages: list, system: str = "", max_tokens: int = 2000, temperature: float = 0.4,
         override: dict = None, timeout: int = 180) -> str:
    """messages: [{role, content, images:[jpeg_b64,...]}].
    Free tiers are often overloaded or retire model names, so: retry on 429/503/timeouts with a short pause,
    then try the provider's spare models; a model the provider no longer has is replaced in Settings."""
    import time
    c = cfg(override)
    if not is_configured(c):
        raise AIError("ИИ не настроен: выберите провайдера, модель и вставьте API-ключ в Настройках.")
    prov = c.get("provider")
    pinned = bool(override and override.get("model"))  # «Проверить подключение» with an explicit model
    order = [c["model"]] if pinned else []
    if not pinned:
        order = [_working.get(prov), c["model"]] + FALLBACKS.get(prov, [])
    order = list(dict.fromkeys(m for m in order if m))
    tried, last, gone = set(), None, False
    i = 0
    while i < len(order):
        model = order[i]
        i += 1
        if model in tried:
            continue
        tried.add(model)
        for attempt in range(2):
            try:
                txt = _chat_once(dict(c, model=model), messages, system, max_tokens, temperature, timeout)
                if model != c["model"] and not pinned:
                    _working[prov] = model
                    if gone:
                        _persist_model(model)
                    log.info("Ответила запасная модель %s (вместо %s)", model, c["model"])
                return txt
            except AIError as e:
                last = e
                if e.code == 404:
                    gone = gone or model == c["model"]
                    if not pinned and len(tried) == 1:
                        order += _auto_model(c)
                    break
                if e.code not in TRANSIENT or attempt or i < len(order):
                    break  # overloaded → try the next spare model right away; wait only on the last one
                wait = min(e.retry_after or (3 + 5 * attempt), 50)
                if attempt == 0:
                    log.warning("%s: %s — повтор через %d с", model, str(e)[:120], wait)
                    time.sleep(wait)
        if last is not None and last.code in (401, 403):
            break  # bad key — other models won't help
    raise last or AIError("Нейросеть не ответила")


def _chat_once(c, messages, system, max_tokens, temperature, timeout) -> str:
    if c["proto"] == "anthropic":
        msgs = []
        for m in messages:
            parts = [{"type": "image", "source": {"type": "base64", "media_type": "image/jpeg", "data": b}}
                     for b in m.get("images") or []]
            parts.append({"type": "text", "text": m["content"]})
            msgs.append({"role": m["role"], "content": parts})
        body = {"model": c["model"], "max_tokens": max_tokens, "messages": msgs, "temperature": temperature}
        if system:
            body["system"] = system
        r = _request(c["base"] + "/messages", body, _headers(c), timeout)
        return "".join(p.get("text", "") for p in r.get("content", []) if p.get("type") == "text")
    msgs = [{"role": "system", "content": system}] if system else []
    for m in messages:
        if m.get("images"):
            parts = [{"type": "text", "text": m["content"]}] + [
                {"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{b}"}} for b in m["images"]]
            msgs.append({"role": m["role"], "content": parts})
        else:
            msgs.append({"role": m["role"], "content": m["content"]})
    body = {"model": c["model"], "messages": msgs, "max_tokens": max_tokens}
    if not str(c["model"]).startswith(("o1", "o3", "o4", "gpt-5")):
        body["temperature"] = temperature
    else:
        body.pop("max_tokens")
        body["max_completion_tokens"] = max_tokens
    r = _request(c["base"] + "/chat/completions", body, _headers(c), timeout)
    try:
        return r["choices"][0]["message"]["content"] or ""
    except Exception:
        raise AIError(f"Неожиданный ответ API: {str(r)[:300]}")


def list_models(override: dict = None) -> list:
    c = cfg(override)
    r = _request(c["base"] + "/models", None, _headers(c), 30)
    data = r.get("data") or r.get("models") or []
    ids = [m.get("id") or m.get("name") for m in data if isinstance(m, dict)]
    return sorted(i for i in ids if i)


def test_connection(override: dict = None) -> dict:
    c = cfg(override)
    _working.pop(c.get("provider"), None)
    txt = chat([{"role": "user", "content": "Ответь одним словом: работает"}], max_tokens=20,
               override=override, timeout=40)
    used = _working.get(c.get("provider")) or c["model"]
    return {"ok": True, "reply": txt.strip()[:100], "model": used, "switched": used != c["model"]}


def extract_json(text: str):
    t = re.sub(r"```(?:json)?", "", text or "").strip()
    for open_c, close_c in (("[", "]"), ("{", "}")):
        i = t.find(open_c)
        j = t.rfind(close_c)
        if i != -1 and j > i:
            try:
                return json.loads(t[i:j + 1])
            except Exception:
                continue
    raise AIError("Модель вернула не-JSON ответ")


def transcribe_api(audio_path: str, language: str = "ru", override: dict = None) -> dict:
    """OpenAI-compatible /audio/transcriptions with word timestamps."""
    c = cfg(override)
    p = PROVIDERS.get(c.get("provider"), {})
    model = c.get("stt_model") or p.get("stt") or "whisper-1"
    if c["proto"] != "openai":
        raise AIError("Распознавание через API доступно для OpenAI, Groq и совместимых провайдеров.")
    boundary = uuid.uuid4().hex
    fields = [("model", model), ("response_format", "verbose_json"), ("language", language),
              ("timestamp_granularities[]", "word"), ("timestamp_granularities[]", "segment")]
    body = b""
    for k, v in fields:
        body += f"--{boundary}\r\nContent-Disposition: form-data; name=\"{k}\"\r\n\r\n{v}\r\n".encode()
    mt = mimetypes.guess_type(audio_path)[0] or "audio/mpeg"
    with open(audio_path, "rb") as f:
        body += (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"audio.mp3\"\r\n"
                 f"Content-Type: {mt}\r\n\r\n").encode() + f.read() + b"\r\n"
    body += f"--{boundary}--\r\n".encode()
    h = _headers(c)
    h["Content-Type"] = f"multipart/form-data; boundary={boundary}"
    r = _request(c["base"] + "/audio/transcriptions", None, h, 600, raw=body)
    return r


def img_b64(path: str) -> str:
    with open(path, "rb") as f:
        return base64.b64encode(f.read()).decode()


log.debug("ai module loaded")
