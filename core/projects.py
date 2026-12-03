"""Projects and the ad library stored as JSON in %APPDATA%/fClipo."""
import json
import os
import shutil
import threading
import time
from pathlib import Path

from . import ffmpeg as ff
from .util import data_dir, log, new_id, projects_dir

_lock = threading.RLock()


def _pfile(pid: str) -> Path:
    return projects_dir() / pid / "project.json"


def _write(path: Path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1), "utf-8")
    os.replace(tmp, path)


def list_projects() -> list:
    out = []
    for d in projects_dir().iterdir():
        f = d / "project.json"
        if f.exists():
            try:
                p = json.loads(f.read_text("utf-8"))
                p.pop("curve", None)
                p["n_moments"] = len(p.get("moments", []))
                p["n_clips"] = len([c for c in p.get("clips", []) if c.get("output")])
                p.pop("moments", None)
                p.pop("clips", None)
                out.append(p)
            except Exception:
                log.warning("Проект %s повреждён", d.name)
    return sorted(out, key=lambda p: -p.get("updated", 0))


def get(pid: str) -> dict:
    with _lock:
        return json.loads(_pfile(pid).read_text("utf-8"))


def save(p: dict) -> dict:
    with _lock:
        p["updated"] = time.time()
        _write(_pfile(p["id"]), p)
        return p


def update(pid: str, **fields) -> dict:
    with _lock:
        p = get(pid)
        p.update(fields)
        return save(p)


def create(source: str, name: str = None, chat: str = None) -> dict:
    info = ff.probe(source)
    pid = new_id()
    pdir = projects_dir() / pid
    pdir.mkdir(parents=True, exist_ok=True)
    thumb = pdir / "thumb.jpg"
    try:
        ff.extract_frame(source, min(info["duration"] * 0.1, 30), str(thumb), 480)
    except Exception as e:
        log.warning("Не удалось сделать превью: %s", e)
    p = {"id": pid, "name": name or Path(source).stem, "source": str(source), "chat": chat,
         "info": info, "thumb": str(thumb) if thumb.exists() else None, "created": time.time(),
         "moments": [], "clips": [], "curve": [], "status": "new", "transcript": None}
    return save(p)


def delete(pid: str):
    shutil.rmtree(projects_dir() / pid, ignore_errors=True)


def transcript_path(pid: str) -> Path:
    return projects_dir() / pid / "transcript.json"


def load_transcript(pid: str):
    f = transcript_path(pid)
    return json.loads(f.read_text("utf-8")) if f.exists() else None


def save_transcript(pid: str, tr: dict):
    _write(transcript_path(pid), tr)


# ---------------------------------------------------------------- ads library

def _ads_file() -> Path:
    return data_dir() / "ads.json"


def load_ads() -> list:
    f = _ads_file()
    if f.exists():
        try:
            ads = json.loads(f.read_text("utf-8"))
        except Exception:
            return []
        # v1.4: banners made before «Когда показывать» were «в ротации» from second 15 — short clips got none and
        # two banners took turns. Move them once to «с начала, в каждом клипе»; the user can switch back.
        if any("when" not in a for a in ads if a.get("mode", "overlay") == "overlay"):
            for a in ads:
                if a.get("mode", "overlay") == "overlay" and "when" not in a:
                    a["when"] = "start"
                    a["rotate"] = False
                    a["repeat"] = False
            _write(f, ads)
        return ads
    return []


def save_ads(ads: list) -> list:
    for a in ads:
        a.setdefault("id", new_id())
    _write(_ads_file(), ads)
    return ads
