"""Multi-threaded VOD / clip downloader on top of yt-dlp (Twitch, YouTube, Kick, ...)."""
import threading
from pathlib import Path

from . import ffmpeg as ff
from .util import load_settings, log
from . import ytdlp_update

ytdlp_update.activate()  # a yt-dlp updated from Settings wins over the built-in one


def ytdlp_available() -> bool:
    try:
        import yt_dlp  # noqa: F401
        return True
    except Exception:
        return False


def _parse_time(v):
    if v in (None, ""):
        return None
    if isinstance(v, (int, float)):
        return float(v)
    parts = [float(p) for p in str(v).replace(",", ".").split(":")]
    sec = 0.0
    for p in parts:
        sec = sec * 60 + p
    return sec


def info(url: str) -> dict:
    import yt_dlp
    s = load_settings()["download"]
    opts = {"quiet": True, "no_warnings": True, "skip_download": True, "noplaylist": True, "socket_timeout": 30}
    if s.get("proxy"):
        opts["proxy"] = s["proxy"]
    with yt_dlp.YoutubeDL(opts) as y:
        d = y.extract_info(url, download=False)
    # bitrate per height → the UI estimates size/time of the chosen piece
    rates = {}
    for f in d.get("formats") or []:
        h, br = f.get("height"), f.get("tbr")
        if h and br and f.get("vcodec") != "none":
            rates[int(h)] = max(rates.get(int(h), 0), float(br))
    return {"title": d.get("title"), "duration": d.get("duration"), "uploader": d.get("uploader"),
            "thumbnail": d.get("thumbnail"), "extractor": d.get("extractor_key"), "is_live": d.get("is_live"),
            "rates": rates}


def full_info(url: str) -> dict:
    """Raw yt-dlp metadata (duration, heatmap, chapters…) without downloading."""
    import yt_dlp
    s = load_settings()["download"]
    opts = {"quiet": True, "no_warnings": True, "skip_download": True, "noplaylist": True, "socket_timeout": 30}
    if s.get("proxy"):
        opts["proxy"] = s["proxy"]
    with yt_dlp.YoutubeDL(opts) as y:
        return y.extract_info(url, download=False)


def resolve_range(o: dict, duration):
    """Download range from the UI options: whole / first N hours / last N hours / custom from–to."""
    mode = o.get("range") or ("custom" if o.get("from") or o.get("to") else "all")
    dur = float(duration or 0) or None
    if mode == "start" or mode == "end":
        span = max(60.0, float(o.get("hours") or 5) * 3600)
        if dur and span >= dur:
            return None, None
        if mode == "start":
            return 0.0, span
        if not dur:
            raise RuntimeError("Длина видео неизвестна — выберите «Свой отрезок»")
        return dur - span, dur
    if mode == "custom":
        a, b = _parse_time(o.get("from")), _parse_time(o.get("to"))
        if dur and b is not None:
            b = min(b, dur)
        if a is not None and b is not None and b <= a:
            raise RuntimeError("Конец отрезка должен быть позже начала")
        return a, b
    return None, None


def _hms(t: float) -> str:
    t = int(t)
    return f"{t // 3600}ч{t % 3600 // 60:02d}м"


