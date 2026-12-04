"""«Автоклипы»: channel link → the AI picks the most interesting / funny clips of a period → each one is downloaded,
cut to length if needed, titled, subtitled, branded with banners and rendered.

Sources
  • Twitch / Kick channel clips (sorted by views, period day/week/month/6 months/year/all);
  • YouTube channel videos (newest first, filtered by date) — the interesting part of each video comes from the
    "most replayed" heatmap, or (no heatmap on small channels) from the regular highlight search;
  • a single video link (YouTube or any site) → N best moments of that video.
Repeats are skipped twice: clips of the same moment (Twitch/Kick viewers clip the same thing within a minute)
and everything already made earlier (history file)."""
import difflib
import json
import re
import time
from urllib.parse import urlparse

from . import ai
from .util import data_dir, load_settings, log
from . import ytdlp_update

ytdlp_update.activate()  # a yt-dlp updated from Settings wins over the built-in one

PERIODS = {"day": 1, "week": 7, "month": 30, "6m": 182, "year": 365, "all": None}
_HIST = "autoclip_history.json"


# ------------------------------------------------------------------ links
def classify(url: str) -> dict:
    """{'kind': 'clips'|'channel_videos'|'video', 'site': 'twitch'|'kick'|'youtube'|'other', 'channel': ...}"""
    u = url.strip()
    p = urlparse(u if "://" in u else "https://" + u)
    host = (p.netloc or "").lower().removeprefix("www.").removeprefix("m.")
    parts = [x for x in p.path.split("/") if x]
    if host.endswith("twitch.tv") and parts:
        ch = parts[0].lower()
        if "clip" in parts[1:2] or host.startswith("clips."):
            return {"kind": "video", "site": "twitch", "channel": ch, "url": u}
        if ch == "videos" or (len(parts) > 1 and parts[1] == "videos" and len(parts) > 2):
            return {"kind": "video", "site": "twitch", "channel": ch, "url": u}
        return {"kind": "clips", "site": "twitch", "channel": ch, "url": u}
    if host.endswith("kick.com") and parts:
        ch = parts[0].lower()
        if len(parts) > 2 and parts[1] in ("clips", "videos") or "clip=" in (p.query or ""):
            return {"kind": "video", "site": "kick", "channel": ch, "url": u}
        return {"kind": "clips", "site": "kick", "channel": ch, "url": u}
    if host.endswith("youtube.com") or host == "youtu.be":
        if host == "youtu.be" or parts[:1] in (["watch"], ["shorts"], ["live"]):
            return {"kind": "video", "site": "youtube", "channel": "", "url": u}
        if parts and (parts[0].startswith("@") or parts[0] in ("channel", "c", "user")):
            base = "/".join(parts[:1] if parts[0].startswith("@") else parts[:2])
            return {"kind": "channel_videos", "site": "youtube", "channel": base.lstrip("@"),
                    "url": f"https://www.youtube.com/{base}/videos"}
    return {"kind": "video", "site": "other", "channel": "", "url": u}


def _listing_url(src: dict, period: str) -> str:
    if src["site"] == "twitch":
        rng = {"day": "24hr", "week": "7d", "month": "30d"}.get(period, "all")
        return f"https://www.twitch.tv/{src['channel']}/clips?filter=clips&range={rng}"
    if src["site"] == "kick":
        rng = {"day": "day", "week": "week", "month": "month"}.get(period, "all")
        return f"https://kick.com/{src['channel']}/clips?sort=view&range={rng}"
    return src["url"]


# ------------------------------------------------------------------ history (no repeats between runs)
def _hist_load() -> dict:
    try:
        return json.loads((data_dir() / _HIST).read_text("utf-8"))
    except Exception:  # noqa: BLE001
        return {}


def history_add(key: str):
    h = _hist_load()
    h[key] = time.time()
    if len(h) > 20000:  # keep the newest
        h = dict(sorted(h.items(), key=lambda kv: kv[1])[-15000:])
    (data_dir() / _HIST).write_text(json.dumps(h), "utf-8")


def history_clear():
    (data_dir() / _HIST).unlink(missing_ok=True)


