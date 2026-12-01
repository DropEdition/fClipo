"""Detect installed video cards (names, vendor, VRAM) and map them to FFmpeg hardware encoders."""
import json
import os
import subprocess

from .util import log

_cache = None


def _vendor(name: str) -> str:
    n = (name or "").lower()
    if any(k in n for k in ("nvidia", "geforce", "quadro", "rtx", "gtx", "tesla")):
        return "nvidia"
    if any(k in n for k in ("amd", "radeon", "ati ")):
        return "amd"
    if "intel" in n or "arc" in n.split():
        return "intel"
    return "other"


ENC_FOR_VENDOR = {"nvidia": "nvenc", "amd": "amf", "intel": "qsv"}


def list_gpus() -> list:
    global _cache
    if _cache is not None:
        return _cache
    gpus = []
    if os.name == "nt":
        flags = 0x08000000
        try:
            r = subprocess.run(
                ["powershell", "-NoProfile", "-Command",
                 "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,DriverVersion | ConvertTo-Json"],
                capture_output=True, timeout=20, creationflags=flags)
            data = json.loads(r.stdout.decode("utf-8", "replace") or "[]")
            if isinstance(data, dict):
                data = [data]
            for d in data:
                name = (d.get("Name") or "").strip()
                if not name or "basic display" in name.lower() or "remote" in name.lower():
                    continue
                ram = d.get("AdapterRAM") or 0
                gpus.append({"name": name, "vendor": _vendor(name),
                             "vram_gb": round(int(ram) / 1024 ** 3, 1) if ram and int(ram) > 0 else None,
                             "driver": d.get("DriverVersion")})
        except Exception as e:
            log.warning("Не удалось получить список видеокарт: %s", e)
    for g in gpus:
        g["encoder"] = ENC_FOR_VENDOR.get(g["vendor"])
    _cache = gpus
    log.info("Видеокарты: %s", [g["name"] for g in gpus])
    return gpus
