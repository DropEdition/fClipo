"""FFmpeg discovery, probing, GPU encoder detection and progress-aware execution."""
import json
import os
import re
import shutil
import subprocess
import threading
from pathlib import Path

from .util import app_root, exe_dir, load_settings, log

NO_WINDOW = 0x08000000 if os.name == "nt" else 0


class Cancelled(Exception):
    pass


class FFError(RuntimeError):
    pass


def _exe(name: str) -> str:
    return name + ".exe" if os.name == "nt" else name


def find_tool(name: str = "ffmpeg") -> str:
    s = load_settings()
    custom = s.get("ffmpeg_path") or ""
    cands = []
    if custom:
        p = Path(custom)
        cands.append(p.parent / _exe(name) if p.is_file() else p / _exe(name))
    cands += [exe_dir() / "bin" / _exe(name), app_root() / "bin" / _exe(name)]
    for c in cands:
        if c.is_file():
            return str(c)
    w = shutil.which(name)
    if w:
        return w
    raise FFError(f"{name} не найден. Положите {_exe(name)} в папку bin рядом с fClipo или укажите путь в Настройках.")


def popen(args, **kw):
    kw.setdefault("stdin", subprocess.DEVNULL)
    if os.name == "nt":
        kw["creationflags"] = kw.get("creationflags", 0) | NO_WINDOW
    return subprocess.Popen(args, **kw)


def run(args, timeout=None, check=True) -> subprocess.CompletedProcess:
    kw = {"capture_output": True, "timeout": timeout, "stdin": subprocess.DEVNULL}
    if os.name == "nt":
        kw["creationflags"] = NO_WINDOW
    r = subprocess.run(args, **kw)
    if check and r.returncode != 0:
        raise FFError(r.stderr.decode("utf-8", "replace")[-1500:])
    return r


def probe(path: str) -> dict:
    r = run([find_tool("ffprobe"), "-v", "error", "-print_format", "json",
             "-show_format", "-show_streams", str(path)], timeout=60)
    d = json.loads(r.stdout.decode("utf-8", "replace"))
    v = next((s for s in d.get("streams", []) if s.get("codec_type") == "video"
              and s.get("disposition", {}).get("attached_pic", 0) == 0), None)
    a = next((s for s in d.get("streams", []) if s.get("codec_type") == "audio"), None)
    dur = float(d.get("format", {}).get("duration") or (v or {}).get("duration") or 0)
    fps = 30.0
    if v and v.get("avg_frame_rate", "0/0") != "0/0":
        n, dd = v["avg_frame_rate"].split("/")
        fps = float(n) / float(dd) if float(dd) else 30.0
    return {
        "duration": dur,
        "width": int(v["width"]) if v else 0,
        "height": int(v["height"]) if v else 0,
        "fps": round(fps, 3),
        "has_video": v is not None,
        "has_audio": a is not None,
        "vcodec": (v or {}).get("codec_name"),
        "acodec": (a or {}).get("codec_name"),
        "size": int(d.get("format", {}).get("size") or 0),
    }


# ---------------------------------------------------------------- encoders

_enc_cache = {}
ENCODERS = {
    "nvenc": ("h264_nvenc", "NVIDIA NVENC"),
    "amf": ("h264_amf", "AMD AMF"),
    "qsv": ("h264_qsv", "Intel QuickSync"),
    "cpu": ("libx264", "CPU (x264)"),
}


ENC_REASON = {}  # encoder key → human reason why it is unavailable


def _test_encoder(codec: str) -> bool:
    try:
        r = run([find_tool(), "-hide_banner", "-loglevel", "warning", "-f", "lavfi", "-i",
                 "color=black:s=256x256:d=0.2", "-pix_fmt", "yuv420p", "-c:v", codec, "-f", "null", "-"],
                timeout=25, check=False)
        err = r.stderr.decode("utf-8", "replace")
        m = re.search(r"minimum required Nvidia driver for nvenc is ([\d.]+)", err)
        if m:
            ENC_REASON["nvenc"] = f"Драйвер NVIDIA устарел — для рендера на видеокарте нужен {m.group(1).split('.')[0]} или новее"
        elif r.returncode != 0 and "nvenc" in codec:
            ENC_REASON["nvenc"] = "NVENC не отвечает — обновите драйвер NVIDIA"
        return r.returncode == 0
    except Exception:
        return False


