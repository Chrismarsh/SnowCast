export interface CogFile {
  variable: string;
  unit: string;
  datetime: string;
  href: string;
}

/** Pin the catalogue's versioned URLs and real UTC times, including sparse weekly snapshots. */
export function cogSnippet(assets: CogFile[], bounds: number[]): string {
  // JSON string escaping also produces quoted Python literals. Never interpolate raw catalogue text.
  const files = assets.map(({ variable, unit, datetime, href }) =>
    '    [' + [variable, unit, datetime, href].map(value => JSON.stringify(value)).join(', ') + '],');
  const names = [...new Set(assets.map(file => file.variable))]
    .map(name => /^[A-Za-z_][A-Za-z0-9_-]*$/.test(name) ? name : JSON.stringify(name));
  const days = assets.map(file => new Date(file.datetime).toISOString().slice(0, 10)).sort();
  return `# pip install xarray "rioxarray>=0.16" "dask[array]" netCDF4
bbox = ${JSON.stringify(bounds)}  # W,S,E,N
# ${names.join(', ')} · ${days[0]} to ${days.at(-1)} UTC
# Download the selected SnowCast data as snowcast.nc in your working directory.

from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
import pandas as pd
import rasterio
import rioxarray as rxr
import xarray as xr

files = [
${files.join('\n')}
]

# Read only the overlapping 512-pixel COG tiles over HTTP.
frames = {}
grid = None
with rasterio.Env(GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR"), ExitStack() as stack:
    for name, unit, stamp, url in files:
        src = stack.enter_context(rxr.open_rasterio(url, chunks=512, mask_and_scale=True))
        # Accept only rounding differences of less than a millionth of a pixel.
        if grid is None:
            grid = src
            tol = max(map(abs, grid.rio.resolution())) * 1e-6
        if (src.shape != grid.shape or src.rio.crs != grid.rio.crs or
                not src.rio.transform().almost_equals(grid.rio.transform(), tol)):
            raise ValueError(f"Incompatible grid in {url}")
        src = src.assign_coords(grid.coords)
        tile = src.rio.clip_box(*bbox, crs="EPSG:4326", allow_one_dimensional_raster=True)
        field = tile.isel(band=0, drop=True).drop_encoding().rename(name)
        field.attrs = {"units": unit, "grid_mapping": "spatial_ref"}
        time = pd.to_datetime(stamp, utc=True).tz_localize(None)
        frames.setdefault(time, []).append(field.to_dataset())

    # Keep available timestamps and fill missing fields with NaN.
    times = pd.DatetimeIndex(sorted(frames), name="time")
    steps = [xr.merge(frames[t], join="exact", compat="identical") for t in times]
    ds = xr.concat(steps, dim=times, join="exact", compat="identical",
                   data_vars="all", coords="minimal")
    ds.time.attrs["timezone"] = "UTC"
    with TemporaryDirectory(dir=".") as tmp:
        target = Path(tmp) / "snowcast.nc"
        encoding = {name: {"zlib": True, "complevel": 1} for name in ds.data_vars}
        ds.to_netcdf(target, engine="netcdf4", encoding=encoding)
        target.replace("snowcast.nc")

ds = xr.open_dataset("snowcast.nc", decode_coords="all")
`;
}
