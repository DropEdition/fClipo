"""TikTok accounts (branding templates) and the publishing schedule (folders + captions, manual upload)."""
import datetime as dt
import json
import os
import threading
from pathlib import Path

from .util import data_dir, new_id, safe_name

_lock = threading.RLock()

DEFAULT_ACCOUNT = {
    "name": "Аккаунт", "handle": "", "color": "#FFFFFF", "enabled": True,
    "template": "none",            # none | banner_top | banner_bottom | divider | frame
    "banner_file": "", "banner_scale": 1.0, "banner_margin": 0.0,
    "divider": True, "divider_color": "#FFFFFF", "divider_px": 4,
    "caption": "{title}\n\n#стрим #twitch #клипы #fyp",
    "times": ["12:00", "16:00", "20:00"],
}


def _f(name):
    return data_dir() / name


def _read(name, default):
    f = _f(name)
    if f.exists():
        try:
            return json.loads(f.read_text("utf-8"))
        except Exception:
            pass
    return default


def _write(name, obj):
    f = _f(name)
    tmp = f.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1), "utf-8")
    os.replace(tmp, f)


def load_accounts() -> list:
    return [dict(DEFAULT_ACCOUNT, **a) for a in _read("accounts.json", [])]


def save_accounts(accs: list) -> list:
    with _lock:
        for a in accs:
            a.setdefault("id", new_id())
        _write("accounts.json", accs)
    return load_accounts()


def get_account(aid):
    return next((a for a in load_accounts() if a["id"] == aid), None)


# ---------------------------------------------------------------- schedule

def load_queue() -> list:
    return _read("publish.json", [])


def save_queue(q):
    with _lock:
        _write("publish.json", q)


def _parse_hm(s):
    try:
        h, m = str(s).split(":")
        return int(h), int(m)
    except Exception:
        return 12, 0


def next_slot(acc: dict, queue: list) -> str:
    """Next free posting time for the account according to its daily times."""
    times = sorted({_parse_hm(t) for t in (acc.get("times") or ["12:00"])})
    taken = {e["when"] for e in queue if e["account_id"] == acc["id"] and e["status"] != "skipped"}
    now = dt.datetime.now() + dt.timedelta(minutes=10)
    day = now.date()
    for _ in range(400):
        for h, m in times:
            t = dt.datetime.combine(day, dt.time(h, m))
            iso = t.isoformat(timespec="minutes")
            if t > now and iso not in taken:
                return iso
        day += dt.timedelta(days=1)
    return now.isoformat(timespec="minutes")


def caption_for(acc: dict, title: str, n: int = 0) -> str:
    return (acc.get("caption") or "{title}").replace("{title}", title or "").replace("{n}", str(n)).strip()


def account_dir(base: str, acc: dict) -> Path:
    p = Path(base) / "TikTok" / safe_name(acc.get("name") or acc["id"])
    p.mkdir(parents=True, exist_ok=True)
    return p


def enqueue(acc: dict, file: str, title: str, project_id=None) -> dict:
    with _lock:
        q = load_queue()
        n = len([e for e in q if e["account_id"] == acc["id"]]) + 1
        cap = caption_for(acc, title, n)
        e = {"id": new_id(), "account_id": acc["id"], "file": file, "title": title, "caption": cap,
             "when": next_slot(acc, q), "status": "planned", "project_id": project_id}
        try:
            Path(file).with_suffix(".txt").write_text(cap + f"\n\n— опубликовать: {e['when'].replace('T', ' ')}\n", "utf-8")
        except Exception:
            pass
        q.append(e)
        save_queue(q)
        return e


def set_status(eid, status):
    with _lock:
        q = load_queue()
        for e in q:
            if e["id"] == eid:
                e["status"] = status
        save_queue(q)
    return True
