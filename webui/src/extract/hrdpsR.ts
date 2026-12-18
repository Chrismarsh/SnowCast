import { hrdpsVariables } from './hrdps';
import { rString, rVector } from './rScript';

/** GDAL reports flux units even for accumulated energy. Use the catalogue units. */
export function hrdpsRSnippet(ids: string[], bounds: number[], start: string, end: string): string {
  const cfUnits: Record<string, string> = {
    'kg/m²': 'kg m-2', 'kg/m²/s': 'kg m-2 s-1', 'J/m²': 'J m-2', 'm/s': 'm s-1', '°': 'degree',
  };
  const fields = ids.map(id => hrdpsVariables.find(v => v.id === id)!);
  return `# install.packages(c("terra", "ncdf4"))
# Download 24 full HRDPS GRIB2 files per variable per day and save the subset as hrdps.nc.
library(terra)
library(ncdf4)

bbox <- ${rVector(bounds)}  # west, south, east, north
fields <- ${rVector(ids)}
titles <- ${rVector(fields.map(f => f.title))}
field_units <- ${rVector(fields.map(f => cfUnits[f.unit] ?? f.unit))}
first <- as.POSIXct(${rString(start)}, tz = "UTC")
last <- as.POSIXct(${rString(end)}, tz = "UTC") + 23 * 3600
times <- seq(first, last, by = "hour")
# Hours 001–006 of each run. Midnight uses the previous day's 18 UTC run.
runs <- as.POSIXct(floor((as.numeric(times) - 3600) / 21600) * 21600,
                   origin = "1970-01-01", tz = "UTC")

# Project cell centres once, keeping values on their original rotated grid.
subset_grid <- function(src) {
  if (!grepl("ob_tran", crs(src, proj = TRUE), fixed = TRUE))
    stop("Expected a rotated HRDPS grid. Check GDAL GRIB support.")
  ll <- project(xyFromCell(src, seq_len(ncell(src))), crs(src), "EPSG:4326")
  keep <- ll[, 1] >= bbox[1] & ll[, 1] <= bbox[3] &
          ll[, 2] >= bbox[2] & ll[, 2] <= bbox[4]
  if (!any(keep)) stop("No HRDPS grid centres inside this box")
  rc <- rowColFromCell(src, which(keep))
  x <- min(rc[, 2]):max(rc[, 2])
  y <- max(rc[, 1]):min(rc[, 1])  # Reverse terra's north-to-south rows.
  cells <- outer(x, (y - 1) * ncol(src), "+")
  pick <- function(v) matrix(v[cells], length(x), length(y))
  list(x = x, y = y, lon = pick(ll[, 1]), lat = pick(ll[, 2]), inside = pick(keep))
}

download_hrdps <- function(output = "hrdps.nc") {
  tmp <- tempfile(tmpdir = ".")
  if (!dir.create(tmp)) stop("Cannot create the download directory")
  target <- file.path(tmp, "subset.nc")
  old <- options(timeout = max(120, getOption("timeout")))
  original <- getGDALconfig("GRIB_NORMALIZE_UNITS")
  nc <- NULL
  on.exit({
    if (!is.null(nc)) try(nc_close(nc), silent = TRUE)
    unlink(tmp, recursive = TRUE)
    setGDALconfig("GRIB_NORMALIZE_UNITS", original)
    options(old)
  })
  setGDALconfig("GRIB_NORMALIZE_UNITS", "NO")  # Keep temperatures in kelvin.
  vars <- gsub("-", "_", tolower(fields), fixed = TRUE)
  for (i in seq_along(times)) {
    run <- runs[i]
    lead <- as.integer(difftime(times[i], run, units = "hours"))
    folder <- sprintf("https://dd.weather.gc.ca/%s/WXO-DD/model_hrdps/continental/2.5km/%s/%03d",
                      format(run, "%Y%m%d"), format(run, "%H"), lead)
    for (k in seq_along(fields)) {
      file <- sprintf("%s_MSC_HRDPS_%s_RLatLon0.0225_PT%03dH.grib2",
                      format(run, "%Y%m%dT%HZ"), fields[k], lead)
      message(file)
      path <- file.path(tmp, file)
      if (download.file(paste0(folder, "/", file), path, method = "libcurl", mode = "wb", quiet = TRUE) != 0)
        stop("Download failed for ", file)
      src <- rast(path)
      if (nlyr(src) != 1 || !isTRUE(time(src) == times[i])) stop("Unexpected forecast time for ", file)
      grid <- list(dim(src), as.vector(ext(src)), crs(src))
      if (is.null(nc)) {
        reference <- grid
        region <- subset_grid(src)
        nx <- length(region$x)
        ny <- length(region$y)
        xy <- list(ncdim_def("x", "", seq_len(nx), create_dimvar = FALSE),
                   ncdim_def("y", "", seq_len(ny), create_dimvar = FALSE))
        t <- ncdim_def("time", "seconds since 1970-01-01 00:00:00", as.numeric(times))
        coords <- list(ncvar_def("latitude", "degrees_north", xy, prec = "double"),
                       ncvar_def("longitude", "degrees_east", xy, prec = "double"),
                       ncvar_def("forecast_reference_time", t$units, list(t), prec = "double"))
        data <- lapply(seq_along(vars), function(j)
          ncvar_def(vars[j], field_units[j], c(xy, list(t)), missval = NA_real_,
                    longname = titles[j], prec = "float", compression = 4))
        nc <- nc_create(target, c(coords, data), force_v4 = TRUE)
        ncatt_put(nc, 0, "source", "Environment and Climate Change Canada, HRDPS continental")
        ncatt_put(nc, 0, "license", "https://eccc-msc.github.io/open-data/licence/readme_en/")
        ncatt_put(nc, "time", "timezone", "UTC")
        ncvar_put(nc, "latitude", region$lat)
        ncvar_put(nc, "longitude", region$lon)
        ncvar_put(nc, "forecast_reference_time", as.numeric(runs))
      } else if (!identical(grid, reference)) stop("Grid changed at ", file)
      if (i == 1) {
        ncatt_put(nc, vars[k], "coordinates", "latitude longitude forecast_reference_time")
        if (fields[k] %in% c("UGRD_AGL-10m", "VGRD_AGL-10m")) {
          ncatt_put(nc, vars[k], "comment", "Wind component relative to the rotated HRDPS grid")
          ncatt_put(nc, vars[k], "GRIB_uvRelativeToGrid", 1L)
        }
        if (fields[k] %in% c("DSWRF_Sfc", "DLWRF_Sfc"))
          ncatt_put(nc, vars[k], "comment", "Energy accumulated since forecast_reference_time")
      }
      v <- values(src, row = min(region$y), nrows = ny, col = min(region$x), ncols = nx, mat = FALSE)
      tile <- matrix(v, nx, ny)[, ny:1, drop = FALSE]
      tile[!region$inside] <- NA_real_
      ncvar_put(nc, vars[k], tile, start = c(1, 1, i), count = c(nx, ny, 1))
      unlink(path)
    }
  }
  nc_close(nc)
  nc <- NULL
  if (!file.rename(target, output)) stop("Cannot save ", output)
  message("Saved ", normalizePath(output))
}

download_hrdps()
`;
}
