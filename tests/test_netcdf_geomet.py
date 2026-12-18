"""The server and browser must export the same coverage IDs, units and time windows."""
import io
import json
import shutil
import subprocess
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import netCDF4
import numpy as np
import pytest
import xarray as xr

from netcdf_service import geomet
from netcdf_service.common import Invalid, MAX_BYTES


def test_allowlist_matches_browser():
    node = shutil.which("node")
    if not node or int(subprocess.check_output([node, "-p", "process.versions.node.split('.')[0]"])) < 24:
        pytest.skip("Parity check runs with the Node 24 web build in CI")
    result = subprocess.check_output([node, "--experimental-strip-types", "--input-type=module", "-e", """
        import { geoFields } from "./webui/src/extract/geometFields.ts";
        const fields = {};
        for (const product of ['HRDPS', 'GDPS', 'CAPS', 'HRDPA']) {
            fields[product] = Object.fromEntries(geoFields(product).map(
                ({ id, name, title, unit, processing }) => [id, { name, title, unit, processing }]
            ));
        }
        console.log(JSON.stringify(fields));
    """], cwd=Path(__file__).resolve().parents[1])
    assert geomet.FIELDS == json.loads(result)


def hour(n):
    return (datetime(2026, 12, 15, tzinfo=timezone.utc) + timedelta(hours=n)).strftime("%Y-%m-%dT%H:00:00Z")


rain = "GDPS_15km_Precip-Accum"
sun = "GDPS_15km_DownwardShortwaveRadiationFlux-Accum"
analysis = "HRDPA_2.5km_Precip-Accum6h"


def forecast():
    return {
        "source": "GDPS", "bounds": [-116, 50, -115.7, 50.15], "run": hour(0), "convert": True,
        "fields": [
            {"id": rain, "times": [hour(1), hour(2), hour(5)], "previous": None},
            {"id": sun, "times": [hour(2), hour(5)], "previous": hour(1)},
            {"id": "GDPS_15km_Precip-Accum1h", "times": [hour(5)], "previous": None},
        ],
    }


def test_sparse_bytes_and_request_counts(tmp_path):
    job = forecast()
    assert geomet.plan(job) == (4 * 2 * 1 * 3 * 3, 7)
    job["fields"] = [{"id": rain, "previous": hour(1), "times": [hour(i) for i in range(2, 61)]}]
    assert geomet.plan(job) == (4 * 2 * 59, 60)
    job["fields"][0]["times"].append(hour(61))
    with pytest.raises(Invalid, match="60"):
        geomet.plan(job)
    job = dict(forecast(), bounds=[-180, -85, 180, 85])
    assert geomet.plan(job)[0] > MAX_BYTES
    with pytest.raises(Invalid, match="25 MiB"):
        geomet.write(job, tmp_path / "large.nc", lambda: None)
    assert not (tmp_path / "large.nc").exists()


@pytest.mark.parametrize("patch", [
    {"run": None}, {"convert": 1}, {"url": "https://example.invalid"},
    {"fields": [{"id": "HRDPS.CONTINENTAL_PR", "times": [hour(1)]}]},
    {"fields": [{"id": "https://example.invalid", "times": [hour(1)]}]},
    {"fields": [{"id": rain, "times": [hour(1)], "unit": "kg"}]},
    {"fields": [{"id": rain, "times": [hour(1)], "previous": hour(-1)}]},
    {"fields": [{"id": rain, "times": [hour(1)], "previous": hour(1)}]},
    {"fields": [{"id": rain, "times": [hour(3)]}]},
    {"fields": [{"id": rain, "times": []}]},
    *[{"fields": [{"id": rain, "times": values}]} for values in (
        [hour(1), hour(1)], [hour(2), hour(1)], [hour(0)], [hour(-1)],
        ["2026-13-15T01:00:00Z"], [hour(1) + "&TIME=bad"], [None],
    )],
])
def test_reject_invalid_requests(patch):
    with pytest.raises(Invalid):
        geomet.plan(dict(forecast(), **patch))


def test_rotated_domains_and_grid_sizes():
    assert geomet._inside("CAPS", [-180, 72, 180, 85])
    assert not geomet._inside("CAPS", [-125, 52, -70, 60])  # Corners inside, southern edge crosses out.
    assert geomet._inside("HRDPS", [-134, 68, -133, 69])
    assert not geomet._inside("HRDPA", [-134, 68, -133, 69])
    assert not geomet._inside("HRDPA", [-133, 28, -132, 29])
    assert geomet._size("HRDPS", [-117.7, 50.65, -115.2, 51.95]) == (70, 58)
    assert geomet._size("CAPS", [-134.8, 68.2, -132.2, 69.2]) == (35, 37)
    assert geomet._size("GDPS", [0, 0, .375, .01]) == (3, 1)