# ------------------------------------------------------------------ scan
def _norm_title(t: str) -> str:
    return re.sub(r"[\W_]+", " ", (t or "").lower()).strip()


def _dedupe(items: list) -> list:
    """Items are sorted by views (best first). Drop clips of the same moment: created within 2 minutes of a
    better clip of the channel, or with (almost) the same title and length."""
    out = []
    for it in items:
        dup = None
        for k in out:
            ts_a, ts_b = it.get("timestamp"), k.get("timestamp")
            if it["site"] in ("twitch", "kick") and ts_a and ts_b and abs(ts_a - ts_b) < 120:
                dup = k
                break
            na, nb = _norm_title(it["title"]), _norm_title(k["title"])
            if len(na) > 3 and difflib.SequenceMatcher(None, na, nb).ratio() > 0.88 \
                    and abs((it.get("duration") or 0) - (k.get("duration") or 0)) < 8:
                dup = k
                break
        if dup:
            dup["dups"] = dup.get("dups", 0) + 1
        else:
            out.append(it)
    return out


def scan(url: str, period: str = "month", count: int = 10, min_len: float = 8, prog=None, cancel=None) -> dict:
    """List candidates of a channel / video and let the AI pick `count` of them (most interesting & funny,
    no repeats). Returns {source, candidates, picked:[ids], engine, note}."""
    import yt_dlp
    pr = prog or (lambda f, m=None: None)
    src = classify(url)
    if src["kind"] == "video":
        return {"source": src, "candidates": [], "picked": [], "engine": "video",
                "note": "Одно видео: программа найдёт в нём лучшие моменты"}
    # too few new clips for the period → widen it step by step (a quiet week rarely has 10 good clips)
    order = list(PERIODS)
    asked, widened = period, None
    while True:
        items, found = _collect(src, period, count, min_len, pr, cancel)
        fresh = [x for x in items if not x["done"]]
        if len(fresh) >= count or period == "all" or period not in order or (cancel is not None and cancel.is_set()):
            break
        period = order[order.index(period) + 1]
        widened = period
        pr(0.3, "Мало клипов — смотрю за период побольше")
    names = {"day": "день", "week": "неделю", "month": "месяц", "6m": "6 месяцев", "year": "год", "all": "всё время"}
    note = f"Найдено {found}, без повторов {len(items)}" + (f", новых {len(fresh)}" if len(fresh) != len(items) else "")
    if widened:
        note += f" · за {names.get(asked, asked)} было мало — добавлены клипы за {names.get(widened, widened)}"
    pr(0.5, "ИИ выбирает лучшие")
    picked, engine = _ai_pick(fresh, count, src)
    return {"source": src, "candidates": items, "picked": picked, "engine": engine, "note": note, "period": period}


def _collect(src: dict, period: str, count: int, min_len: float, pr, cancel):
    """Clips / videos of the channel for one period: (deduplicated items, how many were found before dedup)."""
    import yt_dlp
    days = PERIODS.get(period, 30)
    since = time.time() - days * 86400 if days else 0
    scan_n = int(min(300, max(60, count * 6)))
    s = load_settings()["download"]
    opts = {"quiet": True, "no_warnings": True, "extract_flat": "in_playlist", "playlistend": scan_n,
            "socket_timeout": 30, "extractor_args": {"youtubetab": {"approximate_date": [""]}}}
    if s.get("proxy"):
        opts["proxy"] = s["proxy"]
    pr(0.05, "Читаю список клипов" if src["kind"] == "clips" else "Читаю список видео")
    # Twitch/Kick have no "6 months / year" filter: the all-time top is read deeper and the last month's top
    # is added, then everything is filtered by date
    urls = [_listing_url(src, period)]
    if src["kind"] == "clips" and period in ("6m", "year"):
        urls.append(_listing_url(src, "month"))
        opts["playlistend"] = 300
    entries, seen = [], set()
    with yt_dlp.YoutubeDL(opts) as y:
        for lu in urls:
            d = y.extract_info(lu, download=False)
            for e in d.get("entries") or []:
                if cancel is not None and cancel.is_set():
                    break
                if e and e.get("id") not in seen:
                    seen.add(e.get("id"))
                    entries.append(e)
    hist = _hist_load()
    items = []
    for e in entries:
        if not e or not e.get("url"):
            continue
        ts = e.get("timestamp")
        if since and ts and ts < since:
            continue
        dur = float(e.get("duration") or 0)
        if src["kind"] == "clips" and dur and dur < min_len:
            continue
        key = f"{src['site']}:{e.get('id')}"
        thumb = e.get("thumbnail") or ((e.get("thumbnails") or [{}])[-1].get("url"))
        if not thumb and src["site"] == "youtube" and e.get("id"):
            thumb = f"https://i.ytimg.com/vi/{e['id']}/mqdefault.jpg"
        items.append({"id": key, "url": e["url"], "title": e.get("title") or "", "duration": dur,
                      "views": int(e.get("view_count") or 0), "timestamp": ts, "thumbnail": thumb,
                      "site": src["site"], "done": key in hist})
    if src["kind"] == "clips":
        items.sort(key=lambda x: -x["views"])
    found = len(items)
    return _dedupe(items), found


