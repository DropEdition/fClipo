"""Paths, settings, secure secrets, logging."""
import base64
import json
import logging
import os
import sys
import threading
import time
import uuid
from collections import deque
from pathlib import Path

from . import APP_NAME

# ---------------------------------------------------------------- paths

def app_root() -> Path:
    """Folder with bundled resources (ui/, bin/, assets/)."""
    if getattr(sys, "frozen", False):
        return Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    return Path(__file__).resolve().parent.parent


def exe_dir() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).parent
    return app_root()


def data_dir() -> Path:
    base = os.environ.get("APPDATA") or str(Path.home() / ".config")
    p = Path(base) / APP_NAME
    p.mkdir(parents=True, exist_ok=True)
    return p


def projects_dir() -> Path:
    p = data_dir() / "projects"
    p.mkdir(parents=True, exist_ok=True)
    return p


def temp_dir() -> Path:
    p = data_dir() / "tmp"
    p.mkdir(parents=True, exist_ok=True)
    return p


def default_output_dir() -> Path:
    p = Path.home() / "Videos" / APP_NAME
    return p


def new_id() -> str:
    return uuid.uuid4().hex[:12]


# ---------------------------------------------------------------- logging

LOG_BUFFER: deque = deque(maxlen=400)


class _BufferHandler(logging.Handler):
    def emit(self, record):
        try:
            LOG_BUFFER.append(self.format(record))
        except Exception:
            pass


def setup_logging() -> logging.Logger:
    log = logging.getLogger("fclipo")
    if log.handlers:
        return log
    log.setLevel(logging.INFO)
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(message)s", "%H:%M:%S")
    fh = logging.FileHandler(data_dir() / "fclipo.log", encoding="utf-8")
    fh.setFormatter(fmt)
    bh = _BufferHandler()
    bh.setFormatter(fmt)
    sh = logging.StreamHandler()
    sh.setFormatter(fmt)
    for h in (fh, bh, sh):
        log.addHandler(h)
    return log


log = setup_logging()


# ---------------------------------------------------------------- secrets (Windows DPAPI)

def _dpapi(data: bytes, protect: bool) -> bytes:
    import ctypes
    from ctypes import wintypes

    class BLOB(ctypes.Structure):
        _fields_ = [("cbData", wintypes.DWORD), ("pbData", ctypes.POINTER(ctypes.c_char))]

    buf = ctypes.create_string_buffer(data, len(data))
    inp = BLOB(len(data), buf)
    out = BLOB()
    crypt32 = ctypes.windll.crypt32
    fn = crypt32.CryptProtectData if protect else crypt32.CryptUnprotectData
    ok = fn(ctypes.byref(inp), None, None, None, None, 0, ctypes.byref(out))
    if not ok:
        raise OSError("DPAPI failed")
    res = ctypes.string_at(out.pbData, out.cbData)
    ctypes.windll.kernel32.LocalFree(out.pbData)
    return res


def protect_secret(s: str) -> str:
    if not s:
        return ""
    raw = s.encode("utf-8")
    if os.name == "nt":
        try:
            return "dp:" + base64.b64encode(_dpapi(raw, True)).decode()
        except Exception:
            pass
    return "b64:" + base64.b64encode(raw).decode()


def reveal_secret(s: str) -> str:
    if not s:
        return ""
    try:
        if s.startswith("dp:"):
            return _dpapi(base64.b64decode(s[3:]), False).decode("utf-8")
        if s.startswith("b64:"):
            return base64.b64decode(s[4:]).decode("utf-8")
    except Exception:
        return ""
    return s


# ---------------------------------------------------------------- settings

