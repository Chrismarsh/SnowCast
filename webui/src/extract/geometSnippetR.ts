import { geoBasename, geoLabel, type GeoSeries, type GeoSource } from './geometSnippet';
import { running } from './geometTimes';
import { rString, rVector } from './rScript';

/** Generate a standalone ncdf4 script for the same WCS selection as the Python script. */
export function geoRSnippet(product: GeoSource, bounds: number[], size: [number, number],
                            run: string | null, series: GeoSeries[], convert: boolean): string {
  const times = [...new Set(series.flatMap(s => s.times))].sort();
  const indices = new Map(times.map((t, i) => [t, i + 1]));
  const difference = run && convert && series.some(s => running(s.field));
  const fields = series.map(({ field, times: stamps, previous }) => {
    const { name, id, title, unit, processing } = field;
    const slots = stamps.length === times.length ? 'seq_along(times)' : rVector(stamps.map(t => indices.get(t)!));
    const change = difference && running(field);
    const units = change ? (processing === 'energy' ? 'W m-2' : 'mm') : unit;
    const kind = change ? processing : running(field) ? 'raw' : '';
    return `  list(name = ${rString(name)}, coverage = ${rString(id)},
       title = ${rString(title)}, units = ${rString(units)}, slots = ${slots}${kind
      ? `,\n       kind = ${rString(kind)}${change ? ', prior = ' + rString(previous ?? '') : ''}` : ''})`;
  });

  const shift = typeof product === 'string' ? 0 : product.offset ?? 0;
  const readers = typeof product === 'string' ? undefined : product.readers;
  return `# install.packages(${readers ? 'c("ncdf4", "terra")' : '"ncdf4"'})
library(ncdf4)

# Download ${geoLabel(product)} regional data from MSC GeoMet to this working directory.
output <- ${rString(geoBasename(product) + '.nc')}
bounds <- ${rVector(bounds)}  # west, south, east, north
nx <- ${size[0]}
ny <- ${size[1]}
${run ? 'run <- ' + rString(run) + '  # UTC forecast initialization\n' : ''}
# UTC valid times. Each field's slots index this shared axis, starting at 1.
times <- c(
  ${times.map(rString).join(',\n  ')}
)
fields <- list(
${fields.join(',\n')}
)

seconds <- function(x) as.numeric(as.POSIXct(x, format = "%Y-%m-%dT%H:%M:%SZ", tz = "UTC"))
centres <- function(a, b, n) a + (seq_len(n) - 0.5) * (b - a) / n
lon <- centres(bounds[1], bounds[3], nx)
lat <- centres(bounds[2], bounds[4], ny)

${readers?.r ?? `read_tile <- function(coverage, valid) {${shift ? `
  # The WCS request and response use shifted longitudes for this grid.
  offset <- ${shift}
  bounds[c(1, 3)] <- bounds[c(1, 3)] + offset` : ''}
  b <- format(bounds, scientific = FALSE, trim = TRUE, digits = 16, decimal.mark = ".")
  url <- paste0(
    "https://geo.weather.gc.ca/geomet?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage",
    "&COVERAGEID=", URLencode(coverage, reserved = TRUE), "&TIME=", valid,${run ? ' "&DIM_REFERENCE_TIME=", run,' : ''}
    "&SUBSETTINGCRS=EPSG:4326&OUTPUTCRS=EPSG:4326",
    "&SUBSET=x(", b[1], ",", b[3], ")&SUBSET=y(", b[2], ",", b[4], ")",
    "&SIZE=x(", nx, ")&SIZE=y(", ny, ")&INTERPOLATION=NEAREST&FORMAT=image/netcdf"
  )
  message(coverage, " ", valid)
  path <- tempfile(fileext = ".nc")
  on.exit(unlink(path))
  status <- download.file(url, path, method = "libcurl", mode = "wb", quiet = TRUE)
  # GeoMet can return an XML error with HTTP 200 instead of a classic NetCDF.
  if (status != 0 || !identical(readBin(path, "raw", 3), charToRaw("CDF")))
    stop("No NetCDF data for ", coverage, " at ", valid, ". Refresh the selection.")

  tile <- nc_open(path)
  on.exit(nc_close(tile), add = TRUE, after = FALSE)
  check <- function(axis, expected) {
    actual <- ncvar_get(tile, axis)
    if (length(actual) != length(expected) || any(!is.finite(actual)) ||
        any(abs(actual - expected) > 1e-8))
      stop("Unexpected ", axis, " grid for ", coverage, " at ", valid)
  }
  check("lon", lon${shift ? ' + offset' : ''})
  check("lat", lat)
  # Match Band1 or one named raster with a singleton time dimension.
  bands <- Filter(function(v) {
    axes <- vapply(v$dim, function(d) d$name, "", USE.NAMES = FALSE)
    identical(axes[1:2], c("lon", "lat")) && prod(v$varsize) == nx * ny
  }, tile$var)
  if (length(bands) != 1) stop("Expected one raster for ", coverage)
  matrix(ncvar_get(tile, bands[[1]]$name, collapse_degen = FALSE), nrow = nx, ncol = ny)
}`}

download_data <- function() {
  old <- options(timeout = max(90, getOption("timeout")),
                 HTTPUserAgent = "SnowCast/1.0 (+https://snowcast.ca)")
  on.exit(options(old))
  target <- tempfile(tmpdir = dirname(output), fileext = ".nc")
  on.exit(unlink(target), add = TRUE)

  # ncdf4 uses x, y, time order in R for a time, lat, lon variable on disk.
  epoch <- "seconds since 1970-01-01 00:00:00"
  time <- ncdim_def("time", epoch, seconds(times))
  dims <- list(ncdim_def("lon", "degrees_east", lon),
               ncdim_def("lat", "degrees_north", lat), time)
  vars <- lapply(fields, function(f) {
    ncvar_def(f$name, f$units, dims, missval = NaN, longname = f$title, prec = "float",
              compression = 4, chunksizes = c(min(nx, 512), min(ny, 512), 1))
  })${run ? `
  vars[[length(vars) + 1]] <- ncvar_def("forecast_reference_time", epoch, list(), prec = "double")` : ''}${difference ? `
  for (f in fields) {
    if (!is.null(f$kind)) {
      vars[[length(vars) + 1]] <- ncvar_def(paste0(f$name, "_interval_seconds"), "s", list(time),
        missval = -1L, prec = "integer",
        longname = paste("Seconds in the interval ending at time for", f$name))
    }
  }` : ''}

  nc <- nc_create(target, vars, force_v4 = TRUE)
  tryCatch({
    ncatt_put(nc, 0, "source", "Environment and Climate Change Canada, GeoMet ${geoLabel(product)}")
    ncatt_put(nc, 0, "license", "https://eccc-msc.github.io/open-data/licence/readme_en/")
    ncatt_put(nc, 0, "grid", "EPSG:4326, nearest neighbour")
    ncatt_put(nc, "time", "timezone", "UTC")${run ? '\n    ncvar_put(nc, "forecast_reference_time", seconds(run))' : ''}

    # Write one slab at a time. Missing slots keep their NetCDF fill value.
    for (f in fields) {
      ncatt_put(nc, f$name, "coverage_id", f$coverage)${run ? '\n      ncatt_put(nc, f$name, "coordinates", "forecast_reference_time")' : ''}${difference ? `
      convert <- !is.null(f$kind)
      if (convert) {
        energy <- f$kind == "energy"
        ncatt_put(nc, f$name, "cell_methods", if (energy) "time: mean" else "time: sum")
        if (!energy) ncatt_put(nc, f$name, "comment",
          "Negative increments within 0.0001 mm of zero set to zero. Larger drops marked missing.")
        # Read a preceding total when the window starts partway through a run.
        previous <- if (nzchar(f$prior)) read_tile(f$coverage, f$prior) else 0
        start <- seconds(if (nzchar(f$prior)) f$prior else run)
      }` : run && !convert ? `
      if (identical(f$kind, "raw"))
        ncatt_put(nc, f$name, "comment", "Accumulated since forecast_reference_time")` : ''}
      for (i in f$slots) {
        value <- read_tile(f$coverage, times[i])${difference ? `
        if (convert) {
          end <- seconds(times[i])
          elapsed <- end - start
          increment <- value - previous
          previous <- value
          start <- end
          if (elapsed == 0) next
          ncvar_put(nc, paste0(f$name, "_interval_seconds"), elapsed, start = i, count = 1)
          if (energy) {
            value <- increment / elapsed
          } else {
            drop <- is.finite(increment) & increment < -0.0001
            if (any(drop)) warning(f$coverage, " at ", times[i], ": ", sum(drop), " drops marked missing")
            increment[drop] <- NA_real_
            value <- pmax(increment, 0)
          }
        }` : ''}
        ncvar_put(nc, f$name, value, start = c(1, 1, i), count = c(nx, ny, 1))
      }
    }
  }, finally = nc_close(nc))
  if (!file.rename(target, output)) stop("Could not save ", output)
  message("Saved ", normalizePath(output))
}

download_data()
`;
}
