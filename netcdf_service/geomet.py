"""GeoMet WCS exports. The queue can validate a request without loading NumPy or HDF5."""
import json
import math
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable
from urllib.parse import urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

from .common import Invalid, MAX_BYTES, MAX_WCS

# Exact coverage IDs and metadata from webui/src/extract/geometFields.ts.
# tests/test_netcdf_geomet.py checks the two catalogues together.
FIELDS = json.loads(Path(__file__).with_name("fields.json").read_text(encoding="utf-8"))
TIME_UNITS = "seconds since 1970-01-01 00:00:00"


def _inside(source, bounds):
    """Test the geographic box against the native rotated grid, including curved edges."""
    west, south, east, north = bounds
    if source == "GDPS":
        return True
    if south < 0:
        return False

    # Same native grid definitions as hrdps.ts and geometDomain.ts. Invert
    # the pole rotation to test bounds without a projection library in the API.
    if source == "CAPS":
        origin, tilt = -96.125, math.pi / 2
        x0, x1, y0, y1 = -31.633881, 33.564377, -33.593624, 19.904625
    else:
        origin, tilt = -114.694858, math.radians(90 - 36.08852)
        if west < origin - 90 or east > origin + 90:
            return False
        if source == "HRDPA" and (west < -133.7 or east > -40.7 or south < 27.3 or north > 66.6):
            return False
        inset = 0.0225 if source == "HRDPA" else 0
        x0, x1 = -14.82122 + inset, -14.82122 + 2539 * .0225 - inset
        y0, y1 = -12.302501 + inset, -12.302501 + 1289 * .0225 - inset

    # Check extrema along the parallels too. On the continental grid latitude
    # peaks/troughs at the central meridian. CAPS also turns at each quadrant.
    offsets = [west - origin, east - origin]
    offsets.extend(d for d in (-90, 0, 90, 180, 270) if west < origin + d < east)
    for offset in offsets:
        lon = math.radians(offset)
        for lat in map(math.radians, (south, north)):
            x = math.cos(lon) * math.cos(lat)
            y = math.sin(lon) * math.cos(lat)
            z = math.sin(lat)
            u = math.degrees(math.atan2(y, x * math.cos(tilt) + z * math.sin(tilt)))
            v = math.degrees(math.asin(z * math.cos(tilt) - x * math.sin(tilt)))
            if not (x0 <= u <= x1 and y0 <= v <= y1):
                return False
    return True


def _size(source, bounds):
    west, south, east, north = bounds
    if source == "GDPS":
        width, height = (east - west) / .15, (north - south) / .15
    else:
        scale = 111.195 / (3 if source == "CAPS" else 2.5)
        width = (east - west) * scale * math.cos((south + north) / 2 * (math.pi / 180))
        height = (north - south) * scale
    # Positive halves round up in JavaScript.
    return max(1, math.floor(width + .5)), max(1, math.floor(height + .5))


def _seconds(stamp):
    if isinstance(stamp, str) and re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:00:00Z", stamp):
        try:
            return int(datetime.fromisoformat(stamp[:-1]).replace(tzinfo=timezone.utc).timestamp())
        except ValueError:
            pass
    raise Invalid("Select valid UTC hours from the GeoMet catalogue.")


def plan(request: dict) -> tuple[int, int]:
    """Count dense output bytes and actual WCS calls, including previous samples."""
    if set(request) != {"source", "bounds", "fields", "run", "convert"} or type(request["convert"]) is not bool:
        raise Invalid("Invalid GeoMet request.")
    source, run = request["source"], request["run"]
    if (source == "HRDPA") != (run is None):
        raise Invalid("Select one forecast run for forecasts and none for analyses.")
    if run is not None:
        _seconds(run)
    if not _inside(source, request["bounds"]):
        raise Invalid("Keep the whole box inside the selected GeoMet grid.")

    calls, union = 0, set()
    for field in request["fields"]:
        info = FIELDS[source].get(field["id"])
        if not info or field.keys() - {"id", "times", "previous"}:
            raise Invalid("Unknown field for the selected GeoMet product.")
        times, prior = field.get("times"), field.get("previous")
        if not isinstance(times, list) or not times:
            raise Invalid("Select at least one time per GeoMet field.")
        calls += len(times) + int(prior is not None)
        if calls > MAX_WCS:
            raise Invalid(f"Download with Python or R for more than {MAX_WCS} GeoMet requests.")
        for stamp in times:
            _seconds(stamp)
        if times != sorted(set(times)) or (run and times[0] < run):
            raise Invalid("Use distinct times in increasing order within the selected run.")
        convert = request["convert"] and info.get("processing") in ("amount", "energy")
        if prior is not None:
            _seconds(prior)
            if not convert or not run <= prior < times[0]:
                raise Invalid("Invalid preceding accumulation sample.")
        if convert and (times[0] == run or (prior is None and _seconds(times[0]) - _seconds(run) > 3600)):
            raise Invalid("Select an interval with a preceding accumulation sample.")
        union.update(times)
    width, height = _size(source, request["bounds"])
    return 4 * width * height * len(request["fields"]) * len(union), calls