def _hls_range(fmt: dict, d: dict, a, b, out: Path, proxy, threads, on_progress, cancel) -> dict:
    """Fast piece of a long HLS VOD (Twitch, Kick): picks only the playlist segments inside [a, b], fetches them
    in parallel and streams them in order into ffmpeg (-c copy). yt-dlp's own range mode reads through ffmpeg
    in one connection (~0.4 MB/s on Twitch vs 5–8 MB/s here) and reports no progress at all."""
    import re
    import subprocess
    import time
    import urllib.request
    from collections import deque
    from concurrent.futures import ThreadPoolExecutor
    from urllib.parse import urljoin
    from .util import safe_name

    headers = dict(fmt.get("http_headers") or {})
    handlers = [urllib.request.ProxyHandler({"http": proxy, "https": proxy})] if proxy else []
    opener = urllib.request.build_opener(*handlers)

    stop = threading.Event()

    def fetch(u, tries=6):
        last = None
        for k in range(tries):
            if stop.is_set() or (cancel is not None and cancel.is_set()):
                raise ff.Cancelled()
            try:
                with opener.open(urllib.request.Request(u, headers=headers), timeout=40) as r:
                    return r.read()
            except Exception as e:  # noqa: BLE001
                last = e
                # Twitch renames muted parts: 123.ts <-> 123-muted.ts
                if getattr(e, "code", None) in (403, 404):
                    alt = u.replace("-muted.ts", ".ts") if "-muted.ts" in u else u.replace(".ts", "-muted.ts")
                    try:
                        with opener.open(urllib.request.Request(alt, headers=headers), timeout=40) as r:
                            return r.read()
                    except Exception:  # noqa: BLE001
                        pass
                time.sleep(min(10, 1.5 * (k + 1)))
        raise RuntimeError(f"Не скачался фрагмент видео: {last}")

    pl_url = fmt["url"]
    text = fetch(pl_url).decode("utf-8", "replace")
    if "#EXT-X-KEY" in text and "METHOD=NONE" not in text:
        raise NotImplementedError("encrypted")
    init, segs, t, dur_next = None, [], 0.0, None
    for line in text.splitlines():
        line = line.strip()
        if line.startswith("#EXTINF:"):
            dur_next = float(re.match(r"#EXTINF:([\d.]+)", line).group(1))
        elif line.startswith("#EXT-X-MAP:"):
            m = re.search(r'URI="([^"]+)"', line)
            init = urljoin(pl_url, m.group(1)) if m else None
        elif line and not line.startswith("#") and dur_next is not None:
            segs.append((t, t + dur_next, urljoin(pl_url, line)))
            t += dur_next
            dur_next = None
    if not segs:
        raise NotImplementedError("empty playlist")
    a = max(0.0, a or 0.0)
    b = t if b is None else min(b, t)
    pick = [s for s in segs if s[1] > a and s[0] < b]
    if not pick:
        raise RuntimeError("Выбранный отрезок за пределами видео")
    real_a, real_b = pick[0][0], pick[-1][1]

    name = safe_name(f"{d.get('uploader') or d.get('channel') or 'stream'} - {d.get('title') or d.get('id')}", 90)
    dest = out / f"{name} [{_hms(real_a)}-{_hms(real_b)}].mp4"
    tmp = dest.with_suffix(".part.mp4")
    proc = subprocess.Popen([ff.find_tool(), "-hide_banner", "-loglevel", "error", "-y", "-i", "pipe:0",
                             "-map", "0:v:0?", "-map", "0:a:0?", "-c", "copy", str(tmp)],
                            stdin=subprocess.PIPE, stderr=subprocess.PIPE, creationflags=ff.NO_WINDOW)
    err = []
    threading.Thread(target=lambda: err.append(proc.stderr.read()), daemon=True).start()
    log.info("HLS-отрезок %s–%s: %d фрагментов, %d потоков", _hms(real_a), _hms(real_b), len(pick), threads)
    t0, done_b, n = time.time(), 0, len(pick)
    try:
        if init:
            proc.stdin.write(fetch(init))
        with ThreadPoolExecutor(threads) as ex:
            q = deque()
            nxt = 0
            for i in range(n):
                while nxt < n and len(q) < threads * 2:
                    q.append(ex.submit(fetch, pick[nxt][2]))
                    nxt += 1
                data = q.popleft().result()
                proc.stdin.write(data)
                done_b += len(data)
                if on_progress:
                    el = max(0.1, time.time() - t0)
                    left = el / (i + 1) * (n - i - 1)
                    on_progress(min(0.99, (i + 1) / n),
                                f"{done_b / el / 1048576:.1f} МБ/с · осталось {int(left // 60)} мин")
        proc.stdin.close()
        proc.wait()
    except BaseException:
        stop.set()  # queued fetches bail out
        proc.kill()
        proc.wait()
        tmp.unlink(missing_ok=True)
        raise
    if proc.returncode != 0 or not tmp.exists():
        tmp.unlink(missing_ok=True)
        raise RuntimeError("FFmpeg не смог собрать видео: " + (b"".join(err).decode("utf-8", "replace")[-300:]))
    tmp.replace(dest)
    return {"file": str(dest), "title": f"{d.get('title') or 'Стрим'} ({_hms(real_a)}–{_hms(real_b)})",
            "chat": None, "duration": real_b - real_a, "offset": real_a}


