import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { hpfxScripts } from './hpfxScripts';

const listing = {
  kind: 'NetCDF', leads: [], pattern: '_Tas_', patterns: ['_Tas_', '_Pr_'],
  folders: ['historical', 'ssp245'].map(e => 'https://hpfx.collab.science.gc.ca/today/' + e + '/'),
};
const bounds = [-116, 50, -115, 51];
const { code, rCode } = hpfxScripts(listing, bounds);

it('includes only the readers required by the selected grids', () => {
  const scripts = (kind: string) => hpfxScripts({ ...listing, kind }, bounds);
  const mixed = scripts('GRIB2 + NetCDF');
  expect(mixed.code).toContain('cfgrib.open_datasets');
  expect(mixed.code).toContain('xr.open_dataset');
  expect(mixed.rCode).toContain('clip_nc(path, target)');
  expect(mixed.rCode).toContain('clip_raster(path, target)');
  expect(mixed.rCode).toContain('for (i in bands)');
  expect(code).not.toContain('cfgrib');
  expect(rCode).not.toContain('terra');
  expect(scripts('GeoTIFF').code).toContain('rioxarray.open_rasterio');
  expect(scripts('GeoTIFF').rCode).not.toContain('ncks');
});

const python = spawnSync('python', ['-c', `
from importlib.util import find_spec
assert all(find_spec(pkg) for pkg in ("xarray", "netCDF4", "dask"))
`]).status === 0;
const r = spawnSync('Rscript', ['--vanilla', '-e',
  'stopifnot(nzchar(Sys.which("ncks")), requireNamespace("ncdf4", quietly=TRUE))']).status === 0;

// Run the whole generated downloader with mock listings. Both folders offer both
// fields. The selected experiment controls which field is actually fetched.
it.runIf(python)('clips 1D and rotated grids without broadcasting a mask onto time metadata', () => {
  const result = spawnSync('python', ['-c', `
from io import BytesIO
from pathlib import Path
import os, sys, tempfile
from unittest.mock import patch
import numpy as np
import xarray as xr

def download(url, **kwargs):
    if url.endswith("/"):
        return BytesIO(b'<a href="x_Tas_x.nc"></a><a href="x_Pr_x.nc"></a>')
    field = "Tas" if "historical" in url else "Pr"
    assert url.endswith(f"x_{field}_x.nc")
    coords = {"lat": ("y", [51, 50]), "lon": ("x", [244, 245, 246])} if field == "Tas" else {
        "lat": (("y", "x"), [[50, 49, 48], [51, 50, 49]]),
        "lon": (("y", "x"), [[244, 245, 246], [244, 245, 246]])}
    src = xr.Dataset({
        field: (("time","y","x"), np.arange(12, dtype="f4").reshape(2,2,3), {"units": "K"}),
        "time_bnds": (("time","bnds"), [[0,1],[1,2]])
    }, coords={**coords, "time": [1, 2]})
    src.to_netcdf("test.nc", engine="netcdf4")
    return BytesIO(Path("test.nc").read_bytes())

with tempfile.TemporaryDirectory() as tmp, patch("urllib.request.urlopen", download):
    os.chdir(tmp)
    exec(sys.stdin.read())
    files = sorted(p for p in output.rglob("*") if p.is_file())
    assert len(files) == 2
    for path, field in zip(files, ["Tas", "Pr"]):
        with xr.open_dataset(path) as ds:
            assert ds[field].shape == (2, 2, 2) and ds[field].units == "K"
            assert ds.time_bnds.dims == ("time", "bnds")
            np.testing.assert_equal(ds[field][:, 1, 1].values, [4, 10])
            assert bool(ds[field][:, 0, 1].isnull().all()) == (field == "Pr")
`], { input: code, encoding: 'utf8', timeout: 35_000 });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
}, 40_000);

it.runIf(r)('subsets all time slices in R and saves only the requested experiment files', () => {
  const result = spawnSync('Rscript', ['--vanilla', '-'], { input: `
setwd(tempdir())
readLines <- function(con, ...) '<a href="x_Tas_x.nc"></a><a href="x_Pr_x.nc"></a>'
download.file <- function(url, destfile, ...) {
  field <- if (grepl("historical", url)) "Tas" else "Pr"
  stopifnot(endsWith(url, paste0("x_", field, "_x.nc")))
  dims <- list(ncdim_def("x", "", 1:3), ncdim_def("y", "", 1:2))
  time <- ncdim_def("time", "days since 2000-01-01", 1:2)
  src <- nc_create(destfile, list(ncvar_def("lat", "degrees_north", dims),
      ncvar_def("lon", "degrees_east", dims),
      ncvar_def(field, "K", c(dims, list(time)), missval = -9999)))
  ncvar_put(src, "lat", c(50,49,48,51,50,49))
  ncvar_put(src, "lon", rep(244:246, 2))
  ncvar_put(src, field, 1:12)
  nc_close(src)
  0
}
${rCode}
files <- list.files(output, recursive = TRUE, full.names = TRUE)
stopifnot(length(files) == 2)
for (path in files) {
  ds <- nc_open(path)
  field <- if (grepl("historical", path)) "Tas" else "Pr"
  data <- ncvar_get(ds, field)
  stopifnot(identical(dim(data), c(2L, 2L, 2L)), all(is.na(data[2, 1, ])),
            all(data[2, 2, ] == c(5, 11)), ds$var[[field]]$units == "K")
  nc_close(ds)
}
`, encoding: 'utf8', timeout: 35_000 });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
}, 40_000);
