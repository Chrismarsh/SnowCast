import type { CogFile } from './cogs';
import { rVector } from './rScript';

/** Read remote COG windows directly with terra and write the native grid with ncdf4. */
export function cogRSnippet(assets: CogFile[], bounds: number[]): string {
  const rows = assets.map(({ variable, unit, datetime, href }) => {
    const utc = new Date(datetime).toISOString().replace('.000Z', 'Z');
    return '  ' + rVector([variable, unit, utc, href]);
  });
  return `# install.packages(c("terra", "ncdf4"))
# Download the selected SnowCast data as snowcast.nc in your working directory.
library(terra)
library(ncdf4)

bbox <- ${rVector(bounds)}  # west, south, east, north
files <- as.data.frame(rbind(
${rows.join(',\n')}
), stringsAsFactors = FALSE)
names(files) <- c("field", "unit", "utc", "url")

download_snowcast <- function(output = "snowcast.nc") {
  # GDAL reads only the overlapping COG tiles over HTTP.
  old <- Sys.getenv("GDAL_DISABLE_READDIR_ON_OPEN", unset = NA)
  Sys.setenv(GDAL_DISABLE_READDIR_ON_OPEN = "EMPTY_DIR")
  on.exit(if (is.na(old)) Sys.unsetenv("GDAL_DISABLE_READDIR_ON_OPEN") else
    Sys.setenv(GDAL_DISABLE_READDIR_ON_OPEN = old))
  open_grid <- function(i) rast(paste0("/vsicurl/", files$url[i]))
  grid <- open_grid(1)
  region <- ext(bbox[c(1, 3, 2, 4)])
  if (!is.lonlat(grid)) region <- project(region, crs(grid), from = "EPSG:4326")

  # Round outwards to include all intersecting cells, even a single row.
  dx <- xres(grid)
  dy <- yres(grid)
  x0 <- max(0, floor((xmin(region) - xmin(grid)) / dx))
  y0 <- max(0, floor((ymax(grid) - ymax(region)) / dy))
  nx <- min(ncol(grid), ceiling((xmax(region) - xmin(grid)) / dx)) - x0
  ny <- min(nrow(grid), ceiling((ymax(grid) - ymin(region)) / dy)) - y0
  if (nx <= 0 || ny <= 0) stop("No cells inside this box")
  x <- xFromCol(grid, x0 + seq_len(nx))
  y <- yFromRow(grid, y0 + seq_len(ny))
  stamp <- as.numeric(as.POSIXct(files$utc, format = "%Y-%m-%dT%H:%M:%OSZ", tz = "UTC"))
  times <- sort(unique(stamp))
  dims <- list(
    ncdim_def("x", if (is.lonlat(grid)) "degrees_east" else "", x),
    ncdim_def("y", if (is.lonlat(grid)) "degrees_north" else "", y),
    ncdim_def("time", "seconds since 1970-01-01 00:00:00", times)
  )
  # All fields share one UTC axis. Unpublished timestamps retain the fill value.
  vars <- lapply(which(!duplicated(files$field)), function(i) {
    ncvar_def(files$field[i], files$unit[i], dims, missval = NaN, prec = "float",
              compression = 1, chunksizes = c(min(nx, 512), min(ny, 512), 1))
  })
  mapping <- ncvar_def("spatial_ref", "", list(), prec = "integer")
  tmp <- tempfile(tmpdir = dirname(output), fileext = ".nc")
  on.exit(unlink(tmp), add = TRUE)
  nc <- nc_create(tmp, c(vars, list(mapping)), force_v4 = TRUE)
  on.exit(if (!is.null(nc)) nc_close(nc), add = TRUE, after = FALSE)
  ncatt_put(nc, "time", "timezone", "UTC")
  ncvar_put(nc, "spatial_ref", 0L)
  ncatt_put(nc, "spatial_ref", "crs_wkt", crs(grid))
  ncatt_put(nc, "spatial_ref", "spatial_ref", crs(grid))
  transform <- c(x[1] - dx / 2, dx, 0, y[1] + dy / 2, 0, -dy)
  ncatt_put(nc, "spatial_ref", "GeoTransform", paste(sprintf("%.17g", transform), collapse = " "))
  for (name in unique(files$field)) ncatt_put(nc, name, "grid_mapping", "spatial_ref")

  geometry <- function(r) c(xmin(r), ymax(r), res(r))
  write_snapshot <- function(i) {
    message(files$field[i], " ", files$utc[i])
    r <- open_grid(i)
    if (nlyr(r) != 1 || any(dim(r) != dim(grid)) || crs(r) != crs(grid) ||
        any(abs(geometry(r) - geometry(grid)) > max(dx, dy) * 1e-6)) {
      stop("Incompatible grid in ", files$url[i])
    }
    readStart(r)
    on.exit(readStop(r))
    for (j in seq(1, ny, by = 512)) {
      nr <- min(512, ny - j + 1)
      # terra returns scaled, masked values in row order, with x varying fastest.
      block <- readValues(r, row = y0 + j, nrows = nr, col = x0 + 1, ncols = nx)
      ncvar_put(nc, files$field[i], block, start = c(1, j, match(stamp[i], times)),
                count = c(nx, nr, 1))
    }
  }
  for (i in seq_len(nrow(files))) write_snapshot(i)
  nc_close(nc)
  nc <- NULL
  if (!file.rename(tmp, output)) stop("Could not save ", output)
  message("Saved ", normalizePath(output))
}

download_snowcast()
`;
}
