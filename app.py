"""fClipo — entry point. pywebview window + Python API + local media server."""
import mimetypes
import os
import secrets
import subprocess
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from core import (APP_NAME, APP_VERSION, accounts, ai, assistant, autoclip, downloader, gpu, highlights, projects, render, slicer,
                  titler, transcribe)
from core import ffmpeg as ff
from core.jobs import JobManager
from core.util import (LOG_BUFFER, app_root, data_dir, load_settings, log, new_id, safe_name,
                       save_settings, temp_dir)

TOKEN = secrets.token_urlsafe(16)
mimetypes.add_type("video/mp4", ".mp4")
mimetypes.add_type("video/x-matroska", ".mkv")
mimetypes.add_type("video/quicktime", ".mov")
mimetypes.add_type("video/webm", ".webm")


# ---------------------------------------------------------------- local media server (Range support)

class MediaHandler(BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        if q.get("t", [""])[0] != TOKEN or u.path != "/m":
            self.send_error(403)
            return
        path = q.get("p", [""])[0]
        if not path or not os.path.isfile(path):
            self.send_error(404)
            return
        size = os.path.getsize(path)
        ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
        rng = self.headers.get("Range")
        start, end = 0, size - 1
        if rng and rng.startswith("bytes="):
            a, _, b = rng[6:].partition("-")
            if a:
                start = int(a)
                end = int(b) if b else min(size - 1, start + 8 * 1024 * 1024)
            else:
                start = size - int(b)
            end = min(end, size - 1)
            self.send_response(206)
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        else:
            self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(end - start + 1))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        try:
            with open(path, "rb") as f:
                f.seek(start)
                left = end - start + 1
                while left > 0:
                    chunk = f.read(min(1024 * 512, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)
        except (ConnectionResetError, BrokenPipeError, ConnectionAbortedError):
            pass


def start_media_server() -> int:
    srv = ThreadingHTTPServer(("127.0.0.1", 0), MediaHandler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv.server_address[1]


MEDIA_PORT = start_media_server()


def media_url(path: str) -> str:
    if not path:
        return ""
    return f"http://127.0.0.1:{MEDIA_PORT}/m?t={TOKEN}&p={urllib.parse.quote(str(path))}&v={int(time.time())}"


# ---------------------------------------------------------------- API exposed to JS

VIDEO_TYPES = ("Видео (*.mp4;*.mkv;*.mov;*.webm;*.avi;*.flv;*.ts)", "Все файлы (*.*)")
AD_TYPES = ("Медиа (*.mp4;*.mov;*.webm;*.mkv;*.gif;*.png;*.jpg;*.jpeg;*.webp)", "Все файлы (*.*)")
AUDIO_TYPES = ("Музыка (*.mp3;*.wav;*.m4a;*.aac;*.ogg;*.flac;*.opus)", "Все файлы (*.*)")
FONT_TYPES = ("Шрифт (*.ttf;*.otf)", "Все файлы (*.*)")
AUDIO_EXT = (".mp3", ".wav", ".m4a", ".aac", ".ogg", ".flac", ".opus", ".wma")
mimetypes.add_type("audio/mpeg", ".mp3")
mimetypes.add_type("audio/mp4", ".m4a")
mimetypes.add_type("audio/ogg", ".ogg")
mimetypes.add_type("audio/flac", ".flac")
mimetypes.add_type("font/ttf", ".ttf")
mimetypes.add_type("font/otf", ".otf")


def _short_out(folder: Path, fname: str) -> Path:
    """Keep the full path under the classic 260-char Windows limit (ffmpeg / Explorer still trip on longer)."""
    p = folder / fname
    if len(str(p)) <= 240:
        return p
    stem, ext = Path(fname).stem, Path(fname).suffix
    room = max(12, 240 - len(str(folder)) - len(ext) - 1)
    if room < 20:
        folder = folder.parent / safe_name(folder.name, 20)
        room = max(12, 240 - len(str(folder)) - len(ext) - 1)
    return folder / (safe_name(stem, room) + ext)


# «Автоклипы» waiting for the user's check before rendering: [{pid, mid, rend, channel, at}]
_PENDING_LOCK = threading.Lock()


def _pending_load() -> list:
    import json
    try:
        return json.loads((data_dir() / "autoclip_pending.json").read_text("utf-8"))
    except Exception:  # noqa: BLE001
        return []


def _pending_save(items: list):
    import json
    with _PENDING_LOCK:
        (data_dir() / "autoclip_pending.json").write_text(json.dumps(items, ensure_ascii=False), "utf-8")


class Api:
    def __init__(self):
        self._window = None
        self._jobs = JobManager()
        s = load_settings()
        self._jobs.set_limit("download", s["download"].get("threads", 3))
        self._enc = None
        threading.Thread(target=self._warm, daemon=True).start()

    def _warm(self):
        try:
            self._enc = ff.available_encoders()
        except Exception as e:
            log.warning("Проверка кодировщиков: %s", e)
            self._enc = {"cpu": True}

    # ---- helpers
    def _win(self):
        import webview
        return self._window or (webview.windows[0] if webview.windows else None)

    def _proj_out(self, p):
        p = dict(p)
        p["thumb_url"] = media_url(p.get("thumb")) if p.get("thumb") else ""
        return p

    # ---- bootstrap / system
    def bootstrap(self):
        s = load_settings()
        try:
            ffpath = ff.find_tool()
        except ff.FFError:
            ffpath = ""
        return {
            "version": APP_VERSION, "settings": s, "providers": ai.PROVIDERS,
            "ffmpeg": ffpath, "encoders": self._enc,
            "whisper": transcribe.whisper_available(), "cuda": transcribe.cuda_available(),
            "ytdlp": downloader.ytdlp_available(), "projects": [self._proj_out(p) for p in projects.list_projects()],
            "ads": self.ads_list(), "data_dir": str(data_dir()), "accounts": self.accounts_list(),
            "frameless": False,
        }

    # ---- window controls (custom title bar)
    def win_min(self):
        w = self._win()
        w and w.minimize()
        return True

    def win_max(self):
        """Maximize to the monitor WORK AREA (taskbar stays visible) — frameless windows would cover it."""
        if os.name == "nt":
            r = _win32_toggle_max(self)
            if r is not None:
                return r
        w = self._win()
        if not w:
            return False
        if getattr(self, "_maxed", False):
            w.restore()
            self._maxed = False
        else:
            w.maximize()
            self._maxed = True
        return self._maxed

    def win_close(self):
        w = self._win()
        w and w.destroy()
        return True

    def win_resize(self, width, height):
        w = self._win()
        if w and not getattr(self, "_maxed", False):
            w.resize(max(1000, int(width)), max(640, int(height)))
        return True

    def open_url(self, url):
        import webbrowser
        if str(url).startswith(("https://", "http://")):
            webbrowser.open(url)
        return True

    def gpus(self):
        return {"gpus": gpu.list_gpus(), "encoders": self.encoders(), "cuda": transcribe.cuda_available(), "reasons": dict(ff.ENC_REASON)}

    def encoders(self):
        if self._enc is None:
            self._warm()
        return self._enc

    def save_settings(self, s):
        s = save_settings(s)
        self._jobs.set_limit("download", s["download"].get("threads", 3))
        ff._enc_cache.clear() if s.get("ffmpeg_path") else None
        return s

    def pick_files(self, kind="video", multiple=False):
        import webview
        w = self._win()
        dlg = getattr(getattr(webview, "FileDialog", None), "OPEN", None) or webview.OPEN_DIALOG
        types = {"ad": AD_TYPES, "audio": AUDIO_TYPES, "font": FONT_TYPES,
                 "exe": ("Программа (*.exe)", "Все файлы (*.*)")}.get(kind, VIDEO_TYPES)
        r = w.create_file_dialog(dlg, allow_multiple=multiple, file_types=types)
        return list(r) if r else []

    def pick_folder(self):
        import webview
        w = self._win()
        dlg = getattr(getattr(webview, "FileDialog", None), "FOLDER", None) or webview.FOLDER_DIALOG
        r = w.create_file_dialog(dlg)
        return r[0] if r else ""

    def open_path(self, path):
        if path and os.path.exists(path):
            if os.name == "nt":
                os.startfile(path)
            else:
                subprocess.Popen(["xdg-open", path])
        return True

    def reveal(self, path):
        if path and os.path.exists(path) and os.name == "nt":
            subprocess.Popen(["explorer", "/select,", os.path.normpath(path)])
        else:
            self.open_path(str(Path(path).parent))
        return True

    def media(self, path):
        return media_url(path)

    def frame(self, path, t=0.0, width=960):
        out = temp_dir() / f"fr_{new_id()}.jpg"
        ff.extract_frame(path, float(t), str(out), int(width))
        return media_url(str(out))

    def logs(self):
        return list(LOG_BUFFER)[-200:]

    # ---- projects
    def list_projects(self):
        return [self._proj_out(p) for p in projects.list_projects()]

    def create_project(self, path, name=None, chat=None):
        p = projects.create(path, name, chat)
        return self._proj_out(p)

    def get_project(self, pid):
        p = projects.get(pid)
        p = self._proj_out(p)
        proxy = self._proxy_path(pid)
        p["source_url"] = media_url(str(proxy) if proxy.exists() else p["source"])
        p["needs_proxy"] = not proxy.exists() and self._heavy(p.get("info") or {})
        p["has_transcript"] = projects.transcript_path(pid).exists()
        for c in p.get("clips", []):
            c["output_url"] = media_url(c["output"]) if c.get("output") and os.path.exists(c["output"]) else ""
        return p

    # ---- light preview copy: AV1/VP9/HEVC, 60 fps or >1080p play choppy in the editor (software decode)
    @staticmethod
    def _proxy_path(pid):
        return projects.projects_dir() / pid / "preview.mp4"

    @staticmethod
    def _heavy(info):
        return (info.get("vcodec") not in ("h264", None) or (info.get("fps") or 0) > 35
                or (info.get("height") or 0) > 1080)

    def make_proxy(self, pid):
        for j in self._jobs.snapshot():
            if j["project_id"] == pid and (j.get("meta") or {}).get("proxy") and j["status"] in ("queued", "running"):
                return j["id"]
        p = projects.get(pid)
        out = self._proxy_path(pid)

        def run(job):
            tmp = out.with_name("preview.tmp.mp4")
            ff.run_with_progress(["-i", p["source"], "-map", "0:v:0", "-map", "0:a:0?", "-vf", "scale=-2:540,fps=30",
                                  "-c:v", "libx264", "-preset", "ultrafast", "-crf", "27", "-g", "30", "-pix_fmt", "yuv420p",
                                  "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(tmp)],
                                 p["info"]["duration"], lambda f: job.report(f, "Готовлю плавное превью"), job.cancel)
            os.replace(tmp, out)
            return {"preview": media_url(str(out))}
        return self._jobs.submit("proxy", f"Плавное превью · {p['name']}", run, pid, {"proxy": True}).id

    def save_project(self, pid, fields):
        allowed = {k: v for k, v in fields.items() if k in ("name", "moments", "clips", "layout", "subtitles", "chat",
                                                             "title_overlay", "music", "texts", "cut", "fx")}
        projects.update(pid, **allowed)
        return True

    def delete_project(self, pid, delete_source=False, delete_clips=False):
        p = projects.get(pid)
        removed = []
        if delete_clips:
            for c in p.get("clips", []):
                if c.get("output") and os.path.isfile(c["output"]):
                    try:
                        os.remove(c["output"])
                        removed.append(c["output"])
                    except OSError as e:
                        log.warning("Не удалось удалить клип %s: %s", c["output"], e)
        if delete_source and p.get("source") and os.path.isfile(p["source"]):
            try:
                os.remove(p["source"])
                removed.append(p["source"])
                if p.get("chat") and os.path.isfile(p["chat"]):
                    os.remove(p["chat"])
            except OSError as e:
                log.warning("Не удалось удалить видео %s: %s", p["source"], e)
        projects.delete(pid)
        return {"removed": len(removed)}

    def delete_projects(self, pids=None, project=True, clips=False, source=False):
        """Delete several projects (pids=None → all). What goes, independently:
        project — the project from the list (moments, settings, preview); clips — the rendered clip files;
        source — the downloaded / imported video. Without the video a project cannot work, so source implies project."""
        project = bool(project or source)
        todo = pids if pids else [p["id"] for p in projects.list_projects()]
        n_proj = n_files = freed = 0
        for pid in todo:
            try:
                p = projects.get(pid)
            except Exception:  # noqa: BLE001
                continue
            files = []
            if clips:
                for c in p.get("clips", []):
                    if c.get("output"):  # the clip, its cover and caption
                        files += [c["output"]] + [str(Path(c["output"]).with_suffix(x)) for x in (".jpg", ".txt")]
            if source and p.get("source"):
                files += [p["source"]] + ([p["chat"]] if p.get("chat") else [])
            for f in files:
                if f and os.path.isfile(f):
                    try:
                        sz = os.path.getsize(f)
                        os.remove(f)
                        n_files += 1
                        freed += sz
                    except OSError as e:
                        log.warning("Не удалось удалить %s: %s", f, e)
            if project:
                projects.delete(pid)
                n_proj += 1
            elif clips:
                p["clips"] = []
                projects.save(p)
        if project:
            _pending_save([it for it in _pending_load() if it["pid"] not in set(todo)])
        return {"projects": n_proj, "files": n_files, "freed_mb": round(freed / 1048576)}

    def delete_clip(self, pid, clip_id, delete_file=True):
        p = projects.get(pid)
        for c in p.get("clips", []):
            if c["id"] == clip_id:
                if delete_file and c.get("output") and os.path.isfile(c["output"]):
                    os.remove(c["output"])
                c.pop("output", None)
        p["clips"] = [c for c in p.get("clips", []) if c["id"] != clip_id or c.get("output")]
        projects.save(p)
        return True

    # ---- fonts
    def fonts_list(self):
        from core import fonts
        return [dict(f, url=media_url(f["file"]) if f["kind"] != "system" else "") for f in fonts.list_fonts()]

    def font_import(self, path=None, name=None, b64=None):
        from core import fonts
        if not path and not b64:
            picked = self.pick_files("font", False)
            if not picked:
                return None
            path = picked[0]
        if b64:
            import base64
            fonts.import_font(name=name, data=base64.b64decode(b64.split(",")[-1]))
        else:
            fonts.import_font(src=path)
        return self.fonts_list()

    def font_delete(self, path):
        from core import fonts
        fonts.delete_font(path)
        return self.fonts_list()

    # ---- music library (own tracks are copied here so projects keep working if the original moves)
    def _music_dir(self):
        d = data_dir() / "music"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def music_list(self):
        out = []
        for f in sorted(self._music_dir().iterdir(), key=lambda f: -f.stat().st_mtime):
            if f.suffix.lower() in AUDIO_EXT:
                dur = 0
                try:
                    dur = ff.probe(str(f))["duration"]
                except Exception:
                    pass
                out.append({"file": str(f), "name": f.stem.rsplit("_", 1)[0], "url": media_url(str(f)), "duration": dur})
        return out

    def music_import(self, paths=None, name=None, b64=None):
        import shutil as _sh
        if b64:
            import base64
            dest = self._music_dir() / f"{safe_name(Path(name).stem, 60)}_{new_id()[:4]}{Path(name).suffix.lower()}"
            dest.write_bytes(base64.b64decode(b64.split(",")[-1]))
            return self.music_list()
        paths = paths or self.pick_files("audio", True)
        for p in paths or []:
            if Path(p).suffix.lower() not in AUDIO_EXT and not Path(p).suffix.lower() in (".mp4", ".webm", ".mkv"):
                continue
            dest = self._music_dir() / f"{safe_name(Path(p).stem, 60)}_{new_id()[:4]}{Path(p).suffix.lower()}"
            _sh.copyfile(p, dest)
        return self.music_list()

    def music_delete(self, path):
        d = self._music_dir().resolve()
        p = Path(path).resolve()
        if d in p.parents and p.exists():
            p.unlink()
        return self.music_list()

    def media_info(self, path):
        return {"url": media_url(path), **ff.probe(path)}

    # ---- speech: re-recognize one clip with a better model
    def retranscribe(self, pid, start, end, model=None):
        p = projects.get(pid)
        start, end = float(start), float(end)

        def run(job):
            part = transcribe.transcribe(p["source"], job.report, job.cancel, start=max(0, start - 0.5), end=end + 0.5,
                                         model_name=model or None, context=p.get("name"))
            tr = transcribe.merge_range(projects.load_transcript(pid), part, max(0, start - 0.5), end + 0.5)
            projects.save_transcript(pid, tr)
            return {"segments": len(part.get("segments", [])), "start": start, "end": end}
        return self._jobs.submit("analyze", f"Распознавание клипа · {p['name']}", run, pid,
                                 {"retranscribe": True, "start": start, "end": end}).id

    def lines_from_transcript(self, pid, start, end, per=4):
        from core.subtitles import lines_from_words, words_in_range
        tr = projects.load_transcript(pid)
        if not tr:
            return []
        ws = [dict(w, s=w["s"] + float(start), e=w["e"] + float(start)) for w in words_in_range(tr, float(start), float(end))]
        return lines_from_words(ws, int(per))

    def words(self, pid, start, end):
        from core.subtitles import words_in_range
        tr = projects.load_transcript(pid)
        return words_in_range(tr, float(start), float(end)) if tr else []

    def transcript_excerpt(self, pid, start, end):
        tr = projects.load_transcript(pid)
        if not tr:
            return ""
        return " ".join(s["text"] for s in tr["segments"] if s["end"] > start and s["start"] < end)

    # ---- analysis
    def analyze(self, pid, opts=None):
        opts = opts or {}
        p = projects.get(pid)

        def run(job):
            src = p["source"]
            dur = p["info"]["duration"]
            tr = projects.load_transcript(pid)
            s = load_settings()
            want_speech = opts.get("speech", True)
            if want_speech and (tr is None or opts.get("retranscribe")):
                if s["whisper_engine"] == "api" or transcribe.whisper_available():
                    tr = transcribe.transcribe(src, lambda f, m=None: job.report(0.5 * f, m), job.cancel, context=p.get("name"))
                    projects.save_transcript(pid, tr)
                else:
                    job.report(0.05, "Whisper не установлен — анализ без речи")
            base = 0.5 if want_speech else 0.0
            res = highlights.detect(src, dur, tr, p.get("chat"), opts,
                                    lambda f, m=None: job.report(base + (1 - base) * f, m), job.cancel)
            projects.update(pid, moments=res["moments"], curve=res["curve"], status="analyzed",
                            engine=res["engine"])
            return {"count": len(res["moments"]), "engine": res["engine"], "warning": res.get("warning")}

        j = self._jobs.submit("analyze", f"Поиск моментов · {p['name']}", run, pid)
        return j.id

    # ---- render
    def render(self, pid, clips, overrides=None):
        """overrides: layout, subtitles, subs, ads(bool), rotate('rotate'|'random'), accounts([ids])."""
        overrides = overrides or {}
        p = projects.get(pid)
        s = load_settings()
        base_out = overrides.get("output_dir") or s["output_dir"]
        out_dir = Path(base_out) / safe_name(p["name"])
        all_ads = [a for a in projects.load_ads() if a.get("enabled", True)] if overrides.get("ads", True) else []
        accs = [a for a in accounts.load_accounts() if a["id"] in (overrides.get("accounts") or []) and a.get("enabled", True)]
        strategy = overrides.get("rotate", "rotate")
        tcfg = dict(s.get("title_overlay") or {})
        tcfg.update(overrides.get("title_overlay") or p.get("title_overlay") or {})
        ids = []
        off = int(overrides.get("index_offset") or 0)  # autoclips render one clip per call: keep rotating
        for i, c in enumerate(clips):
            acc = accs[(i + off) % len(accs)] if accs else None  # different clips go to different accounts
            ads = slicer.pick_ads(all_ads, i + off, strategy)

            def run(job, c=c, acc=acc, ads=ads):
                tr = projects.load_transcript(pid)
                pp0 = projects.get(pid)
                fname = f"{safe_name(c.get('title') or 'clip', 50)} [{int(c['start'])}s].mp4"
                folder = accounts.account_dir(base_out, acc) if acc else out_dir
                music = dict(s.get("music") or {})
                music.update(overrides.get("music") or pp0.get("music") or {})
                if c.get("music"):
                    music.update(c["music"])
                texts = list(c.get("texts") or []) + list(overrides.get("texts") or pp0.get("texts") or [])
                out = render.render_clip(p["source"], c, {
                    "out_path": str(_short_out(folder, fname)),
                    "music": music, "texts": texts,
                    "cut": overrides.get("cut") or c.get("cut") or pp0.get("cut") or s.get("cut"),
                    "fx": overrides.get("fx") or pp0.get("fx") or s.get("fx"),
                    "layout": overrides.get("layout") or p.get("layout") or s["layout"],
                    "subtitles": (overrides.get("subtitles") or p.get("subtitles") or s["subtitles"])
                    if overrides.get("subs", True) else None,
                    "transcript": tr, "ads": ads, "brand": acc, "vertical": overrides.get("vertical", True),
                    "normalize_audio": overrides.get("normalize", True),
                    "encoder": overrides.get("encoder") or s["encoder"], "quality": overrides.get("quality") or s["quality"],
                    "title_overlay": tcfg, "title_text": self._title_text(tcfg, p, c, i),
                }, job.report, job.cancel)
                entry = accounts.enqueue(acc, out, c.get("title", ""), pid) if acc else None
                pp = projects.get(pid)
                found = False
                for cc in pp.get("clips", []):
                    if cc["id"] == c["id"]:
                        cc.update(c, output=out, rendered=time.time(), account=acc and acc["name"])
                        found = True
                if not found:
                    pp.setdefault("clips", []).append(dict(c, output=out, rendered=time.time(),
                                                           account=acc and acc["name"]))
                projects.save(pp)
                return {"file": out, "url": media_url(out), "account": acc and acc["name"],
                        "when": entry and entry["when"], "ads": [a.get("name") for a in ads]}
            title = f"Рендер · {c.get('title') or 'клип'}" + (f" → @{acc.get('handle') or acc['name']}" if acc else "")
            j = self._jobs.submit("render", title, run, pid, {"clip_id": c["id"]})
            ids.append(j.id)
        return ids

    @staticmethod
    def _title_text(cfg, p, c, i):
        if not cfg or not cfg.get("enabled"):
            return ""
        if (c.get("title_text") or "").strip():  # own title typed for this clip in the editor
            return c["title_text"].strip()
        video = p.get("name") or ""
        clip = c.get("title") or ""
        import re
        generic = not clip or re.fullmatch(r"(Часть|Момент|Мой момент)\s*[\d:]*", clip.strip()) is not None
        src = cfg.get("source", "clip")
        if src == "video":
            return video
        if src == "custom":
            return (cfg.get("custom") or "{video}").replace("{video}", video).replace("{clip}", clip).replace("{n}", str(i + 1))
        return video if generic else clip

    def ai_titles(self, pid, clip_ids=None):
        """Generate topical titles for moments of a project (speech + frames)."""
        p = projects.get(pid)

        def run(job):
            tr = projects.load_transcript(pid)
            ms = [m for m in p.get("moments", []) if not clip_ids or m["id"] in clip_ids]
            res = titler.topic_titles(p["source"], ms, tr, p["name"], load_settings()["ai"].get("vision"),
                                      job.report, job.cancel)
            pp = projects.get(pid)
            for m in pp.get("moments", []):
                if m["id"] in res:
                    m["title"] = res[m["id"]]
            projects.save(pp)
            return {"count": len(res)}
        return self._jobs.submit("analyze", f"ИИ-заголовки · {p['name']}", run, pid).id

    # ---- slicing ("Нарезать видео")
    def slice(self, path_or_pid, opts=None):
        """Cut a video into parts of N minutes / random min..max and (optionally) render all of them."""
        opts = opts or {}
        if os.path.isfile(str(path_or_pid)):
            p = projects.create(path_or_pid)
        else:
            p = projects.get(path_or_pid)
        pid = p["id"]

        def run(job):
            if opts.get("transcribe") and projects.load_transcript(pid) is None:
                s = load_settings()
                if s["whisper_engine"] == "api" or transcribe.whisper_available():
                    tr = transcribe.transcribe(p["source"], lambda f, m=None: job.report(0.6 * f, m), job.cancel, context=p.get("name"))
                    projects.save_transcript(pid, tr)
            parts = slicer.slice_video(p["source"], p["info"]["duration"], opts,
                                       lambda f, m=None: job.report(0.6 + 0.4 * f, m), job.cancel)
            tcfg = dict(load_settings().get("title_overlay") or {})
            tcfg.update((opts.get("render_opts") or {}).get("title_overlay") or {})
            if parts and tcfg.get("enabled") and tcfg.get("source", "clip") == "clip" and opts.get("ai_titles", True) \
                    and ai.is_configured():
                try:
                    res = titler.topic_titles(p["source"], parts, projects.load_transcript(pid), p["name"],
                                              load_settings()["ai"].get("vision"),
                                              lambda f, m=None: job.report(0.9 + 0.1 * f, m), job.cancel)
                    for m in parts:
                        m["title"] = res.get(m["id"], m["title"])
                except Exception as e:
                    log.warning("ИИ-заголовки не получились: %s", e)
            pp = projects.get(pid)
            keep = [m for m in pp.get("moments", []) if m.get("source") != "slice"]
            projects.update(pid, moments=parts + keep, status="analyzed", engine="slice")
            if opts.get("render", True) and parts:
                job.report(1.0, f"В очередь рендера: {len(parts)}")
                self.render(pid, parts, opts.get("render_opts") or {})
            return {"count": len(parts), "project_id": pid, "engine": "slice"}

        j = self._jobs.submit("analyze", f"Нарезка · {p['name']}", run, pid)
        return {"job": j.id, "project_id": pid}

    # ---- «Автоклипы»: channel → best clips → finished vertical videos
    def autoclip_scan(self, url, opts=None):
        o = opts or {}
        try:
            return {"ok": True, **autoclip.scan(url, o.get("period", "month"), int(o.get("count", 10)),
                                                float(o.get("min_len", 8)))}
        except Exception as e:  # noqa: BLE001
            log.warning("Автоклипы: %s", e)
            return {"ok": False, "error": str(e).replace("ERROR: ", "")[:300]}

    def autoclip_history_clear(self):
        autoclip.history_clear()
        return True

    def autoclip_run(self, url, items, opts=None):
        """items: picked candidates [{id,url,title,duration,site}] (empty for a single video link).
        opts: count, min_len, max_len, subs, title, ads, accounts, quality."""
        o = opts or {}
        src = autoclip.classify(url)
        s = load_settings()
        out_dir = Path(s["output_dir"]) / "Загрузки" / "Автоклипы" / safe_name(src.get("channel") or "видео", 40)
        lo, hi = float(o.get("min_len", 8)), float(o.get("max_len", 60))
        n_total = int(o.get("count", 5))
        rend = {"output_dir": str(Path(s["output_dir"]) / "Автоклипы" / safe_name(src.get("channel") or "видео", 40)), "ads": bool(o.get("ads", True)), "subs": bool(o.get("subs", True)), "accounts": o.get("accounts") or [],
                "title_overlay": {"enabled": bool(o.get("title", True)), "source": "clip"}}
        if o.get("layout"):
            rend["layout"] = o["layout"]
        if o.get("sub_place"):  # where the subtitles go: auto (seam in «Игра + вебка») / top / middle / bottom
            rend["subtitles"] = dict(s["subtitles"], place=o["sub_place"])
        review = bool(o.get("review", True))  # prepare first, render after the user checked titles and subtitles
        dl = {"quality": o.get("quality", "1080"), "chat": False, "range": "all", "create_project": False}

        def queue(pid, ms, offset):
            if not review:
                self.render(pid, ms, dict(rend, index_offset=offset))
                return
            p = projects.get(pid)
            if projects.load_transcript(pid) and rend["subs"]:  # editable subtitle lines
                for m in ms:
                    m["subs"] = m.get("subs") or self.lines_from_transcript(pid, m["start"], m["end"])
                keep = [m for m in p.get("moments", []) if m["id"] not in {x["id"] for x in ms}]
                projects.update(pid, moments=ms + keep)
            if rend.get("layout"):
                lay = dict(rend["layout"])
                if lay.get("mode") == "split" and lay.get("cam_auto") and ms:
                    # find the webcam now, so «В редактор» shows the box that will be used (and it can be fixed there)
                    from core import camdetect
                    lay = camdetect.apply(lay, p["source"], ms[0]["start"], ms[0]["end"], p.get("info"))
                    lay["cam_auto"] = False if lay.get("cam") else lay.get("cam_auto")
                projects.update(pid, layout=lay)
            pend = _pending_load()
            pend += [{"pid": pid, "mid": m["id"], "rend": rend, "channel": src.get("channel") or "", "at": time.time()}
                     for m in ms]
            _pending_save(pend)

        def prep(job, pid, moments, frac):
            """transcript (subtitles / AI titles / long clip cut) + topical titles."""
            p = projects.get(pid)
            tr = projects.load_transcript(pid)
            need_tr = rend["subs"] or rend["title_overlay"]["enabled"] or any(m["end"] - m["start"] > hi for m in moments)
            if need_tr and tr is None and (s["whisper_engine"] == "api" or transcribe.whisper_available()):
                job.report(frac, "Распознаю речь")
                tr = transcribe.transcribe(p["source"], None, job.cancel, context=p.get("name"))
                projects.save_transcript(pid, tr)
            if rend["title_overlay"]["enabled"] and ai.is_configured():
                job.report(frac, "ИИ придумывает заголовок")
                try:
                    res = titler.topic_titles(p["source"], moments, tr, p["name"], s["ai"].get("vision"), None, job.cancel)
                    for m in moments:
                        m["title"] = res.get(m["id"], m["title"])
                except Exception as e:  # noqa: BLE001
                    log.warning("Автоклипы: заголовок не получился: %s", e)
            projects.update(pid, moments=moments + [m for m in p.get("moments", []) if m.get("source") != "auto"],
                            status="analyzed", engine="auto")
            return tr

        def best_inside(job, pid, dur, n):
            """Highlights of a downloaded video/clip that is longer than allowed."""
            p = projects.get(pid)
            tr = projects.load_transcript(pid)
            if tr is None and (s["whisper_engine"] == "api" or transcribe.whisper_available()):
                tr = transcribe.transcribe(p["source"], None, job.cancel, context=p.get("name"))
                projects.save_transcript(pid, tr)
            res = highlights.detect(p["source"], dur, tr, None, {"count": n, "min_len": lo, "max_len": hi}, None, job.cancel)
            return res["moments"][:n]

        def run(job):
            made, errors, queued = 0, [], 0
            todo = list(items) if src["kind"] != "video" else [{"id": None, "url": src["url"], "title": "", "site": src["site"]}]
            single = src["kind"] == "video"
            for k, it in enumerate(todo):
                if job.cancel.is_set():
                    raise ff.Cancelled()
                if made >= n_total:
                    break
                base = k / len(todo)
                job.report(base, f"{k + 1}/{len(todo)} · {it.get('title') or 'видео'}"[:90])
                try:
                    want = n_total if single else 1
                    windows = []
                    if src["site"] == "youtube" or single:
                        info = downloader.full_info(it["url"])
                        dur = float(info.get("duration") or 0)
                        windows = autoclip.heatmap_windows(info.get("heatmap"), dur, want, max(lo, 20), hi) \
                            if dur > hi else []
                    if windows:  # download only the interesting parts
                        for a, b in windows:
                            r = downloader.download(it["url"], str(out_dir), dict(dl, range="custom",
                                                    **{"from": max(0, a - 1), "to": b + 1}), None, job.cancel)
                            pr = projects.create(r["file"], f"{(info.get('title') or 'Видео')[:44].strip()} · {int(a) // 60}м{int(a) % 60:02d}с")
                            m = {"id": new_id(), "start": 0.0, "end": round(pr["info"]["duration"], 2), "score": 10,
                                 "title": info.get("title") or "Момент", "source": "auto", "reason": "часто пересматривают"}
                            prep(job, pr["id"], [m], base)
                            queue(pr["id"], [m], queued)
                            queued += 1
                            made += 1
                    else:
                        r = downloader.download(it["url"], str(out_dir), dict(dl, quality=dl["quality"] if not single else "720"),
                                                lambda f, m=None: job.report(base + f / len(todo) * 0.5, "Скачиваю " + (m or "")),
                                                job.cancel)
                        pr = projects.create(r["file"], (it.get("title") or r.get("title") or "")[:90] or None)
                        dur = pr["info"]["duration"]
                        if dur > hi or single:
                            job.report(base, "Ищу лучший момент")
                            ms = best_inside(job, pr["id"], dur, want)
                            for m in ms:
                                m["source"] = "auto"
                        else:
                            ms = [{"id": new_id(), "start": 0.0, "end": round(dur, 2), "score": 10,
                                   "title": it.get("title") or "Клип", "source": "auto", "reason": ""}]
                        if not ms:
                            raise RuntimeError("не нашлось подходящего момента")
                        ms = ms[:max(1, n_total - made)]
                        prep(job, pr["id"], ms, base)
                        queue(pr["id"], ms, queued)
                        queued += len(ms)
                        made += len(ms)
                    if it.get("id"):
                        autoclip.history_add(it["id"])
                except ff.Cancelled:
                    raise
                except Exception as e:  # noqa: BLE001
                    log.warning("Автоклипы: %s — %s", it.get("title"), e)
                    errors.append(f"{(it.get('title') or 'видео')[:40]}: {str(e)[:120]}")
            job.report(1.0, f"Готово к проверке: {made}" if review else f"В очередь рендера: {made}")
            if not made:
                raise RuntimeError("Ни один клип не получился. " + "; ".join(errors[:3]))
            return {"count": made, "errors": errors, "review": review}

        name = src.get("channel") or "видео"
        return self._jobs.submit("analyze", f"Автоклипы · {name}", run).id

    # ---- «Автоклипы»: check titles / subtitles before rendering
    def autoclip_pending(self):
        out, keep = [], []
        for it in _pending_load():
            try:
                p = projects.get(it["pid"])
            except Exception:  # noqa: BLE001 — project deleted meanwhile
                continue
            m = next((x for x in p.get("moments", []) if x["id"] == it["mid"]), None)
            if not m:
                continue
            keep.append(it)
            out.append({"pid": it["pid"], "mid": it["mid"], "channel": it.get("channel", ""), "name": p["name"],
                        "thumb_url": media_url(p["thumb"]) if p.get("thumb") else "",
                        "title": m.get("title", ""), "title_text": m.get("title_text", ""),
                        "subs": m.get("subs") or [], "start": m["start"], "end": m["end"],
                        "layout": p.get("layout") or it["rend"].get("layout") or {}})
        if len(keep) != len(_pending_load()):
            _pending_save(keep)
        return out

    def autoclip_update(self, pid, mid, fields):
        """Edit one waiting clip: title_text (own title), subs [{s,e,text}]."""
        p = projects.get(pid)
        for m in p.get("moments", []):
            if m["id"] == mid:
                for k in ("title_text", "subs"):
                    if k in fields:
                        m[k] = fields[k]
        projects.save(p)
        return True

    def autoclip_render(self, keys=None):
        """Render waiting clips (all, or [[pid, mid], …]) with the settings chosen on the Autoclips page."""
        pend = _pending_load()
        want = {tuple(k) for k in keys} if keys else None
        go, rest, n = [], [], 0
        for it in pend:
            (go if want is None or (it["pid"], it["mid"]) in want else rest).append(it)
        for i, it in enumerate(go):
            try:
                p = projects.get(it["pid"])
                m = next(x for x in p.get("moments", []) if x["id"] == it["mid"])
            except Exception:  # noqa: BLE001
                continue
            rend = dict(it["rend"], index_offset=i)
            if p.get("layout"):  # edits made in the editor (webcam box, «скрыть надписи») win
                rend["layout"] = p["layout"]
            self.render(it["pid"], [m], rend)
            n += 1
        _pending_save(rest)
        return n

    def autoclip_discard(self, pid, mid, delete=True):
        _pending_save([it for it in _pending_load() if not (it["pid"] == pid and it["mid"] == mid)])
        if delete and not any(it["pid"] == pid for it in _pending_load()):
            self.delete_project(pid, delete_source=True, delete_clips=False)
        return True

    def face_ref_save(self, b64, name="face.png"):
        """Screenshot with the streamer's face (pasted with Ctrl+V or chosen with +) → file for the webcam search."""
        import base64
        from core import camdetect
        d = data_dir() / "faces"
        d.mkdir(parents=True, exist_ok=True)
        raw = base64.b64decode(b64.split(",", 1)[-1])
        ext = ".jpg" if raw[:3] == b"\xff\xd8\xff" else ".png"
        path = d / f"face_{new_id()}{ext}"
        path.write_bytes(raw)
        chk = camdetect.ref_check(str(path))
        if not chk["ok"]:
            path.unlink(missing_ok=True)
            return chk
        return {"ok": True, "path": str(path), "url": media_url(str(path))}

    def probe(self, path):
        return ff.probe(path)

    def detect_cam(self, pid, start=None, end=None):
        """«Игра + вебка»: find the webcam box in the project video (whole video or [start, end])."""
        from core import camdetect
        p = projects.get(pid)
        if not camdetect.available():
            return {"ok": False, "error": "Модуль распознавания лиц не установлен (opencv)."}
        try:
            r = camdetect.detect(p["source"], start or 0, end, p.get("info"))
        except Exception as e:  # noqa: BLE001
            log.warning("Поиск вебки: %s", e)
            return {"ok": False, "error": str(e)[:200]}
        return {"ok": bool(r.get("cam")), "cam": r.get("cam"), "alts": r.get("alts") or [], "error": r.get("reason"),
                "fullcam": r.get("fullcam", False)}

    def slice_preview(self, duration, opts):
        return slicer.plan(float(duration), opts, None)

    # ---- accounts & publishing
    def accounts_list(self):
        out = []
        for a in accounts.load_accounts():
            a = dict(a)
            a["banner_url"] = media_url(a["banner_file"]) if a.get("banner_file") and os.path.exists(a["banner_file"]) else ""
            out.append(a)
        return out

    def accounts_save(self, accs):
        clean = [{k: v for k, v in a.items() if k != "banner_url"} for a in accs]
        accounts.save_accounts(clean)
        return self.accounts_list()

    def publish_list(self):
        q = accounts.load_queue()
        for e in q:
            e["exists"] = os.path.exists(e["file"])
            e["url"] = media_url(e["file"]) if e["exists"] else ""
        return sorted(q, key=lambda e: e["when"])

    def publish_mark(self, eid, status):
        return accounts.set_status(eid, status)

    def publish_clear(self, status="posted"):
        accounts.save_queue([e for e in accounts.load_queue() if e["status"] != status])
        return True

    # ---- asset library (own PNG banners etc.)
    def import_asset(self, name, b64):
        import base64
        lib = data_dir() / "library"
        lib.mkdir(parents=True, exist_ok=True)
        ext = Path(name).suffix.lower() or ".png"
        dest = lib / f"{safe_name(Path(name).stem, 40)}_{new_id()[:6]}{ext}"
        dest.write_bytes(base64.b64decode(b64.split(",")[-1]))
        return {"path": str(dest), "url": media_url(str(dest))}

    def library_list(self):
        lib = data_dir() / "library"
        if not lib.exists():
            return []
        return [{"path": str(f), "name": f.name, "url": media_url(str(f))}
                for f in sorted(lib.iterdir(), key=lambda f: -f.stat().st_mtime)
                if f.suffix.lower() in (".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".mov", ".webm")]

    def library_delete(self, path):
        lib = (data_dir() / "library").resolve()
        p = Path(path).resolve()
        if lib in p.parents and p.exists():
            p.unlink()
        return True

    # ---- downloads
    def ytdlp_info(self):
        from core import ytdlp_update
        return ytdlp_update.info()

    def ytdlp_update(self):
        """Settings → «Обновить загрузчик»: newest yt-dlp from PyPI (works after restart)."""
        from core import ytdlp_update
        return ytdlp_update.update()

    def ytdlp_reset(self):
        from core import ytdlp_update
        return ytdlp_update.reset()

    def url_info(self, url):
        try:
            return {"ok": True, **downloader.info(url)}
        except Exception as e:  # noqa: BLE001
            return {"ok": False, "error": str(e).replace("ERROR: ", "")[:300]}

    def download(self, urls, opts=None):
        opts = opts or {}
        s = load_settings()
        out_dir = opts.get("output_dir") or str(Path(s["output_dir"]) / "Загрузки")
        ids = []
        for url in [u.strip() for u in urls if u.strip()]:
            def run(job, url=url):
                if not downloader.ytdlp_available():
                    raise RuntimeError("Модуль yt-dlp не найден в сборке.")
                r = downloader.download(url, out_dir, opts, job.report, job.cancel)
                job.report(1.0, "Создаю проект")
                if opts.get("create_project", True) or opts.get("after"):
                    pr = projects.create(r["file"], r.get("title"), r.get("chat"))
                    r["project_id"] = pr["id"]
                    after = opts.get("after") or ({"type": "analyze"} if opts.get("auto_analyze") else None)
                    if after and after.get("type") == "analyze":
                        self.analyze(pr["id"], after.get("opts") or {})
                    elif after and after.get("type") == "slice":
                        self.slice(pr["id"], after.get("opts") or {})
                return r
            j = self._jobs.submit("download", url, run)
            ids.append(j.id)
        return ids

    # ---- jobs
    def jobs_list(self):
        return self._jobs.snapshot()

    def cancel_job(self, jid):
        return self._jobs.cancel(jid)

    def clear_jobs(self):
        self._jobs.clear_finished()
        return True

    # ---- ads
    def ads_list(self):
        out = []
        for a in projects.load_ads():
            a = dict(a)
            a["file_url"] = media_url(a["file"]) if a.get("file") and os.path.exists(a["file"]) else ""
            a["missing"] = bool(a.get("file")) and not os.path.exists(a["file"])
            out.append(a)
        return out

    def ads_save(self, ads):
        clean = []
        for a in ads:
            a = {k: v for k, v in a.items() if k not in ("file_url", "missing", "info", "frame_url")}
            clean.append(a)
        projects.save_ads(clean)
        return self.ads_list()

    def ad_probe(self, path):
        info = render._ad_info(path)
        frame = ""
        if info["kind"] == "video":
            frame = self.frame(path, min(0.5, max(0, info["duration"] / 2)), 800)
        return {"info": info, "file_url": media_url(path), "frame_url": frame}

    # ---- AI
    def ai_test(self, override=None):
        try:
            return ai.test_connection(override)
        except Exception as e:
            return {"ok": False, "error": str(e)}

    def ai_models(self, override=None):
        try:
            return {"ok": True, "models": ai.list_models(override)}
        except Exception as e:
            return {"ok": False, "error": str(e), "models": []}

    def assistant(self, history):
        try:
            ffp = ff.find_tool()
        except ff.FFError:
            ffp = None
        diag = assistant.diagnostics({
            "ffmpeg": ffp, "encoders": self._enc, "whisper_local": transcribe.whisper_available(),
            "cuda": transcribe.cuda_available(), "ytdlp": downloader.ytdlp_available(),
            "jobs_failed": [{"title": j["title"], "error": (j["error"] or "")[-400:]}
                            for j in self._jobs.snapshot() if j["status"] == "error"][-3:],
        })
        return assistant.reply(history, diag)


# ---------------------------------------------------------------- window (Win32 helpers)

def _own_hwnd():
    """Top-level visible window of THIS process titled fClipo (not an Explorer folder with the same name)."""
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.windll.user32
    pid = os.getpid()
    found = []

    @ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    def cb(hwnd, _):
        p = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(p))
        if p.value == pid and user32.IsWindowVisible(hwnd):
            buf = ctypes.create_unicode_buffer(256)
            user32.GetWindowTextW(hwnd, buf, 256)
            if buf.value == APP_NAME:
                found.append(hwnd)
        return True
    user32.EnumWindows(cb, 0)
    return found[0] if found else None


def _win32_toggle_max(api):
    try:
        import ctypes
        from ctypes import wintypes
        user32 = ctypes.windll.user32
        hwnd = _own_hwnd()
        if not hwnd:
            return None

        class MONITORINFO(ctypes.Structure):
            _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT),
                        ("rcWork", wintypes.RECT), ("dwFlags", wintypes.DWORD)]
        SWP = 0x0004 | 0x0040  # NOZORDER | SHOWWINDOW
        if getattr(api, "_maxed", False) and getattr(api, "_restore_rect", None):
            l, t, r, b = api._restore_rect
            user32.SetWindowPos(hwnd, 0, l, t, r - l, b - t, SWP)
            api._maxed = False
            return False
        rc = wintypes.RECT()
        user32.GetWindowRect(hwnd, ctypes.byref(rc))
        api._restore_rect = (rc.left, rc.top, rc.right, rc.bottom)
        mon = user32.MonitorFromWindow(hwnd, 2)  # MONITOR_DEFAULTTONEAREST
        mi = MONITORINFO()
        mi.cbSize = ctypes.sizeof(MONITORINFO)
        user32.GetMonitorInfoW(mon, ctypes.byref(mi))
        w = mi.rcWork
        user32.SetWindowPos(hwnd, 0, w.left, w.top, w.right - w.left, w.bottom - w.top, SWP)
        api._maxed = True
        return True
    except Exception as e:
        log.warning("maximize: %s", e)
        return None


def _dark_titlebar():
    if os.name != "nt":
        return
    try:
        import ctypes
        time.sleep(0.6)
        hwnd = _own_hwnd()
        if not hwnd:
            return
        val = ctypes.c_int(1)
        ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, 20, ctypes.byref(val), 4)
        color = ctypes.c_int(0x00140F0D)  # 0x00BBGGRR → #0D0F14 (sidebar colour)
        ctypes.windll.dwmapi.DwmSetWindowAttribute(hwnd, 35, ctypes.byref(color), 4)
    except Exception:
        pass


def _bind_native_drop(win):
    """Files dropped onto the window → full paths to JS (browser File objects carry no path)."""
    try:
        import json
        from webview.dom import DOMEventHandler

        def on_drop(e):
            files = ((e or {}).get("dataTransfer") or {}).get("files") or []
            paths = [f.get("pywebviewFullPath") for f in files if f.get("pywebviewFullPath")]
            if paths:
                win.evaluate_js(f"window.onNativeDrop && window.onNativeDrop({json.dumps(paths)})")
        win.dom.document.events.drop += DOMEventHandler(on_drop, True, False)
    except Exception as e:
        log.warning("Перетаскивание файлов недоступно: %s", e)


def _on_start(win):
    threading.Thread(target=_dark_titlebar, daemon=True).start()
    _bind_native_drop(win)


def _reset_ui_cache():
    """WebView2 keeps ui/*.js in its HTTP cache across launches: after an update the window would show the
    OLD interface. When any ui file changed, drop the browser cache (localStorage etc. stay)."""
    import shutil
    try:
        ui = app_root() / "ui"
        stamp = f"{APP_VERSION}:{max(int(f.stat().st_mtime) for f in ui.iterdir() if f.is_file())}"
        base = data_dir() / "webview"
        mark = base / "ui_stamp.txt"
        if mark.exists() and mark.read_text("utf-8") == stamp:
            return
        prof = base / "EBWebView" / "Default"
        for d in ("Cache", "Code Cache", "GPUCache", "Service Worker"):
            shutil.rmtree(prof / d, ignore_errors=True)
        base.mkdir(parents=True, exist_ok=True)
        mark.write_text(stamp, "utf-8")
        log.info("Интерфейс обновлён — кэш окна очищен")
    except Exception as e:
        log.warning("Не удалось очистить кэш интерфейса: %s", e)


# Chromium switches for the WebView2 window. Measured on a 199 Hz monitor: with the default frame-rate cap
# WebView2 presents only ~30 fps whenever the page changes (preview drops 30–40 video frames per 3 s, chat
# scroll stutters); --disable-frame-rate-limit gives 290 fps scroll and ~2 dropped frames. Our own draw loops
# use timers, not rAF, so the uncapped rAF doesn't spin. ElasticOverscroll repeats pywebview's own switch,
# because the env variable replaces pywebview's --disable-features.
WEBVIEW_ARGS = "--disable-features=ElasticOverscroll --disable-frame-rate-limit"


_INSTANCE_MUTEX = None


def _already_running() -> bool:
    """One fClipo at a time: a second window shares the WebView2 profile, ignores the smoothness switches and lags.
    If fClipo is already open, bring that window to the front instead. Test runs with their own profile
    (FCLIPO_WV_DATA) may run side by side."""
    global _INSTANCE_MUTEX
    if os.name != "nt" or os.environ.get("FCLIPO_WV_DATA"):
        return False
    import ctypes
    k32, u32 = ctypes.windll.kernel32, ctypes.windll.user32
    _INSTANCE_MUTEX = k32.CreateMutexW(None, False, "Local\\fClipo_single_instance")
    if k32.GetLastError() != 183:  # ERROR_ALREADY_EXISTS
        return False
    hwnd = u32.FindWindowW(None, APP_NAME)
    if hwnd:
        u32.ShowWindow(hwnd, 9)  # SW_RESTORE
        u32.SetForegroundWindow(hwnd)
    log.info("fClipo уже открыт — показываю его окно")
    return True


def main():
    if _already_running():
        return
    import webview
    _reset_ui_cache()
    # read by WebView2 when its browser process starts (a running fClipo instance keeps its old switches)
    os.environ.setdefault("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", WEBVIEW_ARGS)
    api = Api()
    index = app_root() / "ui" / "index.html"
    win = webview.create_window(APP_NAME, url=str(index), js_api=api, width=1440, height=900,
                                min_size=(1000, 640), background_color="#0A0A0A", text_select=False,
                                frameless=False, easy_drag=False)
    api._window = win
    log.info("%s %s запущен, медиа-сервер :%s", APP_NAME, APP_VERSION, MEDIA_PORT)
    debug = "--debug" in sys.argv
    gui = "edgechromium" if os.name == "nt" else None
    webview.start(_on_start, (win,), gui=gui, debug=debug, private_mode=False, http_server=True,
                  storage_path=os.environ.get("FCLIPO_WV_DATA") or str(data_dir() / "webview"))


if __name__ == "__main__":
    main()
