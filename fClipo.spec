# PyInstaller spec for fClipo (one-folder build, windowed)
# Build:  pyinstaller fClipo.spec --noconfirm
import os
from PyInstaller.utils.hooks import collect_all, collect_data_files, collect_dynamic_libs, collect_submodules

datas = [("ui", "ui"), ("assets", "assets")]
if os.path.isdir("bin"):
    datas.append(("bin", "bin"))
binaries = []
hidden = ["webview", "clr_loader", "pythonnet"]

for pkg in ("webview", "yt_dlp", "faster_whisper", "ctranslate2", "av", "tokenizers", "onnxruntime", "curl_cffi", "cv2"):
    try:
        d, b, h = collect_all(pkg)
        datas += d
        binaries += b
        hidden += h
    except Exception as e:
        print("skip", pkg, e)

# Optional CUDA runtime from pip packages nvidia-cublas-cu12 / nvidia-cudnn-cu12
try:
    import nvidia  # noqa
    for root in nvidia.__path__:
        for sub in os.listdir(root):
            b = os.path.join(root, sub, "bin")
            if os.path.isdir(b):
                for f in os.listdir(b):
                    if f.lower().endswith(".dll"):
                        binaries.append((os.path.join(b, f), os.path.join("nvidia", sub, "bin")))
except Exception:
    pass

a = Analysis(
    ["app.py"],
    pathex=["."],
    binaries=binaries,
    datas=datas,
    hiddenimports=hidden,
    excludes=["tkinter", "matplotlib", "PyQt5", "PyQt6", "PySide6", "IPython", "pytest"],
    noarchive=False,
)
pyz = PYZ(a.pure)
exe = EXE(
    pyz, a.scripts, [],
    exclude_binaries=True,
    name="fClipo",
    icon="assets/fClipo.ico",
    console=False,
    disable_windowed_traceback=False,
    version="version_info.txt",
)
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name="fClipo")