def response(query, bad_grid=False):
    coverage = query["COVERAGEID"][0]
    lead = int(query["TIME"][0][11:13])
    data = netCDF4.Dataset("fixture.nc", "w", format="NETCDF3_CLASSIC", memory=4096)
    for axis, edges, size in zip(("lon", "lat"), query["SUBSET"], query["SIZE"]):
        count = int(size[2:-1])
        start, end = map(float, edges[2:-1].split(","))
        data.createDimension(axis, count)
        values = start + (np.arange(count) + .5) * (end - start) / count
        data.createVariable(axis, "f8", (axis,))[:] = values + int(bad_grid)
    band = data.createVariable("Band1", "f4", ("lat", "lon"), fill_value=-9999)
    band[:] = lead**2 * (3600 if coverage == sun else 1)
    if coverage == rain:
        band[0, 1] = {1: 1., 2: .99999, 5: .5}[lead]
    elif coverage == sun:
        band[0, 1] = -9999
    return io.BytesIO(data.close())


def export(monkeypatch, tmp_path, job, respond=response):
    calls, updates = [], []

    def download(self, request, timeout):
        url = urlsplit(request.full_url)
        assert (url.scheme, url.netloc, url.path) == ("https", "geo.weather.gc.ca", "/geomet")
        assert 0 < timeout <= 90
        assert any(isinstance(handler, geomet._NoRedirect) for handler in self.handlers)
        query = parse_qs(url.query)
        assert query.get("DIM_REFERENCE_TIME", [None]) == [job["run"]]
        assert query["FORMAT"] == ["image/netcdf"]
        assert query["OUTPUTCRS"] == query["SUBSETTINGCRS"] == ["EPSG:4326"]
        assert query["INTERPOLATION"] == ["NEAREST"]
        calls.append(query)
        return respond(query)

    monkeypatch.setattr("urllib.request.OpenerDirector.open", download)
    target = tmp_path / "subset.nc"
    geomet.write(job, target, lambda: updates.append(len(calls)))
    assert updates == list(range(1, geomet.plan(job)[1] + 1))
    return xr.load_dataset(target)


def test_converted_and_raw_forecasts(monkeypatch, tmp_path):
    job = forecast()
    ds = export(monkeypatch, tmp_path, job)
    assert ds.time.dt.hour.values.tolist() == [1, 2, 5]
    assert ds.forecast_reference_time == np.datetime64("2026-12-15T00")
    np.testing.assert_allclose(ds.lon, [-115.925, -115.775])
    assert ds.downward_shortwave.units == "W m-2"
    assert ds.precipitation.units == "mm"
    assert ds.precipitation.coverage_id == rain
    np.testing.assert_equal(ds.precipitation[:, 0, 0].values, [1, 3, 21])
    np.testing.assert_equal(ds.precipitation[:, 0, 1].values, [1, 0, np.nan])
    np.testing.assert_equal(ds.precipitation_1h[:, 0, 0].values, [np.nan, np.nan, 25])
    np.testing.assert_equal(ds.downward_shortwave[:, 0, 0].values, [np.nan, 3, 7])
    np.testing.assert_equal(ds.downward_shortwave_interval_seconds.values, [np.nan, 3600, 10800])
    assert ds.downward_shortwave[:, 0, 1].isnull().all()
    job["convert"] = False
    job["fields"][1]["previous"] = None
    raw = export(monkeypatch, tmp_path, job)
    assert raw.downward_shortwave.units == "J/m²"
    np.testing.assert_equal(raw.downward_shortwave[:, 0, 0].values, [np.nan, 14400, 90000])
    np.testing.assert_allclose(raw.precipitation[:, 0, 1].values, [1, .99999, .5])


def test_hrdpa_uses_absolute_times(monkeypatch, tmp_path):
    job = dict(forecast(), source="HRDPA", run=None, convert=False, bounds=[-116, 50, -115.96, 50.02],
               fields=[{"id": analysis, "times": [hour(6), hour(12)]}])
    ds = export(monkeypatch, tmp_path, job)
    assert "forecast_reference_time" not in ds
    np.testing.assert_equal(ds.precipitation_6h_final[:, 0, 0].values, [36, 144])


@pytest.mark.parametrize("bad", [
    lambda q: io.BytesIO(b"<Exception/>"), lambda q: io.BytesIO(b"CDF" + b"0" * (2 * 1024**2)),
    lambda q: response(q, bad_grid=True),
])
def test_invalid_geomet_responses(monkeypatch, tmp_path, bad):
    with pytest.raises(Invalid, match="GeoMet"):
        export(monkeypatch, tmp_path, forecast(), bad)
