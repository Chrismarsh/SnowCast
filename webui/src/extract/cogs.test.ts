import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { cogSnippet } from './cogs';

const swe = { variable: 'swe', unit: 'mm', datetime: '2026-12-13T23:00:00Z', href: 'http://example.org/snow.tif' };
const box = [-125.499, 55.991, -125.481, 55.999];

it('quotes catalogue values as data, including Unicode, quotes and newlines', () => {
  const unit = '°C"]\nraise Exception("invalid")\n#';
  const code = cogSnippet([{ ...swe, variable: unit, unit }], box);
  expect(code).toContain(JSON.stringify(unit));
  expect(code).not.toContain('\nraise Exception');
  expect(code).toContain(swe.href);
  expect(code).toContain(swe.datetime);
});

// CI installs the snippet dependencies. A frontend-only checkout can still run npm test.
const pythonReady = spawnSync('python', ['-c', `
from importlib.util import find_spec
assert all(find_spec(pkg) for pkg in ("rioxarray", "netCDF4", "dask"))
`]).status === 0;

it.runIf(pythonReady)('reads byte ranges and writes a sparse, clipped NetCDF on the native grid', () => {
  const script = cogSnippet([
    swe,
    { ...swe, datetime: '2026-12-06T23:00:00Z', href: 'http://example.org/weekly.tif' },
    { ...swe, variable: 't', unit: '°C', href: 'http://example.org/t.tif' },
  ], box);
  expect(script.split('\n').slice(1, 3)).toEqual([
    `bbox = ${JSON.stringify(box)}  # W,S,E,N`,
    '# swe, t · 2026-12-06 to 2026-12-13 UTC',
  ]);
  const result = spawnSync('python', ['-c', `
import os, sys, tempfile, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

# A single-row selection in the top-left tile includes nodata and a scaled value.
pixels = np.random.default_rng(0).random((1024, 1024), dtype='float32')
pixels[0, :2] = [-9999, 8]
def raster(west):
    with MemoryFile() as f:
        with f.open(driver="COG", width=1024, height=1024, count=1, dtype="float32",
                    crs="EPSG:4326", transform=from_origin(west, 56, .01, .01), nodata=-9999) as dst:
            dst.write(pixels, 1)
            dst.scales, dst.offsets = (0.5,), (1.,)
        return f.read()

# Weekly and daily transforms in the live catalogue differ at floating-point precision.
current = raster(-125.5)
files_by_path = {"/snow.tif": current, "/weekly.tif": raster(-125.5 + 1e-11), "/t.tif": current}
sent = {}
class Handler(BaseHTTPRequestHandler):
    def do_HEAD(self):
        cog = files_by_path[self.path]
        self.send_response(200)
        self.send_header("Content-Length", str(len(cog)))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()

    def do_GET(self):
        cog = files_by_path[self.path]
        start, end = map(int, self.headers["Range"].removeprefix("bytes=").split("-"))
        end = min(end, len(cog) - 1)
        sent[self.path] = sent.get(self.path, 0) + end - start + 1
        self.send_response(206)
        self.send_header("Content-Range", f"bytes {start}-{end}/{len(cog)}")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        self.wfile.write(cog[start:end+1])

with tempfile.TemporaryDirectory() as tmp, HTTPServer(("127.0.0.1", 0), Handler) as server:
    previous = os.getcwd()
    os.chdir(tmp)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    exec(sys.stdin.read().replace("example.org", f"127.0.0.1:{server.server_port}"))
    server.shutdown()
    assert sent.keys() == files_by_path.keys()
    assert all(0 < count < len(files_by_path[path]) for path, count in sent.items())
    with ds as data:
        assert os.path.samefile(data.encoding["source"], "snowcast.nc")
        assert data.rio.crs.to_epsg() == 4326
        assert data.swe.units == "mm" and data.t.units == "°C"
        assert data.time.timezone == "UTC" and data.time.dt.hour.values.tolist() == [23, 23]
        assert data.time.dt.day.values.tolist() == [6, 13]
        np.testing.assert_equal(data.swe.values, [[[np.nan, 5]], [[np.nan, 5]]])
        np.testing.assert_equal(data.t.values, [[[np.nan, np.nan]], [[np.nan, 5]]])
    os.chdir(previous)
`], { input: script, encoding: 'utf8', timeout: 25_000 });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
}, 30_000);