DEFAULT_SETTINGS = {
    "output_dir": str(default_output_dir()),
    "ffmpeg_path": "",
    "encoder": "auto",          # auto | nvenc | amf | qsv | cpu
    "quality": "high",          # fast | balanced | high
    "whisper_engine": "local",  # local | api
    "whisper_model": "auto",    # auto: Turbo on an NVIDIA card, Small on the processor
    "whisper_device": "auto",   # auto | cuda | cpu
    "whisper_vocab": "",        # names / nicknames / games — helps Whisper spell them right
    "language": "ru",
    "ai": {
        "provider": "pollinations",  # see core/ai.py PROVIDERS
        "base_url": "",
        "api_key": "",          # stored encrypted
        "model": "openai",
        "vision": False,
        "stt_model": "whisper-1",
    },
    "download": {"threads": 3, "fragments": 8, "proxy": "", "quality": "1080", "chat": True},
    "highlights": {
        "mode": "auto",         # heuristic | ai | auto (ai if key present)
        "count": 10,
        "min_len": 20,
        "max_len": 60,
        "use_audio": True,
        "use_chat": True,
        "use_speech": True,
        "use_scenes": False,
    },
    "subtitles": {
        "enabled": True,
        "font": "Montserrat",
        "size": 74,
        "color": "#FFFFFF",
        "highlight": "#FFD43B",
        "outline": "#000000",
        "outline_w": 5,
        "shadow": 2,
        "words": 3,
        "uppercase": True,
        "position": 0.72,       # 0 = top, 1 = bottom (fraction of height)
        "pop": True,
        "effect": "pop",        # color | pop | box | glow | bounce | reveal
        "box_color": "#FF3B6B", # background of the active word (effect "box") / glow colour
        "italic": False,
    },
    "music": {
        "file": "", "name": "",
        "auto": True,           # sit -18 dB under the (normalized) voice
        "volume_db": 0.0,       # extra gain on top of auto level
        "video_volume": 1.0,    # original clip audio, 0..2
        "duck": True,           # dip the music while someone speaks
        "start": 0.0, "fade_in": 1.0, "fade_out": 1.5,
    },
    "cut": {"enabled": False, "min_pause": 0.7, "threshold": "auto", "threshold_db": -35},
    "fx": {"progress_bar": {"enabled": False, "color": "#FFFFFF", "height": 10, "position": "bottom"}},
    "cover_image": True,        # save a .jpg cover next to every rendered clip
    "title_overlay": {
        "enabled": True,
        "source": "clip",       # video | clip | custom
        "custom": "{video}",
        "position": "bottom",   # bottom | top
        "size": 72,
        "style": "shadow",      # shadow | box | outline
        "color": "#FFFFFF",
        "box_color": "#000000",
        "uppercase": False,
        "ai_titles": True,
    },
    "layout": {
        "mode": "blur",         # blur | crop | split | original
        "game": {"x": 0.0, "y": 0.0, "w": 1.0, "h": 1.0},
        "cam": {"x": 0.0, "y": 0.62, "w": 0.27, "h": 0.38},
        "split_ratio": 0.62,
    },
    "ad_presets": [],
    "assistant_history": 30,
}

_lock = threading.Lock()


def _settings_file() -> Path:
    return data_dir() / "settings.json"


def _merge(base, over):
    if isinstance(base, dict) and isinstance(over, dict):
        out = dict(base)
        for k, v in over.items():
            out[k] = _merge(base.get(k), v) if k in base else v
        return out
    return over if over is not None else base


def load_settings(reveal: bool = True) -> dict:
    with _lock:
        data = {}
        f = _settings_file()
        if f.exists():
            try:
                data = json.loads(f.read_text("utf-8"))
            except Exception:
                log.warning("settings.json повреждён — использую стандартные")
        s = _merge(DEFAULT_SETTINGS, data)
        if reveal:
            s["ai"]["api_key"] = reveal_secret(s["ai"].get("api_key", ""))
        return s


def save_settings(s: dict) -> dict:
    s = _merge(DEFAULT_SETTINGS, s)
    stored = json.loads(json.dumps(s))
    stored["ai"]["api_key"] = protect_secret(s["ai"].get("api_key", ""))
    with _lock:
        tmp = _settings_file().with_suffix(".tmp")
        tmp.write_text(json.dumps(stored, ensure_ascii=False, indent=2), "utf-8")
        os.replace(tmp, _settings_file())
    return s


# ---------------------------------------------------------------- misc

def fmt_time(sec: float) -> str:
    sec = max(0.0, float(sec))
    h = int(sec // 3600)
    m = int(sec % 3600 // 60)
    s = sec % 60
    return f"{h}:{m:02d}:{s:05.2f}" if h else f"{m:02d}:{s:05.2f}"


_RESERVED = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)), *(f"LPT{i}" for i in range(1, 10))}


def safe_name(s: str, limit: int = 60) -> str:
    """Windows-safe file/folder name. Trims AFTER cutting to `limit`: a name cut right after a space or dot
    («…ПУТЬ БОМЖА в ») is silently renamed by Windows on mkdir, and the clip then can't be moved there."""
    bad = '<>:"/\\|?*'
    out = "".join("_" if c in bad else (" " if ord(c) < 32 else c) for c in str(s or ""))
    out = " ".join(out.split())
    out = out[:limit].strip(" .")
    if out.split(".")[0].upper() in _RESERVED:
        out = "_" + out
    return out or "clip"


class Stopwatch:
    def __init__(self):
        self.t = time.time()

    def __call__(self):
        return time.time() - self.t
