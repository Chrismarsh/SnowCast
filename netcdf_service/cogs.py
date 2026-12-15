"""Windowed reads of published SnowCast COGs on the local v3 filesystem."""

from dataclasses import dataclass
from datetime import datetime
import json
import math
from pathlib import Path
import re
from typing import Callable

from .common import Invalid, MAX_BYTES


def _local(path: Path) -> Path:
    # The configured root is resolved once. Do not follow symlinks beneath it,
    # even in intermediate directories or when reading the site manifest.
    if path.resolve() != path or not path.is_file():
        raise Invalid("Published SnowCast files have changed. Reload the page.")
    return path


def _manifest(path: Path) -> dict:
    with _local(path).open("rb") as stream:
        raw = stream.read(4 * 1024**2 + 1)
    if len(raw) > 4 * 1024**2:
        raise Invalid("SnowCast catalogue is too large for direct download.")
    data = json.loads(raw)
    if data["version"] != 1:
        raise Invalid("Unsupported SnowCast catalogue version.")
    return data


def _aligned(grid, shape, transform):
    tolerance = max(grid["transform"][0], -grid["transform"][4]) * 1e-6
    return (list(shape) == grid["shape"] and len(transform) == 6 and
            transform[1] == transform[3] == 0 and
            all(abs(a - b) <= tolerance for a, b in zip(grid["transform"], transform)))


@dataclass
class _Subset:
    grid: dict
    fields: dict[str, tuple[str, dict[float, Path]]]  # units and timestamp -> local path
    times: list[float]
    col: int
    row: int
    width: int
    height: int

    @property
    def raw_bytes(self):
        # Sparse series become a dense (time, y, x) array for each variable.
        return 4 * self.width * self.height * len(self.times) * len(self.fields)


def _select(request, root):
    if set(request) != {"source", "project", "bounds", "fields"}:
        raise Invalid("Expected a project, region and SnowCast field selections.")
    project = request["project"]
    if not isinstance(project, str) or not re.fullmatch(r"[a-z][a-z0-9_-]{0,63}", project):
        raise Invalid("Invalid SnowCast project.")
    site = _manifest(root / "site.json")
    relative = f"data/{project}/catalog.json"
    if not any(p["id"] == project and p.get("available", True) is True and p["catalogue"] == relative
               for p in site["domains"]):
        raise Invalid("This project is not published here.")
    path = root / relative
    catalogue = _manifest(path)
    if catalogue["domain"]["id"] != project:
        raise Invalid("SnowCast project identity mismatch.")
    variables = {v["id"]: v for v in catalogue["variables"]}
    grid = None
    times = set()
    fields = {}
    for selection in request["fields"]:
        name, ids = selection["id"], selection.get("assets")
        if (set(selection) != {"id", "assets"} or name not in variables or
                not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_-]*", name) or
                not isinstance(ids, list) or not ids or not all(isinstance(i, str) for i in ids)):
            raise Invalid("Choose published SnowCast variables and assets.")
        variable = variables[name]
        assets = {a["id"]: a for a in variable["assets"]}
        files = {}
        for key in ids:
            if key not in assets:
                raise Invalid("A selected SnowCast snapshot is no longer available. Reload the page.")
            asset = assets[key]
            # Only the publisher's local path is trusted. Never pass href or a
            # client-provided filename to GDAL, which can also open remote URLs.
            if not re.fullmatch(rf"cogs/{name}/[a-zA-Z0-9_-]+\.tif", asset["path"]):
                raise Invalid("Invalid published COG path.")
            when = datetime.fromisoformat(asset["datetime"].replace("Z", "+00:00"))
            if when.tzinfo is None or when.timestamp() in files:
                raise Invalid("Missing UTC offset or duplicate SnowCast time.")
            files[when.timestamp()] = _local(path.parent / asset["path"])
            if not grid:
                grid = asset
            if asset["projection"] != "EPSG:4326" or not _aligned(grid, asset["shape"], asset["transform"]):
                raise Invalid("Direct downloads need matching north-up WGS84 grids. Use Python or R for other grids.")
        fields[name] = (variable["unit"], files)
        times.update(files)

    # Include every pixel intersecting the drawn box, clipped to the native grid.
    dx, _, left, _, dy, top = grid["transform"]
    rows, cols = grid["shape"]
    if not (dx > 0 and dy < 0 and all(type(n) is int and n > 0 for n in (rows, cols))):
        raise Invalid("Unsupported SnowCast grid.")
    west, south, east, north = request["bounds"]
    col = max(0, math.floor((west - left) / dx))
    row = max(0, math.floor((north - top) / dy))
    width = min(cols, math.ceil((east - left) / dx)) - col
    height = min(rows, math.ceil((south - top) / dy)) - row
    if width <= 0 or height <= 0:
        raise Invalid("The region is outside the SnowCast grid.")
    return _Subset(grid, fields, sorted(times), col, row, width, height)


