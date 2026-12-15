import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { cogRSnippet } from './cogsR';

const swe = { variable: 'swe', unit: 'mm', datetime: '2026-12-13T23:00:00Z', href: 'http://example.org/swe.tif' };
const box = [-125.499, 55.981, -125.471, 55.999];

it('quotes metadata and pins the selected COGs, UTC times and native clipping bounds in R', () => {
  const unit = '°C")\nstop("bad")\n#';
  const script = cogRSnippet([{ ...swe, unit }], box);
  expect(script).toContain(JSON.stringify(unit));
  expect(script).not.toContain('\nstop("bad")');
  expect(script).toContain(swe.href);
  expect(script).toContain(swe.datetime);
  expect(script).toContain('bbox <- c(-125.499, 55.981, -125.471, 55.999)');
  expect(script).toContain('/vsicurl/');
  expect(script).toContain('snowcast.nc');
});

const ready = spawnSync('Rscript', ['--vanilla', '-e',
  'stopifnot(nzchar(system.file(package="terra")), nzchar(system.file(package="ncdf4")))']).status === 0 &&
  spawnSync('python', ['-c', `from importlib.util import find_spec
assert all(find_spec(pkg) for pkg in ("numpy", "rasterio", "netCDF4"))`]).status === 0;

it.runIf(ready)('reads sparse, scaled HTTP COG windows from R and protects the last complete NetCDF', () => {
  const script = cogRSnippet([
    swe,
    { ...swe, datetime: '2026-12-06T23:00:00Z', href: 'http://example.org/old.tif' },
    { ...swe, variable: 't', unit: '°C', href: 'http://example.org/t.tif' },
  ], box);
  const result = spawnSync('python', ['-c', `
import os, subprocess, sys, tempfile, threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
import netCDF4
import numpy as np
from rasterio.io import MemoryFile
from rasterio.transform import from_origin

pixels = np.random.default_rng(1).random((1024, 1024), dtype="float32")
pixels[:2, :3] = [[-9999, 8, 6], [0, 4, 2]]
def cog(west):
    with MemoryFile() as f:
        with f.open(driver="COG", count=1, height=1024, width=1024, dtype="float32", nodata=-9999,
                    transform=from_origin(west, 56, .01, .01), crs="EPSG:4326") as dst:
            dst.write(pixels, 1)
            dst.scales, dst.offsets = (.5,), (1.,)
        return f.read()

data = cog(-125.5)
files = {"/swe.tif": data, "/old.tif": cog(-125.5 + 1e-11), "/t.tif": data, "/bad.tif": cog(-125.51)}
sent = {}
class Handler(BaseHTTPRequestHandler):
    def do_HEAD(self):
        self.send_response(200)
        self.send_header("Content-Length", str(len(files[self.path])))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()

    def do_GET(self):
        source = files[self.path]
        start, end = map(int, self.headers["Range"].removeprefix("bytes=").split("-"))
        end = min(end, len(source) - 1)
        sent[self.path] = sent.get(self.path, 0) + end - start + 1
        self.send_response(206)
        self.send_header("Content-Range", f"bytes {start}-{end}/{len(source)}")
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        self.wfile.write(source[start:end+1])

with tempfile.TemporaryDirectory() as tmp, HTTPServer(("127.0.0.1", 0), Handler) as server:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    script = sys.stdin.read().replace("example.org", f"127.0.0.1:{server.server_port}")
    run = subprocess.run(["Rscript", "--vanilla", "-"], cwd=tmp, input=script, text=True,
                         env=dict(os.environ, no_proxy="127.0.0.1"), timeout=25)
    server.shutdown()
    assert run.returncode == 0
    assert sent.keys() == files.keys() and all(0 < n < len(files[p]) for p, n in sent.items())
    assert os.listdir(tmp) == ["snowcast.nc"]
    with netCDF4.Dataset(Path(tmp) / "snowcast.nc") as nc:
        assert nc["swe"].dimensions == ("time", "y", "x")
        assert nc["t"].units == "°C" and nc["swe"].grid_mapping == "spatial_ref"
        np.testing.assert_allclose(nc["x"][:], [-125.495, -125.485, -125.475])
        np.testing.assert_allclose(nc["y"][:], [55.995, 55.985])
        assert [v.day for v in netCDF4.num2date(nc["time"][:], nc["time"].units)] == [6, 13]
        expected = [[np.nan, 5, 4], [1, 3, 2]]
        np.testing.assert_equal(nc["swe"][:].filled(np.nan), [expected, expected])
        np.testing.assert_equal(nc["t"][1].filled(np.nan), expected)
        assert nc["t"][0].mask.all()
`], { input: script + `
files$url[3] <- "http://example.org/bad.tif"
stopifnot(inherits(try(download_snowcast(), silent = TRUE), "try-error"))
`, encoding: 'utf8', timeout: 30_000 });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
}, 35_000);
