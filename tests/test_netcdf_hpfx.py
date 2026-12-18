"""HPFX metadata requests never download files or enqueue exports."""

from email.message import Message
from io import BytesIO
from types import SimpleNamespace
from urllib.error import HTTPError

import pytest

from netcdf_service import hpfx
from test_netcdf_service import call

HRDPS = "20261217/WXO-DD/model_hrdps/continental/2.5km/00/006/"
SELECTION = {"directory": HRDPS}
QUEUE = SimpleNamespace(thread=SimpleNamespace(is_alive=lambda: True))


def response(body, kind="text/html;charset=UTF-8"):
    stream = BytesIO(body)
    stream.status = 200
    stream.headers = Message()
    stream.headers["Content-Type"] = kind
    return stream


def test_only_local_file_names_are_returned(monkeypatch):
    def fetch(request, timeout):
        assert request.full_url == "https://hpfx.collab.science.gc.ca/" + HRDPS
        assert request.get_method() == "GET" and 0 < timeout <= 12
        return response(b'''
            <a href="../">Parent</a><a href="https://other.example/x.nc">remote</a>
            <a href="file.tif?token=abc">query</a><a href="dir/a.nc">nested</a>
            <a href="z+.grib2">z...</a><a href="z+.grib2">duplicate</a>
            <a href="a.json">json</a><a href="a.geojson">geojson</a><a href="a.nc">grid</a>
            <a href="a.shp">shape</a><a href="a.shx">sidecar</a><a href="a.tif">raster</a>
            <a href="a.xml">summary</a>
        ''')

    def opener(handler):
        assert handler().redirect_request() is None
        return SimpleNamespace(open=fetch)

    monkeypatch.setattr(hpfx, "build_opener", opener)
    assert call(QUEUE, "POST", "/hpfx", SELECTION) == (
        200, {"files": ["a.geojson", "a.json", "a.nc", "a.shp", "a.tif", "a.xml", "z+.grib2"]})


def test_only_supported_directories_and_same_origin_json(monkeypatch):
    monkeypatch.setattr(hpfx, "build_opener", lambda *_: pytest.fail("Unexpected remote request"))
    assert call(QUEUE, "GET", "/hpfx")[0] == 405
    assert call(QUEUE, "POST", "/hpfx", SELECTION, HTTP_SEC_FETCH_SITE="cross-site")[0] == 403
    assert call(QUEUE, "POST", "/hpfx", SELECTION, CONTENT_TYPE="text/plain")[0] == 415
    for path in (None, [], "../", "https://hpfx.collab.science.gc.ca/" + HRDPS,
                 HRDPS.replace("20261217", "20260230"), HRDPS.replace("model_hrdps", "model_unknown"),
                 HRDPS.replace("/00/", "/24/"), HRDPS + "../../", HRDPS + "a.tif", HRDPS + "?q=1",
                 "today/climate/../", "today/climate/%2e%2e/", "today/~chm003/"):
        assert call(QUEUE, "POST", "/hpfx", {"directory": path})[0] == 400
    assert call(QUEUE, "POST", "/hpfx", {**SELECTION, "url": "https://other.example"})[0] == 400
    with hpfx._slot:
        assert call(QUEUE, "POST", "/hpfx", SELECTION)[0] == 429


def test_archive_families():
    for directory in ("20261217/WXO-DD/ensemble/geps/grib2/raw/00/006/",
                      "20261217/WXO-DD/observations/xml/AB/hourly/",
                      "20261217/WXO-DD/analysis/precip/hrdpa_watershed/shapefile/24/",
                      "20261217/WXO-DD/air_quality/aqhi/pnr/forecast/realtime/json/",
                      "today/reanalysis_casr/casr-land/v3.2/post-processing/watersheds/nhn/area11/",
                      "today/model_cansips/100km/forecast/2026/12/",
                      "today/climate/candcsu6/10km/scenarios/ssp245/",
                      "today/climate/cangrd/geotiff/historical/annual/anomaly/"):
        assert hpfx._allowed(directory)


def test_remote_failures_and_limits_release_the_slot(monkeypatch):
    def fetch(*args, **kwargs):
        if isinstance(result, Exception):
            raise result
        return result

    monkeypatch.setattr(hpfx, "build_opener", lambda *_: SimpleNamespace(open=fetch))
    monkeypatch.setattr(hpfx, "_MAX_FILES", 1)
    for result, status in [
        (HTTPError("", 404, "", {}, None), 404), (HTTPError("", 302, "", {}, None), 502),
        (TimeoutError(), 502), (response(b"data", "image/tiff"), 502),
        (response(b"x" * (hpfx._MAX_HTML + 1)), 502), (response(b'href="a.nc" href="b.nc"'), 502),
        (response(b"<html></html>"), 200),
    ]:
        assert call(QUEUE, "POST", "/hpfx", SELECTION)[0] == status
