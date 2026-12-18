"""One bounded FIFO for a single Apache host. Only the child loads raster libraries."""

import fcntl
import logging
import math
import multiprocessing
import os
import re
import resource
import secrets
import threading
import time
from collections import deque
from dataclasses import dataclass
from pathlib import Path

from . import cogs, geomet
from .common import (EXPIRY, MAX_BYTES, MAX_MEMORY, MAX_QUEUED, MAX_STORAGE,
                     MAX_WCS, TIMEOUT, Invalid)

log = logging.getLogger(__name__)
FILENAMES = {"snowcast": "snowcast.nc", "HRDPS": "hrdps_geomet.nc", "GDPS": "gdps.nc",
             "CAPS": "caps.nc", "HRDPA": "hrdpa.nc"}
FULL = "Temporary storage is full. Try again later or download a Python or R script."
FAILED = "Export failed. Try a smaller request or use a Python or R script."
EXPORT_FILE = re.compile(r"export-[0-9a-f]{32}\.(part|nc)")


class Busy(Exception):
    """The service is at capacity."""


def plan(request, root):
    """Independent server-side admission check. No URLs, code or grid sizes from clients."""
    if not isinstance(request, dict):
        raise Invalid("Expected a selection.")
    source = request.get("source")
    if not isinstance(source, str) or source not in FILENAMES:
        raise Invalid("Unsupported data source.")
    keys = {"source", "fields", "bounds"} | ({"project"} if source == "snowcast" else {"run", "convert"})
    if request.keys() != keys:
        raise Invalid("Unexpected or missing selection parameters.")
    box = request["bounds"]
    if (not isinstance(box, list) or len(box) != 4
            or not all(type(n) in (int, float) and -180 <= n <= 180 and math.isfinite(n) for n in box)
            or not (box[0] < box[2] and -85 <= box[1] < box[3] <= 85)):
        raise Invalid("Invalid geographic bounds.")
    fields = request["fields"]
    if (not isinstance(fields, list) or not 1 <= len(fields) <= MAX_WCS
            or not all(isinstance(f, dict) and isinstance(f.get("id"), str) for f in fields)
            or len({f["id"] for f in fields}) != len(fields)):
        raise Invalid("Select distinct variables.")
    if source == "snowcast":
        size, total = cogs.plan(request, root)
    else:
        size, total = geomet.plan(request)
        if total > MAX_WCS:
            raise Invalid("This selection exceeds 60 GeoMet requests. Use a Python or R script.")
    if not 0 < size <= MAX_BYTES:
        raise Invalid("This selection exceeds 25 MiB uncompressed. Use a Python or R script.")
    return size, total


def _worker(pipe, request, root, target, budget):
    """Run in a fresh interpreter so native caches cannot accumulate between jobs."""
    # Only one file is created. Enforce the remaining quota even inside HDF5.
    resource.setrlimit(resource.RLIMIT_FSIZE, (budget, budget))

    def advance():
        pipe.send(None)

    try:
        if request["source"] == "snowcast":
            cogs.write(request, root, target, advance)
        else:
            geomet.write(request, target, advance)
    except Invalid as exc:
        pipe.send(str(exc))
    except Exception:
        log.exception("Export worker failed")
        pipe.send(FAILED)
    finally:
        pipe.close()


def _over_memory(pid):
    # Also catch a worker over the budget during local development without systemd.
    # The deployment unit enforces a hard cgroup limit on the entire service.
    try:
        with open(f"/proc/{pid}/status") as status:
            return any(int(line.split()[1]) * 1024 > MAX_MEMORY
                       for line in status if line.startswith("VmHWM:"))
    except (FileNotFoundError, ProcessLookupError):
        return False


@dataclass
class Job:
    id: str
    filename: str
    total: int
    size: int
    state: str = "queued"
    done: int = 0
    error: str = ""
    expires: float = 0