def _ai_pick(items: list, count: int, src: dict):
    if not items:
        return [], "none"
    if len(items) <= count:
        return [x["id"] for x in items], "all"
    top_views = [x["id"] for x in sorted(items, key=lambda x: -x["views"])[:count]]
    if not ai.is_configured():
        return top_views, "views"
    pool = items[:120]
    now = time.time()
    lines = []
    for i, x in enumerate(pool):
        age = f"{int((now - x['timestamp']) / 86400)} дн." if x.get("timestamp") else "?"
        lines.append(f"{i + 1}. «{x['title'][:90]}» · {x['views']} просм. · {int(x['duration'])} с · {age}"
                     + (f" · ещё {x['dups']} похожих" if x.get("dups") else ""))
    what = "клипов стримера" if src["kind"] == "clips" else "видео канала"
    prompt = (f"Список {what} ({src['site']}, канал {src['channel']}). Выбери {count} самых интересных и смешных "
              f"для TikTok/Shorts: учитывай просмотры, смысл названия (шутки, эмоции, неожиданные моменты, "
              f"кринж, эпик) и разнообразие — не бери клипы об одном и том же. "
              f"Ответ — только JSON-массив номеров, например [3, 1, 7].\n\n" + "\n".join(lines))
    try:
        arr = ai.extract_json(ai.chat([{"role": "user", "content": prompt}],
                                      "Ты продюсер коротких вертикальных видео. Отвечай только JSON.", 400, 0.3))
        ids = []
        for n in arr if isinstance(arr, list) else []:
            try:
                k = int(n) - 1
            except (TypeError, ValueError):
                continue
            if 0 <= k < len(pool) and pool[k]["id"] not in ids:
                ids.append(pool[k]["id"])
        for x in top_views:  # the model returned fewer — fill up by views
            if len(ids) >= count:
                break
            if x not in ids:
                ids.append(x)
        return ids[:count], "ai"
    except ai.AIError as e:
        log.warning("Автоклипы: ИИ недоступен (%s) — беру самые просматриваемые", e)
        return top_views, "views"


# ------------------------------------------------------------------ interesting part of a long video
def heatmap_windows(heatmap: list, duration: float, n: int, min_len: float, max_len: float) -> list:
    """Best non-overlapping windows from YouTube "most replayed" data (skips the intro peak)."""
    if not heatmap or not duration:
        return []
    import numpy as np
    sec = np.zeros(int(duration) + 1)
    for h in heatmap:
        a, b = int(h["start_time"]), max(int(h["start_time"]) + 1, int(h["end_time"]))
        sec[a:b] = h["value"]
    sec[:min(int(duration * 0.04) + 15, len(sec) // 3)] = 0  # everyone watches the first seconds
    L = int(max(min_len, min(max_len, (min_len + max_len) / 2)))
    if len(sec) <= L:
        return [(0.0, float(duration))]
    win = np.convolve(sec, np.ones(L), "valid")
    out = []
    for i in np.argsort(-win):
        if len(out) >= n or win[i] <= 0:
            break
        if any(abs(i - a) < L for a, _ in out):
            continue
        out.append((int(i), int(i) + L))
    return [(float(a), float(min(b, duration))) for a, b in sorted(out)]
