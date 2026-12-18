import { rVector } from './rScript';

// Generate only the readers and dependencies relevant to this archive product.
// Preserve all times, levels and members. The map selects geographic cell centres.
export function hpfxClip(kind: string, bounds: number[]) {
  const grib = kind.includes('GRIB');
  const nc = kind.includes('NetCDF');
  const tiff = kind === 'GeoTIFF';
  const python = `# Full files are temporary. Only the selected cells are saved as NetCDF.
# pip install xarray netCDF4${nc ? ' "dask[array]"' : ''}${grib ? ' cfgrib' : ''}${tiff ? ' rioxarray' : ''}
import numpy as np
import xarray as xr
${grib ? 'import cfgrib\n' : ''}${tiff ? 'import rioxarray\nfrom pyproj import Transformer\n' : ''}
west, south, east, north = ${JSON.stringify(bounds)}

${nc ? `def coordinate(src, axis):
    for name, var in src.variables.items():
        if (var.attrs.get("standard_name") == axis or
                name.lower() in (axis, axis[:3], "nav_" + axis[:3])):
            return src[name].load()
    raise ValueError(f"No geographic {axis} coordinate")

` : ''}def save_tile(src, path, target):
${nc ? `    lon, lat = coordinate(src, "longitude"), coordinate(src, "latitude")
    src = src.set_coords([lon.name, lat.name])` : `    lon, lat = src.longitude, src.latitude`}
    lon = (lon + 180) % 360 - 180
    inside = (west <= lon) & (lon <= east) & (south <= lat) & (lat <= north)
    if inside.ndim != 2:
        raise ValueError(f"Expected a two-dimensional grid in {path.name}")
    if not inside.any():
        raise ValueError(f"No grid centres inside the selected area for {path.name}")

    # Subset before reading the data. Avoid broadcasting spatial masks onto time bounds.
    first, second = inside.dims
    index = {first: np.flatnonzero(inside.any(second).values),
             second: np.flatnonzero(inside.any(first).values)}
    tile = src.isel(index)
    mask = inside.isel(index)
    if not mask.all():
        for name, var in tile.data_vars.items():
            if set(mask.dims).issubset(var.dims):
                tile[name] = var.where(mask)
                if "grid_mapping" in var.encoding:
                    tile[name].encoding["grid_mapping"] = var.encoding["grid_mapping"]
${tiff ? '    tile.rio.write_transform(tile.rio.transform(recalc=True), inplace=True)\n' : ''}    tile.attrs["source_file"] = path.name
    tile.to_netcdf(target, engine="netcdf4")

def clip(path):
${nc ? `    if path.suffix.lower() in (".nc", ".nc4", ".cdf"):
        with xr.open_dataset(path, engine="netcdf4", chunks="auto", decode_coords="all",
                             decode_times=False, decode_timedelta=False) as src:
            save_tile(src, path, path.with_suffix(".subset.nc"))
        return
` : ''}${grib ? `    if path.suffix.lower() in (".grib2", ".grb2", ".grib", ".grb"):
        # Separate groups can include both a control run and perturbed members.
        groups = cfgrib.open_datasets(str(path), backend_kwargs={"indexpath": "", "errors": "raise"})
        for i, src in enumerate(groups, 1):
            with src:
                part = f".{i}" if len(groups) > 1 else ""
                save_tile(src, path, path.with_name(path.name + part + ".subset.nc"))
        if groups:
            return
` : ''}${tiff ? `    if path.suffix.lower() in (".tif", ".tiff"):
        with rioxarray.open_rasterio(path, mask_and_scale=True) as image:
            transform = Transformer.from_crs(image.rio.crs, "EPSG:4326", always_xy=True)
            lon, lat = transform.transform(*np.meshgrid(image.x, image.y))
            src = image.to_dataset(name="field").assign_coords(
                longitude=(("y", "x"), lon, {"units": "degrees_east"}),
                latitude=(("y", "x"), lat, {"units": "degrees_north"}))
            save_tile(src, path, path.with_suffix(".subset.nc"))
        return
` : ''}    raise ValueError(f"Unsupported raster format for {path.name}")
`;

  const raster = grib || tiff;
  const r = `# Full files are temporary. Only the selected cells are saved as NetCDF.
# install.packages(c("ncdf4"${raster ? ', "terra"' : ''}))
library(ncdf4)
${raster ? 'library(terra)\n' : ''}${grib ? 'setGDALconfig("GRIB_NORMALIZE_UNITS", "NO")\n' : ''}${nc ? `# Install the NetCDF Operators (NCO), e.g. conda install -c conda-forge nco
if (!nzchar(Sys.which("ncks"))) stop("Install NCO and put ncks on PATH")
` : ''}
bbox <- ${rVector(bounds)}
in_area <- function(lon, lat) {
  lon <- (lon + 180) %% 360 - 180
  is.finite(lon) & is.finite(lat) & lon >= bbox[1] & lon <= bbox[3] &
    lat >= bbox[2] & lat <= bbox[4]
}

${nc ? netcdfR : ''}${raster ? rasterR : ''}clip <- function(path, target) {
  ext <- tolower(tools::file_ext(path))
${nc ? '  if (ext %in% c("nc", "nc4", "cdf")) return(clip_nc(path, target))\n' : ''}${grib ? '  if (ext %in% c("grib2", "grb2", "grib", "grb")) return(clip_raster(path, target))\n' : ''}${tiff ? '  if (ext %in% c("tif", "tiff")) return(clip_raster(path, target))\n' : ''}  stop("Unsupported raster format for ", path)
}
`;
  return { python, r };
}

