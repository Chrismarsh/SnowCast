// ECCC MSC Datamart. The level is part of the file identifier.
// https://eccc-msc.github.io/open-data/msc-data/nwp_hrdps/readme_hrdps-datamart_en/
export const hrdpsVariables = [
  { id: 'TMP_AGL-2m', title: 'Air temperature at 2 m', unit: 'K' },
  { id: 'RH_AGL-2m', title: 'Relative humidity at 2 m', unit: '%' },
  { id: 'DPT_AGL-2m', title: 'Dew point at 2 m', unit: 'K' },
  { id: 'WIND_AGL-10m', title: 'Wind speed at 10 m', unit: 'm/s' },
  { id: 'WDIR_AGL-10m', title: 'Wind direction at 10 m', unit: '°' },
  { id: 'GUST_AGL-10m', title: 'Wind gust at 10 m', unit: 'm/s' },
  { id: 'UGRD_AGL-10m', title: 'Grid-relative U wind at 10 m', unit: 'm/s' },
  { id: 'VGRD_AGL-10m', title: 'Grid-relative V wind at 10 m', unit: 'm/s' },
  { id: 'PRES_Sfc', title: 'Surface pressure', unit: 'Pa' },
  { id: 'APCP-Accum1h_Sfc', title: 'Hourly precipitation', unit: 'kg/m²' },
  { id: 'PRATE_Sfc', title: 'Precipitation rate', unit: 'kg/m²/s' },
  { id: 'SDWE_Sfc', title: 'Snow water equivalent', unit: 'kg/m²' },
  { id: 'SNOD_Sfc', title: 'Snow depth', unit: 'm' },
  { id: 'DSWRF_Sfc', title: 'Downward shortwave since run start', unit: 'J/m²' },
  { id: 'DLWRF_Sfc', title: 'Downward longwave since run start', unit: 'J/m²' },
];

/** A midnight sample needs the preceding day's 18Z cycle. Leave eight hours
 * for that final run to arrive and keep all cycles inside the 30-day feed. */
export function hrdpsDates(now: Date) {
  const day = (ago: number) => new Date(now.getTime() - ago * 86_400_000).toISOString().slice(0, 10);
  return { min: day(28), max: day(now.getUTCHours() < 2 ? 2 : 1) };
}

// Rotate the native grid's outer rows and columns back to geographic coordinates.
// Origin, increment and southern pole from continental HRDPS GRIB2 grid section 3.
function geographic(i: number, j: number) {
  const rad = Math.PI / 180;
  const lon = (-14.82122 + i * 0.0225) * rad;
  const lat = (-12.302501 + j * 0.0225) * rad;
  const tilt = (90 - 36.08852) * rad;
  const x = Math.cos(lon) * Math.cos(lat);
  const y = Math.sin(lon) * Math.cos(lat);
  const z = Math.sin(lat);
  return [
    -114.694858 + Math.atan2(y, x * Math.cos(tilt) - z * Math.sin(tilt)) / rad,
    Math.asin(x * Math.sin(tilt) + z * Math.cos(tilt)) / rad,
  ];
}

// Densify the edges so the curved northern boundary reaches 70.6°N.
// The analysis grid omits one cell along each edge of the forecast grid.
export function continentalOutline(inset = 0) {
  const east = 2539 - inset, north = 1289 - inset;
  const corners = [[inset, inset], [east, inset], [east, north], [inset, north]];
  const ring = corners.flatMap(([x, y], i) => {
    const [x1, y1] = corners[(i + 1) % corners.length];
    return Array.from({ length: 128 }, (_, k) => geographic(x + (x1 - x) * k / 128, y + (y1 - y) * k / 128));
  });
  return [...ring, ring[0]];
}

export const hrdpsOutline = continentalOutline();