def available_encoders() -> dict:
    if not _enc_cache:
        for key, (codec, _) in ENCODERS.items():
            _enc_cache[key] = True if key == "cpu" else _test_encoder(codec)
        log.info("Кодировщики: %s", {k: v for k, v in _enc_cache.items()})
    return dict(_enc_cache)


def pick_encoder(pref: str = "auto") -> str:
    av = available_encoders()
    if pref != "auto" and av.get(pref):
        return pref
    for k in ("nvenc", "amf", "qsv", "cpu"):
        if av.get(k):
            return k
    return "cpu"


def encoder_args(key: str, quality: str = "high") -> list:
    q = {"fast": 0, "balanced": 1, "high": 2}.get(quality, 2)
    if key == "nvenc":
        return ["-c:v", "h264_nvenc", "-preset", ["p2", "p4", "p6"][q], "-rc", "vbr",
                "-cq", ["27", "23", "19"][q], "-b:v", "0", "-pix_fmt", "yuv420p"]
    if key == "amf":
        return ["-c:v", "h264_amf", "-quality", ["speed", "balanced", "quality"][q],
                "-rc", "cqp", "-qp_i", ["26", "22", "19"][q], "-qp_p", ["28", "24", "21"][q],
                "-pix_fmt", "yuv420p"]
    if key == "qsv":
        return ["-c:v", "h264_qsv", "-preset", ["veryfast", "medium", "slow"][q],
                "-global_quality", ["27", "23", "20"][q], "-pix_fmt", "nv12"]
    return ["-c:v", "libx264", "-preset", ["veryfast", "fast", "medium"][q],
            "-crf", ["24", "21", "18"][q], "-pix_fmt", "yuv420p"]


# ---------------------------------------------------------------- progress runner

_TIME_RE = re.compile(r"out_time_(?:us|ms)=(\d+)")


def run_with_progress(args, duration: float, on_progress=None, cancel: threading.Event = None,
                      cwd=None) -> None:
    """Run ffmpeg with -progress pipe:1 and report fraction 0..1."""
    ff = find_tool()
    full = [ff, "-hide_banner", "-y", "-nostats", "-progress", "pipe:1", "-loglevel", "error"] + args
    log.info("ffmpeg %s", " ".join(f'"{a}"' if " " in a else a for a in args)[:2000])
    p = popen(full, stdout=subprocess.PIPE, stderr=subprocess.PIPE, cwd=cwd)
    err_chunks = []

    def _drain():
        for line in iter(p.stderr.readline, b""):
            err_chunks.append(line.decode("utf-8", "replace"))
            if len(err_chunks) > 200:
                del err_chunks[:100]

    t = threading.Thread(target=_drain, daemon=True)
    t.start()
    for raw in iter(p.stdout.readline, b""):
        if cancel is not None and cancel.is_set():
            p.kill()
            p.wait()
            raise Cancelled()
        m = _TIME_RE.search(raw.decode("utf-8", "replace"))
        if m and on_progress and duration > 0:
            on_progress(min(1.0, int(m.group(1)) / 1e6 / duration))
    p.wait()
    t.join(timeout=2)
    if cancel is not None and cancel.is_set():
        raise Cancelled()
    if p.returncode != 0:
        msg = "".join(err_chunks)[-1800:]
        log.error("ffmpeg error: %s", msg)
        raise FFError(msg or f"ffmpeg завершился с кодом {p.returncode}")


def extract_frame(src: str, t: float, out: str, width: int = 640) -> str:
    run([find_tool(), "-hide_banner", "-loglevel", "error", "-y", "-ss", f"{max(0, t):.3f}",
         "-i", str(src), "-frames:v", "1", "-vf", f"scale={width}:-2", "-q:v", "3", str(out)],
        timeout=60)
    return out


def esc_filter_path(p: str) -> str:
    """Escape a path for use inside a filtergraph option value."""
    p = str(p).replace("\\", "/")
    return p.replace(":", "\\:").replace("'", "\\'")