const netcdfR = `clip_nc <- function(path, target) {
  src <- nc_open(path)
  on.exit(nc_close(src))
  coord <- function(aliases) {
    labeled <- vapply(src$dim, function(d) d$create_dimvar, logical(1))
    candidates <- c(names(src$var), names(src$dim)[labeled])
    id <- candidates[match(TRUE, tolower(candidates) %in% aliases)]
    if (is.na(id)) {
      standard <- vapply(candidates, function(name)
        identical(ncatt_get(src, name, "standard_name")$value, aliases[1]), logical(1))
      id <- candidates[match(TRUE, standard)]
    }
    if (is.na(id)) stop("No geographic ", aliases[1], " coordinate")
    axes <- if (id %in% names(src$dim)) id else
      vapply(src$var[[id]]$dim, function(d) d$name, "")
    list(id = id, axes = axes, values = ncvar_get(src, id, collapse_degen = FALSE))
  }
  lon <- coord(c("longitude", "lon", "nav_lon"))
  lat <- coord(c("latitude", "lat", "nav_lat"))
  axes <- union(lon$axes, lat$axes)
  if (length(axes) != 2 ||
      (length(lon$axes) == 2 && !identical(lon$axes, lat$axes)))
    stop("Expected a two-dimensional grid")
  keep <- if (length(lon$axes) == 1 && length(lat$axes) == 1)
    outer(lon$values, lat$values, in_area) else in_area(lon$values, lat$values)
  if (!any(keep)) stop("No grid centres inside this area")
  rows <- which(rowSums(keep) > 0)
  cols <- which(colSums(keep) > 0)
  # NCO slices the native variables, preserving calendars, packing and bounds.
  slab <- function(axis, indices)
    c("-d", shQuote(paste(axis, min(indices) - 1, max(indices) - 1, sep = ",")))
  args <- c("-O", slab(axes[1], rows), slab(axes[2], cols), shQuote(path), shQuote(target))
  if (system2("ncks", args) != 0) stop("NetCDF subsetting failed")
  mask <- keep[min(rows):max(rows), min(cols):max(cols), drop = FALSE]
  if (all(mask)) return(invisible(NULL))

  # Only mask fields on this grid. Leave coordinates and bounds intact.
  out <- nc_open(target, write = TRUE)
  on.exit(nc_close(out), add = TRUE)
  for (v in out$var) {
    dims <- vapply(v$dim, function(d) d$name, "")
    if (!all(axes %in% dims) || v$name %in% c(lon$id, lat$id) ||
        grepl("_(bnds|bounds)$", v$name)) next
    perm <- match(axes, dims)
    perm <- c(perm, setdiff(seq_along(dims), perm))
    values <- ncvar_get(out, v, collapse_degen = FALSE, raw_datavals = TRUE)
    values <- aperm(values, perm)
    if (!ncatt_get(out, v, "_FillValue")$hasatt && !ncatt_get(out, v, "missing_value")$hasatt)
      ncatt_put(out, v, "missing_value", v$missval, prec = v$prec)
    values[!mask] <- v$missval
    ncvar_put(out, v, aperm(values, order(perm)))
  }
}

`;