/** Read one full GRIB2 at a time and append only the clipped fields to NetCDF. */
export function hrdpsSnippet(ids: string[], bounds: number[], start: string, end: string): string {
  return `# pip install xarray cfgrib netCDF4
# Download 24 full HRDPS GRIB2 files per variable per day and save the subset as hrdps.nc.
west, south, east, north = ${JSON.stringify(bounds)}
fields = ${JSON.stringify(ids)}
start, end = ${JSON.stringify(start)}, ${JSON.stringify(end)}

from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen
import netCDF4
import pandas as pd
import xarray as xr

times = pd.date_range(start, end + " 23:00", freq="h")  # UTC
# Take hours 001–006 of successive runs. Midnight uses yesterday's 18Z run.
runs = (times - pd.Timedelta(hours=1)).floor("6h")
base = "https://dd.weather.gc.ca"

with TemporaryDirectory(dir=".") as tmp:
    grib = Path(tmp) / "field.grib2"
    target = Path(tmp) / "hrdps.nc"
    grid = None
    for i, (valid, run) in enumerate(zip(times, runs)):
        lead = (valid - run) // pd.Timedelta(hours=1)
        folder = f"{run:%Y%m%d}/WXO-DD/model_hrdps/continental/2.5km/{run:%H}/{lead:03}"
        for field in fields:
            file = f"{run:%Y%m%dT%H}Z_MSC_HRDPS_{field}_RLatLon0.0225_PT{lead:03}H.grib2"
            print(file)
            with urlopen(f"{base}/{folder}/{file}", timeout=60) as response:
                grib.write_bytes(response.read())
            with xr.open_dataarray(grib, engine="cfgrib", backend_kwargs={"indexpath": ""}) as a:
                if a.valid_time.values != valid.to_datetime64():
                    raise ValueError(f"Unexpected forecast time for {file}")
                # The native grid is rotated, with 2-D geographic coordinates.
                a = a.assign_coords(longitude=(a.longitude + 180) % 360 - 180)
                lat, lon = a.latitude, a.longitude
                inside = (lon >= west) & (lon <= east) & (lat >= south) & (lat <= north)
                if not inside.any():
                    raise ValueError("No HRDPS grid centres inside this box")
                tile = a.where(inside, drop=True)
                if grid is None:
                    grid = xr.Dataset(coords={
                        "time": times, "forecast_reference_time": ("time", runs),
                        "latitude": (("y", "x"), tile.latitude.values, {"units": "degrees_north"}),
                        "longitude": (("y", "x"), tile.longitude.values, {"units": "degrees_east"}),
                    })
                    grid.time.attrs["timezone"] = "UTC"
                    grid.attrs["source"] = "Environment and Climate Change Canada, HRDPS continental"
                    grid.attrs["license"] = "https://eccc-msc.github.io/open-data/licence/readme_en/"
                    grid.to_netcdf(target, engine="netcdf4")
                elif any(not grid[c].variable.equals(tile[c].variable) for c in ("latitude", "longitude")):
                    raise ValueError(f"Grid changed at {file}")
                # Append one field to bound memory even for multi-day selections.
                name = field.lower().replace("-", "_")
                with netCDF4.Dataset(target, "a") as nc:
                    if i == 0:
                        v = nc.createVariable(name, "f4", ("time", "y", "x"), zlib=True)
                        v.coordinates = "latitude longitude forecast_reference_time"
                        v.units, v.long_name = a.units, a.long_name
                        if field in ("UGRD_AGL-10m", "VGRD_AGL-10m"):
                            v.comment = "Wind component relative to the rotated HRDPS grid"
                            v.GRIB_uvRelativeToGrid = a.GRIB_uvRelativeToGrid
                        if field in ("DSWRF_Sfc", "DLWRF_Sfc"):
                            v.comment = "Energy accumulated since forecast_reference_time"
                        if field == "APCP-Accum1h_Sfc":  # Local ECCC parameter
                            v.units, v.long_name = "kg m-2", "Precipitation in preceding hour"
                    nc[name][i] = tile.values
    target.replace("hrdps.nc")
ds = xr.open_dataset("hrdps.nc")
`;
}
