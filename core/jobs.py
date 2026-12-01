"""Background job queue with per-kind concurrency limits; UI polls snapshot()."""
import threading
import time
import traceback

from .ffmpeg import Cancelled
from .util import log, new_id


class Job:
    def __init__(self, kind, title, fn, project_id=None, meta=None):
        self.id = new_id()
        self.kind = kind
        self.title = title
        self.fn = fn
        self.project_id = project_id
        self.meta = meta or {}
        self.status = "queued"
        self.progress = 0.0
        self.message = "В очереди"
        self.result = None
        self.error = None
        self.created = time.time()
        self.started = None
        self.finished = None
        self.cancel = threading.Event()

    def report(self, frac, msg=None):
        self.progress = max(0.0, min(1.0, float(frac)))
        if msg:
            self.message = msg

    def to_dict(self):
        eta = None
        if self.status == "running" and self.started and self.progress > 0.03:
            el = time.time() - self.started
            eta = el / self.progress - el
        return {"id": self.id, "kind": self.kind, "title": self.title, "status": self.status,
                "progress": round(self.progress, 4), "message": self.message, "error": self.error,
                "result": self.result, "project_id": self.project_id, "meta": self.meta,
                "eta": round(eta) if eta else None, "created": self.created}


class JobManager:
    def __init__(self, limits=None):
        self.limits = {"download": 3, "render": 1, "analyze": 1, "misc": 2}
        self.limits.update(limits or {})
        self.jobs = []
        self.lock = threading.Lock()
        self.running = {k: 0 for k in self.limits}
        self.listeners = []

    def set_limit(self, kind, n):
        self.limits[kind] = max(1, int(n))
        self._pump()

    def submit(self, kind, title, fn, project_id=None, meta=None) -> Job:
        j = Job(kind, title, fn, project_id, meta)
        with self.lock:
            self.jobs.append(j)
        self._pump()
        return j

    def _pump(self):
        with self.lock:
            for j in self.jobs:
                if j.status == "queued" and self.running.get(j.kind, 0) < self.limits.get(j.kind, 1):
                    j.status = "running"
                    j.message = "Запуск"
                    j.started = time.time()
                    self.running[j.kind] = self.running.get(j.kind, 0) + 1
                    threading.Thread(target=self._run, args=(j,), daemon=True).start()

    def _run(self, j: Job):
        try:
            j.result = j.fn(j)
            j.status = "done"
            j.progress = 1.0
            j.message = "Готово"
        except Cancelled:
            j.status = "cancelled"
            j.message = "Отменено"
        except Exception as e:
            j.status = "error"
            j.error = str(e)[:1500]
            j.message = "Ошибка"
            log.error("Задача «%s» упала: %s\n%s", j.title, e, traceback.format_exc())
        finally:
            j.finished = time.time()
            with self.lock:
                self.running[j.kind] -= 1
            for cb in self.listeners:
                try:
                    cb(j)
                except Exception:
                    log.exception("listener")
            self._pump()

    def cancel(self, job_id):
        for j in self.jobs:
            if j.id == job_id:
                j.cancel.set()
                if j.status == "queued":
                    j.status = "cancelled"
                    j.message = "Отменено"
        return True

    def clear_finished(self):
        with self.lock:
            self.jobs = [j for j in self.jobs if j.status in ("queued", "running")]

    def snapshot(self):
        with self.lock:
            return [j.to_dict() for j in self.jobs[-200:]]