def _subset(request, root):
    try:
        return _select(request, root.resolve())
    except Invalid:
        raise
    except (KeyError, TypeError, ValueError, ArithmeticError, IndexError, OSError, RuntimeError) as exc:
        raise Invalid("Unable to read this local SnowCast publication. Reload the page or use Python or R.") from exc


def plan(request: dict, root: Path) -> tuple[int, int]:
    subset = _subset(request, root)
    return subset.raw_bytes, sum(len(files) for _, files in subset.fields.values())


def write(request: dict, root: Path, target: Path, progress: Callable[[], None]) -> None:
    # A publish can replace the catalogue while a selection is queued.
    subset = _subset(request, root)
    if subset.raw_bytes > MAX_BYTES:
        raise Invalid("This SnowCast subset exceeds 25 MiB. Reduce the region or use Python or R.")

    import netCDF4
    import numpy as np
    import rasterio
    from rasterio.windows import Window

    dx, _, left, _, dy, top = subset.grid["transform"]
    x0, y0 = left + subset.col * dx, top + subset.row * dy
    times = {stamp: i for i, stamp in enumerate(subset.times)}
    wgs84 = rasterio.CRS.from_epsg(4326)
    with rasterio.Env(GDAL_CACHEMAX=16 * 1024**2, GDAL_NUM_THREADS="1",
                      GDAL_DISABLE_READDIR_ON_OPEN="EMPTY_DIR"), netCDF4.Dataset(target, "w") as ds:
        ds.source = f"SnowCast {request['project']}"
        ds.createDimension("time", len(times))
        time = ds.createVariable("time", "f8", ("time",))
        time.units = "seconds since 1970-01-01 00:00:00"
        time.timezone = "UTC"
        time[:] = subset.times
        for axis, n, origin, step, standard, units in (
            ("x", subset.width, x0, dx, "longitude", "degrees_east"),
            ("y", subset.height, y0, dy, "latitude", "degrees_north"),
        ):
            ds.createDimension(axis, n)
            coord = ds.createVariable(axis, "f8", (axis,))
            coord.standard_name, coord.units = standard, units
            coord[:] = origin + (np.arange(n) + .5) * step
        crs = ds.createVariable("spatial_ref", "i4")
        crs.assignValue(0)
        crs.grid_mapping_name = "latitude_longitude"
        crs.crs_wkt = crs.spatial_ref = wgs84.to_wkt()
        crs.GeoTransform = f"{x0} {dx} 0 {y0} 0 {dy}"

        for name, (units, files) in subset.fields.items():
            var = ds.createVariable(name, "f4", ("time", "y", "x"), zlib=True, complevel=1,
                                    chunksizes=(1, min(subset.height, 512), min(subset.width, 512)),
                                    fill_value=np.nan, chunk_cache=1024**2)
            var.units, var.grid_mapping = units, "spatial_ref"
            for stamp, path in files.items():
                with rasterio.open(_local(path), driver="GTiff") as src:
                    if (src.count != 1 or src.crs != wgs84 or max(src.block_shapes[0]) > 512
                            or not _aligned(subset.grid, src.shape, src.transform[:6])):
                        raise Invalid("A raster does not match the selected SnowCast grid.")
                    for y in range(0, subset.height, 512):
                        for x in range(0, subset.width, 512):
                            h, w = min(512, subset.height - y), min(512, subset.width - x)
                            window = Window(subset.col + x, subset.row + y, w, h)
                            raw = src.read(1, window=window, masked=True, out_dtype="float32")
                            var[times[stamp], y:y + h, x:x + w] = raw.filled(np.nan) * src.scales[0] + src.offsets[0]
                progress()
