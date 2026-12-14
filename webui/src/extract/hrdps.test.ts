import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { hrdpsDates, hrdpsOutline, hrdpsSnippet, hrdpsVariables } from './hrdps';

it('reserves one day of retention for the previous 18Z run and buffers late publication', () => {
  expect(hrdpsDates(new Date('2028-03-01T01:59:59Z'))).toEqual({ min: '2028-02-02', max: '2028-02-28' });
  expect(hrdpsDates(new Date('2028-03-01T02:00:00Z'))).toEqual({ min: '2028-02-02', max: '2028-02-29' });
});

it('traces the curved edge of the rotated grid through the GRIB2 corner centres', () => {
  expect(hrdpsOutline[0]).toEqual(hrdpsOutline.at(-1));
  const corners = [[-133.62952, 39.626032], [-66.966424, 27.284598], [-40.70856, 47.876456], [-152.730672, 66.56854]];
  for (const [lon, lat] of corners) {
    expect(hrdpsOutline.some(([x, y]) => Math.hypot(x - lon, y - lat) < 0.00002)).toBe(true);
  }
  expect(Math.max(...hrdpsOutline.map(p => p[1]))).toBeCloseTo(70.61148, 2);
});

const pythonReady = spawnSync('python', ['-c', `
from importlib.util import find_spec
assert all(find_spec(pkg) for pkg in ("xarray", "netCDF4"))
`]).status === 0;

// Replace the network and GRIB decoder only. Exercise the generated code's
// real time selection, rotated-grid mask and multi-variable NetCDF writer.
it.runIf(pythonReady)('selects each UTC hour once, including midnight over New Year', () => {
  const ids = hrdpsVariables.filter(v => ['TMP_AGL-2m', 'UGRD_AGL-10m', 'APCP-Accum1h_Sfc', 'DLWRF_Sfc'].includes(v.id)).map(v => v.id);
  const code = hrdpsSnippet(ids, [-116, 50, -115, 51], '2026-01-01', '2026-01-01');
  const result = spawnSync('python', ['-c', `
import os, sys, tempfile
from unittest.mock import patch
import numpy as np
import xarray as xr

def decode(*args, **kwargs):
    hour = (download.call_count - 1) // 4
    return xr.DataArray(np.full((2, 3), hour, dtype="f4"), dims=("y", "x"), coords={
        "latitude": (("y", "x"), [[50, 49, 48], [51, 50, 49]]),
        "longitude": (("y", "x"), [[244, 245, 246], [244, 245, 246]]),
        "valid_time": np.datetime64("2026-01-01T00") + np.timedelta64(hour, "h"),
    }, attrs={"GRIB_uvRelativeToGrid": 1, "units": "K", "long_name": "Air temperature"})

with tempfile.TemporaryDirectory() as root, patch("urllib.request.urlopen") as download, patch.object(xr, "open_dataarray", decode):
    os.chdir(root)
    download.return_value.__enter__.return_value.read.return_value = b""
    exec(sys.stdin.read())
    urls = [call.args[0] for call in download.call_args_list]
    assert len(set(urls)) == len(urls) == 96
    assert urls[0] == "https://dd.weather.gc.ca/20251231/WXO-DD/model_hrdps/continental/2.5km/18/006/20251231T18Z_MSC_HRDPS_TMP_AGL-2m_RLatLon0.0225_PT006H.grib2"
    assert urls[-1].endswith("/18/005/20260101T18Z_MSC_HRDPS_DLWRF_Sfc_RLatLon0.0225_PT005H.grib2")
    assert ds.sizes == {"time": 24, "y": 2, "x": 2}
    assert ds.ugrd_agl_10m.GRIB_uvRelativeToGrid == 1
    assert "forecast_reference_time" in ds.dlwrf_sfc.comment
    assert ds.apcp_accum1h_sfc.units == "kg m-2" and ds.tmp_agl_2m.units == "K"
    np.testing.assert_equal(ds.tmp_agl_2m[-1].values, [[23, np.nan], [23, 23]])
    np.testing.assert_equal(ds.longitude.values, [[-116, -115], [-116, -115]])
    assert ds.time.timezone == "UTC" and ds.time.dt.hour.values.tolist() == list(range(24))
    assert ds.forecast_reference_time[0].values == np.datetime64("2025-12-31T18")
    ds.close()
`], { input: code, encoding: 'utf8', timeout: 25_000 });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
}, 30_000);
