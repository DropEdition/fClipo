"""Font registry for subtitles / text: bundled (ui/fonts), Windows system fonts and user-imported fonts.

Render never relies on fontconfig: the chosen font file is copied into the render's own `fonts` folder
and passed to libass via fontsdir, so a font can't silently "disappear" from the video."""
import os
import shutil
import struct
from pathlib import Path

from .util import app_root, data_dir, log, new_id, safe_name

FONT_EXT = (".ttf", ".otf", ".ttc")
DEFAULT = "Montserrat"

# display name → candidate files in the Windows font folder (bold weight preferred: subtitles are bold)
SYSTEM = {
    "Arial": ["arialbd.ttf", "arial.ttf"],
    "Arial Black": ["ariblk.ttf"],
    "Impact": ["impact.ttf"],
    "Segoe UI Black": ["seguibl.ttf"],
    "Segoe UI": ["segoeuib.ttf", "segoeui.ttf"],
    "Bahnschrift": ["bahnschrift.ttf"],
    "Verdana": ["verdanab.ttf", "verdana.ttf"],
    "Tahoma": ["tahomabd.ttf", "tahoma.ttf"],
    "Trebuchet MS": ["trebucbd.ttf", "trebuc.ttf"],
    "Calibri": ["calibrib.ttf", "calibri.ttf"],
    "Franklin Gothic": ["framd.ttf"],
    "Georgia": ["georgiab.ttf", "georgia.ttf"],
    "Times New Roman": ["timesbd.ttf", "times.ttf"],
    "Cambria": ["cambriab.ttf", "cambria.ttc"],
    "Comic Sans MS": ["comicbd.ttf", "comic.ttf"],
    "Consolas": ["consolab.ttf", "consola.ttf"],
    "Segoe Print": ["segoeprb.ttf", "segoepr.ttf"],
    "Segoe Script": ["segoescb.ttf", "segoesc.ttf"],
    "Gabriola": ["Gabriola.ttf"],
    "Candara": ["Candarab.ttf", "Candara.ttf"],
}


def _read_names(path: Path) -> dict:
    """nameID → string from the font's `name` table (first face of a collection)."""
    try:
        d = path.read_bytes()
        base = 0
        if d[:4] == b"ttcf":
            base = struct.unpack(">I", d[12:16])[0]
        n = struct.unpack(">H", d[base + 4:base + 6])[0]
        for i in range(n):
            tag, _, off, _ = struct.unpack(">4sIII", d[base + 12 + 16 * i:base + 28 + 16 * i])
            if tag != b"name":
                continue
            _, cnt, so = struct.unpack(">HHH", d[off:off + 6])
            out = {}
            for j in range(cnt):
                pid, _, lid, nid, ln, o = struct.unpack(">6H", d[off + 6 + 12 * j:off + 18 + 12 * j])
                if nid not in (1, 2, 4, 16) or (nid in out and not (pid == 3 and lid == 0x409)):
                    continue  # first record wins, except the English Windows one (fonts list Japanese etc. too)
                raw = d[off + so + o:off + so + o + ln]
                try:
                    out[nid] = raw.decode("utf-16-be") if pid in (0, 3) else raw.decode("latin-1")
                except Exception:
                    pass
            return out
    except Exception as e:
        log.warning("Шрифт %s не читается: %s", path, e)
    return {}


def _win_font_dirs() -> list:
    dirs = [Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"]
    la = os.environ.get("LOCALAPPDATA")
    if la:
        dirs.append(Path(la) / "Microsoft" / "Windows" / "Fonts")
    return dirs


def custom_dir() -> Path:
    p = data_dir() / "fonts"
    p.mkdir(parents=True, exist_ok=True)
    return p


_cache = {"list": None}


def list_fonts(refresh: bool = False) -> list:
    """[{name, family, file, kind}] — `name` is what UI shows and stores, `family` goes into ASS."""
    if _cache["list"] is not None and not refresh:
        return _cache["list"]
    out, seen = [], set()

    def add(name, f: Path, kind):
        if name in seen or not f.is_file():
            return
        fam = _read_names(f).get(1) or name
        seen.add(name)
        out.append({"name": name, "family": fam, "file": str(f), "kind": kind})

    bundled = app_root() / "ui" / "fonts"
    for f in sorted(bundled.glob("*")):
        if f.suffix.lower() in FONT_EXT and not f.name.startswith("Inter-") or f.name == "Inter-Bold.otf":
            nm = _read_names(f).get(1) or f.stem
            add(nm, f, "bundled")
    for name, files in SYSTEM.items():
        for fn in files:
            hit = next((d / fn for d in _win_font_dirs() if (d / fn).is_file()), None)
            if hit:
                add(name, hit, "system")
                break
    for f in sorted(custom_dir().glob("*")):
        if f.suffix.lower() in FONT_EXT:
            names = _read_names(f)
            add(names.get(4) or names.get(1) or f.stem, f, "custom")
    _cache["list"] = out
    return out


def find(name: str) -> dict:
    fonts = list_fonts()
    return (next((f for f in fonts if f["name"] == name), None)
            or next((f for f in fonts if f["family"] == name), None)
            or next((f for f in fonts if f["name"] == DEFAULT), None)
            or (fonts[0] if fonts else None))


def prepare(names, work: Path) -> dict:
    """Copy the font files for `names` into work/fonts. Returns {requested name: ASS family}."""
    dst = Path(work) / "fonts"
    dst.mkdir(parents=True, exist_ok=True)
    fam = {}
    for nm in set([DEFAULT] + [n for n in names if n]):
        f = find(nm)
        if not f:
            fam[nm] = nm
            continue
        target = dst / (safe_name(Path(f["file"]).stem, 40) + Path(f["file"]).suffix.lower())
        if not target.exists():
            try:
                shutil.copyfile(f["file"], target)
            except OSError as e:
                log.warning("Не удалось скопировать шрифт %s: %s", f["file"], e)
        fam[nm] = f["family"]
    return fam


def import_font(src: str = None, name: str = None, data: bytes = None) -> dict:
    ext = Path(name or src).suffix.lower()
    if ext not in FONT_EXT:
        raise ValueError("Нужен файл шрифта .ttf или .otf")
    dest = custom_dir() / f"{safe_name(Path(name or src).stem, 40)}_{new_id()[:4]}{ext}"
    if data is not None:
        dest.write_bytes(data)
    else:
        shutil.copyfile(src, dest)
    if not _read_names(dest):
        dest.unlink(missing_ok=True)
        raise ValueError("Файл не похож на шрифт")
    list_fonts(refresh=True)
    return next((f for f in list_fonts() if f["file"] == str(dest)), {})


def delete_font(path: str) -> bool:
    p = Path(path).resolve()
    if custom_dir().resolve() in p.parents and p.exists():
        p.unlink()
        list_fonts(refresh=True)
    return True