const rasterR = `clip_raster <- function(path, target) {
  src <- rast(path)
  if (!nzchar(crs(src))) stop("Missing grid projection")
  if (grepl("RLatLon", path, fixed = TRUE) &&
      !grepl("ob_tran", crs(src, proj = TRUE), fixed = TRUE))
    stop("Check GDAL rotated GRIB2 support")
  # Project cell centres, keeping the original raster values and orientation.
  ll <- project(xyFromCell(src, seq_len(ncell(src))), crs(src), "EPSG:4326")
  keep <- in_area(ll[, 1], ll[, 2])
  if (!any(keep)) stop("No grid centres inside this area")
  rc <- rowColFromCell(src, which(keep))
  x <- min(rc[, 2]):max(rc[, 2])
  y <- max(rc[, 1]):min(rc[, 1])
  cells <- outer(x, (y - 1) * ncol(src), "+")
  pick <- function(v) matrix(v[cells], length(x), length(y))
  dims <- list(ncdim_def("x", "", seq_along(x), create_dimvar = FALSE),
               ncdim_def("y", "", seq_along(y), create_dimvar = FALSE))
  vars <- list(ncvar_def("longitude", "degrees_east", dims, prec = "double"),
               ncvar_def("latitude", "degrees_north", dims, prec = "double"))
  # Keep every band in source order, including ensemble members.
  bands <- seq_len(nlyr(src))
  info <- describe(path)
  band_id <- cumsum(grepl("^Band [0-9]+ ", info))
  fields <- if (length(bands) == 1) "field" else paste0("field_", bands)
  for (i in bands) {
    vars[[i + 2]] <- ncvar_def(fields[i], units(src)[i], dims, missval = NA_real_,
                                longname = names(src)[i], compression = 4)
  }
  nc <- nc_create(target, vars, force_v4 = TRUE)
  on.exit(nc_close(nc))
  ncatt_put(nc, 0, "source_file", sub("^file[[:xdigit:]]+-", "", basename(path)))
  ncvar_put(nc, "longitude", pick(ll[, 1]))
  ncvar_put(nc, "latitude", pick(ll[, 2]))
  for (i in bands) {
    tile <- pick(values(src[[i]], mat = FALSE))
    tile[!pick(keep)] <- NA_real_
    ncatt_put(nc, fields[i], "coordinates", "latitude longitude")
    ncatt_put(nc, fields[i], "source_band", i)
    # Retain GDAL's band metadata, including the GRIB ensemble definition.
    for (tag in grep("^GRIB_", trimws(info[band_id == i]), value = TRUE))
      ncatt_put(nc, fields[i], sub("=.*", "", tag), sub("^[^=]+=", "", tag))
    if (has.time(src))
      ncatt_put(nc, fields[i], "valid_time", format(time(src)[i], tz = "UTC", usetz = TRUE))
    ncvar_put(nc, fields[i], tile)
  }
}

`;