class _NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def _tile(opener, request, coverage, stamp, lat, lon):
    """Read one bounded classic NetCDF response from the fixed GeoMet service."""
    import netCDF4
    import numpy as np

    west, south, east, north = request["bounds"]
    query = dict(SERVICE="WCS", VERSION="2.0.1", REQUEST="GetCoverage", COVERAGEID=coverage, TIME=stamp,
                 SUBSETTINGCRS="EPSG:4326", OUTPUTCRS="EPSG:4326", INTERPOLATION="NEAREST",
                 SUBSET=[f"x({west},{east})", f"y({south},{north})"],
                 SIZE=[f"x({len(lon)})", f"y({len(lat)})"], FORMAT="image/netcdf")
    if request["run"]:
        query["DIM_REFERENCE_TIME"] = request["run"]
    url = "https://geo.weather.gc.ca/geomet?" + urlencode(query, doseq=True, safe="(),:/")
    req = Request(url, headers={"User-Agent": "SnowCast/1.0 (+https://snowcast.ca)"})
    limit = len(lat) * len(lon) * 4 + 1024**2  # One float32 band plus coordinates and header.
    try:
        with opener.open(req, timeout=45) as response:
            data = response.read(limit + 1)
        # GeoMet can signal an expired time with XML and HTTP 200.
        if len(data) > limit or not data.startswith(b"CDF"):
            raise Invalid("GeoMet did not return a usable subset. Refresh times or try a smaller region.")
        with netCDF4.Dataset("tile.nc", memory=data) as tile:
            for axis, expected in (("lat", lat), ("lon", lon)):
                coord = tile.variables[axis]
                if (coord.dimensions != (axis,) or coord.shape != expected.shape
                        or not np.allclose(np.ma.filled(coord[:], np.nan), expected, rtol=0, atol=1e-8)):
                    raise Invalid("The GeoMet subset has an unexpected grid.")
            band = tile.variables["Band1"]
            if band.dimensions != ("lat", "lon") or band.shape != (len(lat), len(lon)):
                raise Invalid("The GeoMet subset has an unexpected shape.")
            values = np.empty(band.shape, dtype="f4")
            for j in range(0, len(lat), 128):
                values[j:j + 128] = np.ma.filled(band[j:j + 128].astype("f4", copy=False), np.nan)
            return values
    except (OSError, KeyError, RuntimeError) as exc:
        raise Invalid(f"GeoMet could not supply {coverage} at {stamp}. Refresh times and retry.") from exc


def write(request: dict, target: Path, progress: Callable[[], None]) -> None:
    """Stream a validated selection into the worker's private output file."""
    if plan(request)[0] > MAX_BYTES:
        raise Invalid("This GeoMet subset exceeds 25 MiB. Reduce the region or use Python or R.")

    import netCDF4
    import numpy as np

    source, run, fields = request["source"], request["run"], request["fields"]
    west, south, east, north = request["bounds"]
    width, height = _size(source, request["bounds"])
    lat = south + (np.arange(height) + .5) * (north - south) / height
    lon = west + (np.arange(width) + .5) * (east - west) / width
    times = sorted({stamp for field in fields for stamp in field["times"]})
    opener = build_opener(_NoRedirect())

    def read(coverage, stamp):
        values = _tile(opener, request, coverage, stamp, lat, lon)
        progress()
        return values

    with netCDF4.Dataset(target, "w") as ds:
        ds.source = f"Environment and Climate Change Canada, GeoMet {source}"
        ds.license = "https://eccc-msc.github.io/open-data/licence/readme_en/"
        ds.grid = "EPSG:4326, nearest neighbour"
        for axis, values, unit in (("lat", lat, "degrees_north"), ("lon", lon, "degrees_east"),
                                   ("time", [_seconds(t) for t in times], TIME_UNITS)):
            ds.createDimension(axis, len(values))
            coord = ds.createVariable(axis, "f8", (axis,))
            coord.units = unit
            coord[:] = values
        ds["time"].timezone = "UTC"
        if run:
            ref = ds.createVariable("forecast_reference_time", "f8")
            ref.units = TIME_UNITS
            ref.assignValue(_seconds(run))
        for field in fields:
            _write_field(ds, FIELDS[source][field["id"]], field, times, request, read)


def _write_field(ds, info, field, times, request, read):
    """Retain at most one prior sample. Missing timestamps keep the NetCDF fill value."""
    import numpy as np

    name, kind, run = info["name"], info.get("processing"), request["run"]
    chunks = (1, min(256, len(ds["lat"])), min(256, len(ds["lon"])))
    var = ds.createVariable(name, "f4", ("time", "lat", "lon"), zlib=True, complevel=1,
                            chunksizes=chunks, chunk_cache=256 * 1024, fill_value=np.nan)
    var.long_name, var.units, var.coverage_id = info["title"], info["unit"], field["id"]
    if run:
        var.coordinates = "forecast_reference_time"
    running = kind in ("amount", "energy")
    if not (running and request["convert"]):
        if running:
            var.comment = "Accumulated since forecast_reference_time"
        for stamp in field["times"]:
            var[times.index(stamp)] = read(field["id"], stamp)
        return

    var.units = "W m-2" if kind == "energy" else "mm"
    var.cell_methods = "time: mean" if kind == "energy" else "time: sum"
    if kind == "amount":
        var.comment = "Negative increments within 0.0001 mm of zero set to zero. Larger drops marked missing."
    duration = ds.createVariable(name + "_interval_seconds", "i4", ("time",), fill_value=-1)
    duration.units = "s"
    duration.long_name = f"Seconds in the interval ending at time for {name}"
    prior = field.get("previous")
    start = _seconds(prior or run)
    previous = read(field["id"], prior) if prior else None
    for stamp in field["times"]:
        i, end = times.index(stamp), _seconds(stamp)
        current = read(field["id"], stamp)
        # Reuse the previous buffer for differencing on a low-memory host.
        value = current.copy() if previous is None else np.subtract(current, previous, out=previous)
        duration[i] = end - start
        if kind == "energy":
            value /= end - start
        else:
            value[value < -0.0001] = np.nan
            np.maximum(value, 0, out=value)
        var[i] = value
        previous, start = current, end
        del value
