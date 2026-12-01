"""Dev-only: run the real fClipo backend over HTTP so the UI can be tested in any browser.
Usage: python tools/devserver.py [--port 8770]  →  open http://127.0.0.1:8770/index.html?dev
DEV_PICK=path1;path2 sets what the file dialogs return."""
import json
import os
import sys
import traceback
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import app  # noqa: E402

api = app.Api()
api.pick_files = lambda *a, **k: [p for p in os.environ.get("DEV_PICK", "").split(";") if p]
api.pick_folder = lambda *a, **k: os.environ.get("DEV_FOLDER", "")
api.open_path = api.reveal = api.open_url = lambda *a, **k: True


class H(SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=str(ROOT / "ui"), **k)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")  # always serve fresh ui/*.js while developing
        super().end_headers()

    def do_POST(self):
        name = self.path.split("/api/")[-1]
        args = json.loads(self.rfile.read(int(self.headers.get("Content-Length") or 0)) or b"[]")
        try:
            if name.startswith("_") or not hasattr(api, name):
                raise AttributeError(name)
            res, code = {"result": getattr(api, name)(*args)}, 200
        except Exception as e:
            traceback.print_exc()
            res, code = {"error": str(e)}, 500
        body = json.dumps(res, ensure_ascii=False, default=str).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


if __name__ == "__main__":
    port = int(sys.argv[sys.argv.index("--port") + 1]) if "--port" in sys.argv else 8770
    print(f"http://127.0.0.1:{port}/index.html?dev")
    ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
