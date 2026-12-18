import type { GeoField, GeoProduct } from './geometFields';

export type GeoSeries = {
  field: GeoField;
  times: string[];
  previous?: string; // Extra sample just before the selection, in the same run.
};

// Catalogue entries can use a different WCS tile reader (e.g. GeoMet-Climate
// exposes years and months as named bands instead of a TIME parameter).
export type GeoSource = GeoProduct | { key: string; offset?: number; readers?: { python: string; r: string } };
export const geoLabel = (product: GeoSource) => typeof product === 'string' ? product : product.key.replace(/[^a-zA-Z0-9 ._-]/g, '_');

// Keep the regridded HRDPS output separate from the existing native archive.
export const geoBasename = (product: GeoSource) => typeof product === 'string'
  ? product === 'HRDPS' ? 'hrdps_geomet' : product.toLowerCase()
  : 'geomet_' + product.key.toLowerCase().replace(/[^a-z0-9]+/g, '_');

/** Pin valid times once, even when many variables share a long forecast. */
export function geoSnippet(product: GeoSource, bounds: number[], size: [number, number],
                           run: string | null, series: GeoSeries[], convert: boolean): string {
  const times = [...new Set(series.flatMap(s => s.times))].sort();
  const indices = new Map(times.map((t, i) => [t, i]));
  const rows = series.map(({ field, times: stamps, previous }) => {
    const { id, name, unit, title, processing } = field;
    const slots = stamps.length === times.length ? 'range(len(times))' : JSON.stringify(stamps.map(t => indices.get(t)));
    const values = [name, id, title, unit, processing ?? '', convert ? previous ?? '' : ''];
    return '    (' + values.map(v => JSON.stringify(v)).join(', ') + ', ' + slots + '),';
  });
  const deaccumulate = run && convert && series.some(({ field }) =>
    field.processing === 'amount' || field.processing === 'energy');
  const rawComment = run ? `            if kind in ("energy", "amount"):
                var.comment = "Accumulated since forecast_reference_time"
` : '';
  const shift = typeof product === 'string' ? 0 : product.offset ?? 0;
  const readers = typeof product === 'string' ? undefined : product.readers;
  return `# pip install xarray scipy netCDF4${readers ? ' rasterio' : ''}
# Download ${geoLabel(product)} regional data from MSC GeoMet to this working directory.
west, south, east, north = ${JSON.stringify(bounds)}
width, height = ${JSON.stringify(size)}
${run ? 'run = ' + JSON.stringify(run) + '  # UTC forecast initialization\n' : ''}output = "${geoBasename(product)}.nc"

from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.error import HTTPError
from urllib.parse import urlencode
from urllib.request import Request, urlopen
import netCDF4
import numpy as np
import pandas as pd
import xarray as xr

# UTC valid times. Fields with different cadences share this axis.
times = [
    ${times.map(t => JSON.stringify(t)).join(',\n    ')}
]
# Name, GeoMet coverage, title, units, accumulation type, prior sample, time indices
fields = [
${rows.join('\n')}
]

def centres(start, stop, count):
    return start + (np.arange(count) + 0.5) * (stop - start) / count

grid = xr.Dataset(coords={
    "time": pd.to_datetime(times, utc=True).tz_convert(None),
    "lat": ("lat", centres(south, north, height), {"units": "degrees_north"}),
    "lon": ("lon", centres(west, east, width), {"units": "degrees_east"}),${run ? '\n    "forecast_reference_time": pd.Timestamp(run).tz_convert(None),' : ''}
})
grid.time.attrs["timezone"] = "UTC"
grid.attrs["source"] = "Environment and Climate Change Canada, GeoMet ${geoLabel(product)}"
grid.attrs["license"] = "https://eccc-msc.github.io/open-data/licence/readme_en/"
grid.attrs["grid"] = "EPSG:4326, nearest neighbour"

${readers?.python ?? `def read(coverage, valid):${shift ? `
    # The WCS request and response use shifted longitudes for this grid.
    offset = ${shift}` : ''}
    params = dict(SERVICE="WCS", VERSION="2.0.1", REQUEST="GetCoverage",
                  COVERAGEID=coverage, TIME=valid,${run ? ' DIM_REFERENCE_TIME=run,' : ''}
                  SUBSETTINGCRS="EPSG:4326", OUTPUTCRS="EPSG:4326",
                  SUBSET=[f"x(${shift ? '{west + offset},{east + offset}' : '{west},{east}'})", f"y({south},{north})"],
                  SIZE=[f"x({width})", f"y({height})"],
                  INTERPOLATION="NEAREST", FORMAT="image/netcdf")
    url = "https://geo.weather.gc.ca/geomet?" + urlencode(params, doseq=True, safe="(),:/")
    print(coverage, valid)
    request = Request(url, headers={"User-Agent": "SnowCast/1.0 (+https://snowcast.ca)"})
    try:
        with urlopen(request, timeout=90) as response:
            data = response.read()
    except HTTPError as exc:
        raise RuntimeError(f"{coverage} at {valid}: {exc} {exc.read(1024).decode(errors='replace')}") from exc
    if not data.startswith(b"CDF"):  # GeoMet can return XML errors with HTTP 200.
        raise ValueError(f"{coverage} at {valid}: {data[:1024].decode(errors='replace')}")
    with xr.open_dataset(BytesIO(data), engine="scipy") as tile:
        for axis in ("lat", "lon"):
            expected = grid[axis].values${shift ? ' + (offset if axis == "lon" else 0)' : ''}
            if tile.sizes[axis] != grid.sizes[axis] or not np.allclose(
                    tile[axis], expected, rtol=0, atol=1e-8):
                raise ValueError(f"Unexpected {axis} grid for {coverage} at {valid}")
        # Weather grids may provide Band1 or one named field with a singleton time.
        bands = [v for v in tile.data_vars.values() if {"lat", "lon"} <= set(v.dims)]
        if len(bands) != 1 or bands[0].size != height * width:
            raise ValueError(f"Expected one raster for {coverage} at {valid}")
        return bands[0].transpose("lat", "lon", ...).values.reshape(height, width)`}

# Stream one field and time at a time. Unavailable slots remain NaN.
with TemporaryDirectory(dir=".") as tmp:
    target = Path(tmp) / output
    grid.to_netcdf(target, engine="netcdf4")
    with netCDF4.Dataset(target, "a") as nc:
        for name, coverage, title, units, kind, prior, slots in fields:
            var = nc.createVariable(name, "f4", ("time", "lat", "lon"), zlib=True,
                                    chunksizes=(1, min(512, height), min(512, width)), fill_value=np.nan)
            var.long_name, var.units, var.coverage_id = title, units, coverage${run ? '\n            var.coordinates = "forecast_reference_time"' : ''}
${deaccumulate ? `            if kind in ("energy", "amount"):
                # Start at zero only at the forecast origin. Never cross a run boundary.
                previous = read(coverage, prior) if prior else 0.0
                start = pd.Timestamp(prior or run)
                var.units = "W m-2" if kind == "energy" else "mm"
                var.cell_methods = "time: mean" if kind == "energy" else "time: sum"
                if kind == "amount":
                    var.comment = "Negative increments within 0.0001 mm of zero set to zero. Larger drops marked missing."
                duration = nc.createVariable(name + "_interval_seconds", "i4", ("time",), fill_value=-1)
                duration.long_name = f"Seconds in the interval ending at time for {name}"
                duration.units = "s"
            for i in slots:
                value = read(coverage, times[i])
                if kind in ("energy", "amount"):
                    end = pd.Timestamp(times[i])
                    seconds = (end - start).total_seconds()
                    value, previous, start = value - previous, value, end
                    if seconds == 0:  # No interval at lead zero.
                        continue
                    duration[i] = seconds
                    if kind == "energy":
                        value = value / seconds
                    elif np.any(value < 0):
                        # GeoMet cumulative precipitation can jitter by ~0.00001 mm.
                        # Keep larger drops visible as gaps instead of reporting dry weather.
                        drop = value < -0.0001
                        if np.any(drop):
                            print(f"Warning: {coverage} at {times[i]}: {drop.sum()} negative increments marked missing")
                        value = np.where(drop, np.nan, np.maximum(value, 0))
                var[i] = value` : `${rawComment}            for i in slots:
                var[i] = read(coverage, times[i])`}
    target.replace(output)
ds = xr.open_dataset(output)
`;
}
