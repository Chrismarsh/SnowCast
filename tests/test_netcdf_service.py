"""Offline checks for the export API, single-worker queue and resource budgets."""

import io
import json
from pathlib import Path
import threading
import time
from wsgiref.util import FileWrapper

import pytest

from netcdf_service import jobs, stac
from netcdf_service.api import BASE, application
from netcdf_service.common import MAX_BODY, Invalid

REQUEST = {
    "source": "GDPS", "bounds": [-116, 51, -115.9, 51.1], "convert": False,
    "run": "2026-12-15T00:00:00Z",
    "fields": [{"id": "GDPS_15km_AirTemp_2m", "times": ["2026-12-15T01:00:00Z"], "previous": None}],
}


def call(queue, method="GET", path="", data=None, **extra):
    body = data if isinstance(data, bytes) else json.dumps(data).encode() if data else b""
    env = {"PATH_INFO": BASE + path, "REQUEST_METHOD": method, "CONTENT_LENGTH": str(len(body)),
           "CONTENT_TYPE": "application/json", "wsgi.input": io.BytesIO(body),
           "wsgi.file_wrapper": FileWrapper, **extra}
    headers = {}

    def start_response(status, pairs):
        headers.update(pairs)
        headers["status"] = int(status.split()[0])

    result = application(queue)(env, start_response)
    assert headers["Cache-Control"] == "no-store"
    if method != "HEAD" and headers["Content-Type"] in ("application/json", "application/geo+json"):
        return headers["status"], json.loads(b"".join(result))
    return headers, result


def wait(queue, job, state="ready"):
    for _ in range(500):
        status = queue.status(job["id"])
        if status["state"] == state:
            return status
        assert status["state"] != "failed", status
        time.sleep(.02)
    pytest.fail(f"Status did not reach {state}: {status}")


def test_admission(tmp_path, monkeypatch):
    assert jobs.plan(REQUEST, tmp_path) == (4, 1)
    for invalid in [None, [], dict(REQUEST, source=[]), dict(REQUEST, source="archive"),
                    dict(REQUEST, fields=REQUEST["fields"] * 2), dict(REQUEST, bounds=[1, 2, 3, 99]),
                    dict(REQUEST, bounds=[False, 0, 1, 2]), dict(REQUEST, bounds=[0, 1, float("inf"), 4]),
                    dict(REQUEST, bounds=[2, 2, 1, 4]), dict(REQUEST, code="print('hello')")]:
        with pytest.raises(Invalid):
            jobs.plan(invalid, tmp_path)
    monkeypatch.setattr(jobs.geomet, "plan", lambda _: (25 * 1024**2, 60))
    assert jobs.plan(REQUEST, tmp_path) == (25 * 1024**2, 60)
    for limit in [(25 * 1024**2 + 1, 1), (4, 61)]:
        monkeypatch.setattr(jobs.geomet, "plan", lambda _: limit)
        with pytest.raises(Invalid):
            jobs.plan(REQUEST, tmp_path)


def test_api(tmp_path):
    with jobs.Exports(tmp_path, tmp_path / "spool") as queue:
        assert call(queue) == (200, {"enabled": True})
        assert call(queue, "POST", data=b"{")[0] == 400
        assert call(queue, "POST", data=b"a" * (MAX_BODY + 1))[0] == 400
        assert call(queue, "POST", data=REQUEST, HTTP_SEC_FETCH_SITE="cross-site")[0] == 403
        assert call(queue, "POST", data=REQUEST, CONTENT_TYPE="text/plain")[0] == 415
        assert call(queue, "DELETE")[0] == 405
        assert call(queue, path="/../file")[0] == 404
        assert call(queue, path="/" + "a" * 32 + "/file")[0] == 404
        assert call(queue, "POST", data=dict(REQUEST, href="file:///etc/passwd"))[0] == 400
    assert call(queue)[0] == 503


def test_stac_route_is_read_only_and_does_not_start_exports(tmp_path, monkeypatch):
    def document(root, path):
        assert root == tmp_path
        if path == "catalog.json":
            return {"type": "Catalog", "id": "snowcast"}
        if path == "test-swe/item.json":
            return {"type": "Feature"}
        if path == "invalid.json":
            raise ValueError("private server error")
        return None

    monkeypatch.setattr(stac, "document", document)
    with jobs.Exports(tmp_path, tmp_path / "spool") as queue:
        url = "/stac/catalog.json"
        status, catalog = call(queue, path=url)
        assert status == 200 and catalog["type"] == "Catalog"
        headers, body = call(queue, "HEAD", url)
        assert headers["status"] == 200 and int(headers["Content-Length"]) == len(json.dumps(catalog))
        assert not list(body)
        assert call(queue, path="/stac/test-swe/item.json") == (200, {"type": "Feature"})
        assert call(queue, "POST", url, REQUEST)[0] == 405
        assert call(queue, path="/stac/gone.json")[0] == 404
        assert call(queue, path="/stac/invalid.json") == (503, {"error": "SnowCast catalog is temporarily unavailable."})
        assert not queue.jobs


