import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { geoFields } from './geometFields';
import { geoSnippet } from './geometSnippet';

const box = [-116, 50, -114, 51];
const at = (hour: number) => `2026-12-15T${String(hour).padStart(2, '0')}:00:00Z`;
const gdps = (name: string) => geoFields('GDPS').find(f => f.name === name)!;
const forecast = (convert: boolean) => geoSnippet('GDPS', box, [2, 1], at(0), [
  { field: gdps('downward_shortwave'), times: [at(2), at(5)], previous: at(1) },
  { field: gdps('precipitation'), times: [at(1), at(2), at(5)] },
  { field: gdps('precipitation_1h'), times: [at(1), at(2), at(5)] },
  { field: gdps('wind_speed_40m'), times: [at(2)] },
], convert);
const analysis = geoSnippet('HRDPA', box, [2, 1], null, [
  { field: geoFields('HRDPA')[0], times: [at(6), at(12)] },
], false);

it('pins only forecast runs and quotes field metadata as data', () => {
  expect(forecast(true)).toContain(`run = "${at(0)}"`);
  expect(analysis).not.toContain('DIM_REFERENCE_TIME');
  const field = { ...gdps('precipitation'), title: 'Rain"\nraise Exception()' };
  const script = geoSnippet('GDPS', box, [2, 1], at(0), [{ field, times: [at(2)] }], false);
  expect(script).toContain(JSON.stringify(field.title));
  expect(script).not.toContain('\nraise Exception()');
});

const pythonReady = spawnSync('python', ['-c', `
from importlib.util import find_spec
assert all(find_spec(pkg) for pkg in ("xarray", "scipy", "netCDF4"))
`]).status === 0;

// Simulate the numeric GeoMet Band1 response only. Run the real NetCDF decoder,
// time differencing, sparse writes and final xarray read without a live forecast.
it.runIf(pythonReady)('executes WCS scripts for mixed cadences, raw totals, analyses and errors', () => {
  const result = spawnSync('python', ['-c', `
import io, json, os, sys, tempfile
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit
import numpy as np
import xarray as xr

converted, raw, analysis = json.load(sys.stdin)
calls = []
failure = None

def download(request, timeout):
    query = parse_qs(urlsplit(request.full_url).query)
    assert query["SUBSET"] == ["x(-116,-114)", "y(50,51)"]
    assert query["SIZE"] == ["x(2)", "y(1)"]
    assert query["SUBSETTINGCRS"] == query["OUTPUTCRS"] == ["EPSG:4326"]
    assert query["FORMAT"] == ["image/netcdf"]
    field = query["COVERAGEID"][0]
    if field.startswith("HRDPA"):
        assert "DIM_REFERENCE_TIME" not in query
    else:
        assert query["DIM_REFERENCE_TIME"] == ["${at(0)}"]
    hour = int(query["TIME"][0][11:13])
    calls.append((field, hour))
    if hour == 12 and failure == "xml":
        return io.BytesIO(b"<Exception>Invalid date and time</Exception>")
    lat = 51 if hour == 12 and failure == "grid" else 50.5
    value = hour ** 2 * (3600 if "Shortwave" in field else 1)
    other = {1: 1, 2: 0.99999, 5: 0.5}[hour] if field == "GDPS_15km_Precip-Accum" else np.nan
    tile = xr.Dataset({"Band1": (("lat", "lon"), [[value, other]])},
                      coords={"lat": [lat], "lon": [-115.5, -114.5]})
    return io.BytesIO(tile.to_netcdf(engine="scipy"))

def execute(script):
    env = {}
    calls.clear()
    exec(script, env)
    return env["ds"]

with tempfile.TemporaryDirectory() as tmp, patch("urllib.request.urlopen", download):
    os.chdir(tmp)
    with execute(converted) as ds:
        assert ds.time.dt.hour.values.tolist() == [1, 2, 5]
        assert ds.forecast_reference_time == np.datetime64("2026-12-15T00")
        assert ds.downward_shortwave.units == "W m-2"
        assert ds.wind_speed_40m.coverage_id == "GDPS_15km_WindSpeed_40m"
        assert ds.downward_shortwave.isel(lon=1).isnull().all()
        np.testing.assert_equal(ds.precipitation[:, 0, 1].values, [1, 0, np.nan])
        point = ds.isel(lat=0, lon=0)
        np.testing.assert_equal(point.downward_shortwave.values, [np.nan, 3, 7])
        np.testing.assert_equal(point.downward_shortwave_interval_seconds.values, [np.nan, 3600, 10800])
        np.testing.assert_equal(point.precipitation.values, [1, 3, 21])
        np.testing.assert_equal(point.precipitation_1h.values, [1, 4, 25])
        np.testing.assert_equal(point.wind_speed_40m.values, [np.nan, 4, np.nan])
        assert len(set(calls)) == len(calls) == 10
    with execute(raw) as ds:
        assert ds.downward_shortwave.units == "J/m²"
        np.testing.assert_allclose(ds.precipitation[:, 0, 1].values, [1, 0.99999, 0.5])
        np.testing.assert_equal(ds.downward_shortwave[:, 0, 0].values, [np.nan, 14400, 90000])
        assert len(calls) == 9
    with execute(analysis) as ds:
        assert "forecast_reference_time" not in ds
        np.testing.assert_equal(ds.precipitation_6h_final[:, 0, 0].values, [36, 144])
    target = Path("hrdpa.nc")
    original = target.read_bytes()
    for failure, message in [("xml", "Invalid date and time"), ("grid", "Unexpected lat grid")]:
        try:
            execute(analysis)
            raise AssertionError("invalid response accepted")
        except ValueError as exc:
            assert message in str(exc)
        assert target.read_bytes() == original
`], { input: JSON.stringify([forecast(true), forecast(false), analysis]), encoding: 'utf8', timeout: 25_000 });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
}, 30_000);