class Exports:
    """One supervisor owns the spool, the active request and five waiting slots."""

    def __init__(self, root: Path, spool: Path):
        self.root = root.resolve(strict=True)
        self.spool = spool.resolve()
        self.jobs = {}
        self.pending = deque()
        self.reader = None
        self.condition = threading.Condition()
        self.admission = threading.Lock()
        self.stopping = threading.Event()
        self.thread = threading.Thread(target=self._run, daemon=True, name="export-queue")

    def __enter__(self):
        self.spool.mkdir(mode=0o700, parents=True, exist_ok=True)
        self.lock = os.open(self.spool, os.O_DIRECTORY | os.O_RDONLY)
        try:
            fcntl.flock(self.lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            # Requests are ephemeral. Clear only this service's orphaned files.
            for p in self.spool.iterdir():
                if EXPORT_FILE.fullmatch(p.name):
                    p.unlink()
            self.thread.start()
        except BaseException:
            os.close(self.lock)
            raise
        return self

    def __exit__(self, *_):
        with self.condition:
            self.stopping.set()
            self.condition.notify_all()
        self.thread.join()
        os.close(self.lock)

    def _path(self, job):
        return self.spool / f"export-{job.id}.nc"

    @staticmethod
    def _remove(path):
        try:
            path.unlink(missing_ok=True)
        except OSError:
            # Count the bytes until a later cleanup succeeds.
            log.exception("Could not remove temporary export")
            return False
        return True

    def _expire(self):
        now = time.monotonic()
        for key, job in list(self.jobs.items()):
            if job.expires and now >= job.expires:
                path = self._path(job)
                # An already open transfer can finish. Continue charging its bytes.
                if self.reader and not self.reader.closed and self.reader.name == str(path):
                    continue
                if self._remove(path) and self._remove(path.with_suffix(".part")):
                    del self.jobs[key]

    def _remaining(self):
        # Include unexpired downloads and partial files after a cleanup failure.
        used = 0
        for path in self.spool.iterdir():
            if EXPORT_FILE.fullmatch(path.name):
                try:
                    used += path.stat().st_size
                except FileNotFoundError:
                    pass  # Renamed or removed while validating a queued selection.
        return MAX_STORAGE - used

    def _capacity(self):
        if len(self.pending) >= 1 + MAX_QUEUED:
            raise Busy("The export queue is full. Try again later or use a Python or R script.")

    def submit(self, request):
        # Serialize catalogue parsing on the 1 GiB host without delaying status reads.
        with self.admission:
            with self.condition:
                self._capacity()
            size, total = plan(request, self.root)
            with self.condition:
                self._expire()
                if self._remaining() < size:
                    raise Busy(FULL)
                job = Job(secrets.token_hex(16), FILENAMES[request["source"]], total, size)
                self.jobs[job.id] = job
                self.pending.append((job, request))
                self.condition.notify()
                return self.status(job.id)

    def _lookup(self, key):
        job = self.jobs.get(key)
        if (job is None or (job.expires and time.monotonic() >= job.expires)
                or (job.state == "ready" and not self._path(job).is_file())):
            raise KeyError(key)
        return job

    def status(self, key):
        with self.condition:
            job = self._lookup(key)
            result = dict(id=key, state=job.state, done=job.done, total=job.total)
            if job.state == "queued":
                waiting = (j for j, _ in self.pending if j.state == "queued")
                result["position"] = next(i for i, j in enumerate(waiting, 1) if j is job)
            if job.error:
                result["error"] = job.error
            return result

    def download(self, key):
        with self.condition:
            job = self._lookup(key)
            if job.state != "ready":
                raise Invalid("This file is not ready.")
            if self.reader and not self.reader.closed:
                raise Busy("Another file is being transferred. Please retry shortly.")
            self.reader = self._path(job).open("rb")
            return job.filename, self.reader

    def _run(self):
        while not self.stopping.is_set():
            with self.condition:
                self._expire()
                if not self.pending:
                    self.condition.wait(timeout=1)
                    continue
                # The active job stays at the head until its child has been reaped.
                job, request = self.pending[0]
                job.state = "running"
            part = self._path(job).with_suffix(".part")
            error = ""
            try:
                self._execute(job, request, part)
                part.replace(self._path(job))
            except Invalid as exc:
                error = str(exc)
            except Exception:
                log.exception("Could not finish export")
                error = FAILED
            finally:
                self._remove(part)
            with self.condition:
                self.pending.popleft()
                job.state = "failed" if error else "ready"
                job.error = error
                job.expires = time.monotonic() + EXPIRY
            del request

    def _execute(self, job, request, part):
        with self.condition:
            budget = self._remaining()
        if budget < job.size:
            raise Invalid(FULL)
        ctx = multiprocessing.get_context("spawn")
        recv, send = ctx.Pipe(duplex=False)
        process = ctx.Process(target=_worker, args=(send, request, self.root, part, budget))
        deadline = time.monotonic() + TIMEOUT
        with recv, send:
            process.start()
            send.close()
            try:
                while True:
                    if self.stopping.is_set() or time.monotonic() >= deadline:
                        raise Invalid("Export timed out. Reduce the request or use a Python or R script.")
                    if _over_memory(process.pid):
                        raise Invalid("Export exceeded the memory limit. Use a Python or R script.")
                    with self.condition:
                        self._expire()
                    if not recv.poll(0.25):
                        continue
                    try:
                        message = recv.recv()
                    except EOFError:
                        break
                    if message is not None:
                        raise Invalid(message)
                    with self.condition:
                        job.done += 1
                process.join(max(0, deadline - time.monotonic()))
                if process.exitcode != 0 or job.done != job.total or not 0 < part.stat().st_size <= budget:
                    raise Invalid(FAILED)
            finally:
                if process.is_alive():
                    process.kill()
                process.join()
                process.close()