def test_fifo_and_expiry(tmp_path, monkeypatch):
    release = threading.Event()
    started = []

    def work(job, request, path):
        started.append(job.id)
        assert release.wait(timeout=5)
        path.write_bytes(b"sample")
        job.done = job.total

    spool = tmp_path / "spool"
    with jobs.Exports(tmp_path, spool) as queue:
        monkeypatch.setattr(queue, "_execute", work)
        created, active = call(queue, "POST", data=REQUEST)
        assert created == 202
        wait(queue, active, "running")
        url = "/" + active["id"] + "/file"
        assert call(queue, path=url)[0] == 400
        waiting = [queue.submit(REQUEST) for _ in range(5)]
        assert [j["position"] for j in waiting] == [1, 2, 3, 4, 5]
        assert call(queue, "POST", data=REQUEST)[0] == 429
        assert started == [active["id"]]
        release.set()
        wait(queue, waiting[-1])
        assert started == [j["id"] for j in [active, *waiting]]
        assert call(queue, path="/" + active["id"])[1]["done"] == 1

        headers, transfer = call(queue, path=url)
        assert headers["Content-Disposition"] == 'attachment; filename="gdps.nc"'
        assert call(queue, path=url)[0] == 429
        with queue.condition:
            completed = queue.jobs[active["id"]]
            left = completed.expires - time.monotonic()
            assert 895 < left <= 900
            completed.expires = time.monotonic() - 1
            queue._expire()
            assert queue._remaining() == 100 * 1024**2 - 36
        assert call(queue, path=url)[0] == 404
        assert b"".join(transfer) == b"sample"
        transfer.close()
        with queue.condition:
            queue._expire()
            assert queue._remaining() == 100 * 1024**2 - 30
        assert len(list(spool.glob("*.nc"))) == 5


def _hang(pipe, request, root, target, budget):
    target.write_bytes(b"incomplete")
    time.sleep(60)


@pytest.mark.parametrize("restriction", ["timeout", "memory"])
def test_reap_failed_worker(tmp_path, monkeypatch, restriction):
    assert jobs.TIMEOUT == 300 and jobs.MAX_MEMORY == 256 * 1024**2
    monkeypatch.setattr(jobs, "_worker", _hang)
    if restriction == "timeout":
        monkeypatch.setattr(jobs, "TIMEOUT", .5)
    else:
        monkeypatch.setattr(jobs, "MAX_MEMORY", 1)
    spool = tmp_path / "spool"
    with jobs.Exports(tmp_path, spool) as queue:
        status = wait(queue, queue.submit(REQUEST), "failed")
        assert ("timed out" if restriction == "timeout" else "memory") in status["error"]
        assert not list(spool.iterdir())
        assert queue.thread.is_alive()


def test_single_owner_quota_and_restart(tmp_path, monkeypatch):
    spool = tmp_path / "spool"
    unrelated = tmp_path / "spool" / "unrelated.nc"
    with jobs.Exports(tmp_path, spool) as queue:
        with pytest.raises(BlockingIOError):
            with jobs.Exports(tmp_path, spool):
                pytest.fail("Two supervisors shared the spool")
        unrelated.write_bytes(b"keep")
        orphan = spool / ("export-" + "a" * 32 + ".part")
        orphan.write_bytes(b"12")
        monkeypatch.setattr(jobs, "MAX_STORAGE", 5)
        assert call(queue, "POST", data=REQUEST)[0] == 429
    with jobs.Exports(tmp_path, spool):
        assert not orphan.exists() and unrelated.exists()


def test_cleanup_failure_is_charged_and_queue_survives(tmp_path, monkeypatch):
    spool = tmp_path / "spool"
    unlink = Path.unlink

    def failed_delete(path, **kw):
        if path.suffix == ".part" and path.exists():
            raise PermissionError("busy")
        unlink(path, **kw)

    def work(job, request, path):
        path.write_bytes(b"partial")
        raise Invalid("Data unavailable")

    with jobs.Exports(tmp_path, spool) as queue:
        monkeypatch.setattr(Path, "unlink", failed_delete)
        monkeypatch.setattr(queue, "_execute", work)
        for n in (1, 2):
            wait(queue, queue.submit(REQUEST), "failed")
            assert queue._remaining() == jobs.MAX_STORAGE - n * 7