def download(url: str, out_dir: str, opts: dict = None, on_progress=None, cancel: threading.Event = None) -> dict:
    import yt_dlp
    s = load_settings()["download"]
    o = dict(s)
    o.update(opts or {})
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    q = str(o.get("quality", "1080"))
    fmt = ("bestvideo*+bestaudio/best" if q == "best" else
           f"bestvideo*[height<={q}]+bestaudio/best[height<={q}]/best")
    state = {"file": None}

    def hook(d):
        if cancel is not None and cancel.is_set():
            raise ff.Cancelled()
        if d["status"] == "downloading" and on_progress:
            tot = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
            frac = (d.get("downloaded_bytes", 0) / tot) if tot else 0
            spd = d.get("speed") or 0
            on_progress(min(0.99, frac), f"{spd / 1048576:.1f} МБ/с" if spd else "Загрузка")
        elif d["status"] == "finished":
            state["file"] = d.get("filename")

    def pp_hook(d):
        if d.get("status") == "finished" and d.get("info_dict", {}).get("filepath"):
            state["file"] = d["info_dict"]["filepath"]

    ydl_opts = {
        "format": fmt,
        "outtmpl": str(out / "%(uploader,channel|stream)s - %(title).80s [%(id)s].%(ext)s"),
        "merge_output_format": "mp4",
        # same resolution, but prefer H.264/AAC: AV1/VP9 play choppy in the editor and decode slowly on many GPUs
        "format_sort": ["vcodec:h264", "acodec:m4a"] if q == "best" else [f"res:{q}", "vcodec:h264", "acodec:m4a"],
        "concurrent_fragment_downloads": int(o.get("fragments", 8)),
        "progress_hooks": [hook],
        "postprocessor_hooks": [pp_hook],
        "noplaylist": True,
        "quiet": True, "noprogress": True,
        "no_warnings": True,
        "retries": 10,
        "fragment_retries": 10,
        "windowsfilenames": True,
    }
    try:
        ydl_opts["ffmpeg_location"] = str(Path(ff.find_tool()).parent)
    except ff.FFError:
        pass
    if o.get("proxy"):
        ydl_opts["proxy"] = o["proxy"]
    if o.get("chat", True):
        ydl_opts.update({"writesubtitles": True, "subtitleslangs": ["live_chat", "rechat"]})
    ydl_opts["socket_timeout"] = 30
    log.info("Скачиваю %s", url)
    a = b = None
    if (o.get("range") or "all") != "all" or o.get("from") or o.get("to"):
        if on_progress:
            on_progress(0.0, "Читаю плейлист")
        with yt_dlp.YoutubeDL(ydl_opts) as y:
            d = y.extract_info(url, download=False)
        a, b = resolve_range(o, d.get("duration"))
        if a is not None or b is not None:
            fmts = d.get("requested_formats") or [d]
            if len(fmts) == 1 and str(fmts[0].get("protocol", "")).startswith("m3u8") and fmts[0].get("url"):
                try:
                    return _hls_range(fmts[0], d, a, b, out, o.get("proxy"), max(2, int(o.get("fragments", 8))),
                                      on_progress, cancel)
                except NotImplementedError as e:
                    log.info("Быстрый режим недоступен (%s) — качаю через yt-dlp", e)
            from yt_dlp.utils import download_range_func
            ydl_opts["download_ranges"] = download_range_func(None, [(a or 0, b or float("inf"))])
            ydl_opts["force_keyframes_at_cuts"] = True
            ydl_opts["outtmpl"] = str(out / f"%(uploader,channel|stream)s - %(title).70s [%(id)s] {int(a or 0)}-{int(b or 0)}.%(ext)s")
            ydl_opts.pop("writesubtitles", None)  # chat of the whole VOD would not match the piece
    try:
        with yt_dlp.YoutubeDL(ydl_opts) as y:
            d = y.extract_info(url, download=True)
            path = state["file"] or y.prepare_filename(d)
    except ff.Cancelled:
        raise
    except Exception as e:
        # endless reconnects / "End of file" on flaky HLS: retry once in a safe mode (1 fragment at a time,
        # native HLS downloader, longer timeouts) instead of failing the whole job
        if cancel is not None and cancel.is_set():
            raise ff.Cancelled()
        log.warning("Загрузка сорвалась (%s) — повтор в надёжном режиме", str(e)[:300])
        if on_progress:
            on_progress(0.0, "Повтор в надёжном режиме")
        ydl_opts.update({"concurrent_fragment_downloads": 1, "hls_prefer_native": True, "socket_timeout": 60,
                         "retries": 20, "fragment_retries": 30, "skip_unavailable_fragments": True})
        with yt_dlp.YoutubeDL(ydl_opts) as y:
            d = y.extract_info(url, download=True)
            path = state["file"] or y.prepare_filename(d)
    p = Path(path)
    if not p.exists():
        mp4 = p.with_suffix(".mp4")
        p = mp4 if mp4.exists() else p
    chat = None
    for cand in p.parent.glob(p.stem + "*"):
        if cand.suffix == ".json" and ("live_chat" in cand.name or "rechat" in cand.name):
            chat = str(cand)
    return {"file": str(p), "title": d.get("title"), "chat": chat, "duration": d.get("duration")}
