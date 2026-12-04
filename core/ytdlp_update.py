"""Fresh yt-dlp without reinstalling fClipo.

Twitch, Kick and YouTube change their sites every few weeks and downloads break until yt-dlp is updated. The button
«Обновить загрузчик» takes the newest yt-dlp wheel from PyPI (official package; SHA-256 checked against the one PyPI
publishes), unpacks only the `yt_dlp` package into %APPDATA%\\fClipo\\ytdlp\\<version> and remembers it. On the next
start `activate()` puts a finder in front of the import system, so `import yt_dlp` loads that copy instead of the one
built into fClipo. If the folder is missing or broken, the built-in yt-dlp is used as before."""
import hashlib
import importlib.abc
import importlib.machinery
import json
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

from .util import data_dir, load_settings, log, temp_dir

PYPI = "https://pypi.org/pypi/yt-dlp/json"
_active = None  # folder of the updated copy, when it is in use


def _dir() -> Path:
    return data_dir() / "ytdlp"


def _vtuple(v: str) -> tuple:
    out = []
    for p in str(v).split("."):
        try:
            out.append(int(p))
        except ValueError:
            break
    return tuple(out)


class _Finder(importlib.abc.MetaPathFinder):
    """Resolves `yt_dlp` and its submodules from the updated folder (before PyInstaller's bundled copy)."""

    def __init__(self, base: Path):
        self.base = str(base)

    def find_spec(self, name, path=None, target=None):
        if name == "yt_dlp":
            return importlib.machinery.PathFinder.find_spec(name, [self.base])
        if name.startswith("yt_dlp."):
            parent = sys.modules.get(name.rpartition(".")[0])
            p = list(getattr(parent, "__path__", None) or [])
            if p and str(p[0]).startswith(self.base):
                return importlib.machinery.PathFinder.find_spec(name, p)
        return None


def activate() -> bool:
    """Use the updated yt-dlp if there is one. Must run before the first `import yt_dlp`."""
    global _active
    if _active is not None or "yt_dlp" in sys.modules:
        return _active is not None
    try:
        cur = (_dir() / "current.txt").read_text("utf-8").strip()
        base = _dir() / cur
        if not (base / "yt_dlp" / "__init__.py").exists():
            return False
        sys.meta_path.insert(0, _Finder(base))
        _active = base
        return True
    except OSError:
        return False


def info() -> dict:
    """Version in use and where it comes from (for the Settings page)."""
    activate()
    try:
        from yt_dlp.version import __version__ as v
    except Exception:  # noqa: BLE001
        v = "?"
    return {"version": v, "updated": _active is not None}


def _get(url: str, timeout=60) -> bytes:
    s = load_settings().get("download") or {}
    handlers = [urllib.request.ProxyHandler({"http": s["proxy"], "https": s["proxy"]})] if s.get("proxy") else []
    req = urllib.request.Request(url, headers={"User-Agent": "fClipo"})
    with urllib.request.build_opener(*handlers).open(req, timeout=timeout) as r:
        return r.read()


def update() -> dict:
    """Download the newest yt-dlp if it is newer than the one in use. {ok, version, updated, restart, error}."""
    cur = info()["version"]
    try:
        meta = json.loads(_get(PYPI, 30))
        ver = meta["info"]["version"]
        if _vtuple(ver) <= _vtuple(cur):
            return {"ok": True, "version": cur, "updated": False, "message": f"Уже последняя версия ({cur})"}
        wheel = next(f for f in meta["releases"][ver] if f["packagetype"] == "bdist_wheel" and f["filename"].endswith("py3-none-any.whl"))
        data = _get(wheel["url"], 120)
        if hashlib.sha256(data).hexdigest() != wheel["digests"]["sha256"]:
            return {"ok": False, "error": "Файл повреждён при загрузке (не совпал SHA-256) — попробуйте ещё раз"}
        tmp = temp_dir() / f"ytdlp_{ver}.whl"
        tmp.write_bytes(data)
        dest = _dir() / ver
        shutil.rmtree(dest, ignore_errors=True)
        dest.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(tmp) as z:
            for m in z.namelist():
                if m.startswith("yt_dlp/") and ".." not in m:
                    z.extract(m, dest)
        tmp.unlink(missing_ok=True)
        if not (dest / "yt_dlp" / "__init__.py").exists():
            return {"ok": False, "error": "В пакете не нашлось yt_dlp"}
        (_dir() / "current.txt").write_text(ver, "utf-8")
        for old in _dir().iterdir():  # keep only the new copy
            if old.is_dir() and old.name != ver and old != _active:
                shutil.rmtree(old, ignore_errors=True)
        log.info("yt-dlp обновлён: %s → %s", cur, ver)
        return {"ok": True, "version": ver, "updated": True, "restart": True,
                "message": f"Загрузчик обновлён до {ver}. Перезапустите fClipo, чтобы он заработал."}
    except StopIteration:
        return {"ok": False, "error": "Для новой версии нет подходящего пакета"}
    except Exception as e:  # noqa: BLE001
        log.warning("Обновление yt-dlp не удалось: %s", e)
        return {"ok": False, "error": f"Не удалось обновить: {str(e)[:160]}"}


def reset() -> bool:
    """Back to the yt-dlp built into fClipo (after restart)."""
    try:
        (_dir() / "current.txt").unlink(missing_ok=True)
        return True
    except OSError:
        return False
