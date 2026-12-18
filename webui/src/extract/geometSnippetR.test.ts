import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { geoFields } from './geometFields';
import { geoRSnippet } from './geometSnippetR';

const box = [-116, 50, -114, 51];
const at = (hour: number) => '2026-12-15T' + String(hour).padStart(2, '0') + ':00:00Z';
const gdps = (name: string) => geoFields('GDPS').find(f => f.name === name)!;
const forecast = (convert: boolean) => geoRSnippet('GDPS', box, [2, 1], at(0), [
  { field: gdps('downward_shortwave'), times: [at(2), at(5)], previous: at(1) },
  { field: gdps('precipitation'), times: [at(1), at(2), at(5)] },
  { field: gdps('precipitation_1h'), times: [at(1), at(2), at(5)] },
  { field: gdps('wind_speed_40m'), times: [at(2)] },
], convert);
const analysis = geoRSnippet('HRDPA', box, [2, 1], null, [
  { field: geoFields('HRDPA')[0], times: [at(6), at(12)] },
], false);

it('uses one-based R time slots and quotes field metadata as data', () => {
  expect(forecast(true)).toContain('slots = c(2, 3)');
  expect(forecast(true)).toContain('&DIM_REFERENCE_TIME=');
  expect(forecast(false)).not.toContain('increment <-');
  expect(analysis).not.toContain('DIM_REFERENCE_TIME');
  const field = { ...geoFields('HRDPS')[0], title: 'Temperature")\nstop("oops")' };
  const code = geoRSnippet('HRDPS', box, [2, 1], at(0), [{ field, times: [at(1)] }], false);
  expect(code).toContain('hrdps_geomet.nc');
  expect(code).toContain(JSON.stringify(field.title));
  expect(code).not.toContain('\nstop("oops")');
});

const rReady = spawnSync('Rscript', ['--vanilla', '-e', 'library(ncdf4)']).status === 0;

it.runIf(rReady)('downloads, differences and writes WCS slabs in R, preserving sparse slots and completed files', () => {
  const result = spawnSync('Rscript', ['--vanilla', '-'], { input: `
setwd(tempdir())
calls <- 0
failure <- ""
# Substitute only the HTTP request. Exercise real NetCDF decoding and writing.
download.file <- function(url, destfile, ...) {
  contains <- function(s) grepl(s, url, fixed = TRUE)
  stopifnot(contains("SUBSET=x(-116,-114)&SUBSET=y(50,51)"),
            contains("SIZE=x(2)&SIZE=y(1)"), contains("FORMAT=image/netcdf"))
  if (contains("HRDPA")) stopifnot(!contains("DIM_REFERENCE_TIME"))
  else stopifnot(contains("DIM_REFERENCE_TIME=${at(0)}"))
  hour <- as.numeric(sub(".*&TIME=[^T]+T([0-9]+):.*", "\\\\1", url))
  calls <<- calls + 1
  if (failure == "xml" && hour == 12) {
    writeLines("<Exception>Missing data</Exception>", destfile)
    return(0)
  }
  lat <- if (failure == "grid" && hour == 12) 51 else 50.5
  dims <- list(ncdim_def("lon", "degrees_east", c(-115.5, -114.5)),
               ncdim_def("lat", "degrees_north", lat))
  tile <- nc_create(destfile, ncvar_def("Band1", "unit", dims, missval = -9999))
  value <- hour^2 * if (contains("Shortwave")) 3600 else 1
  other <- if (contains("Precip-Accum&")) c(1, 0.99999, 0.5)[match(hour, c(1, 2, 5))] else NA_real_
  ncvar_put(tile, "Band1", c(value, other))
  nc_close(tile)
  0
}

${forecast(true)}
nc <- nc_open(output)
getvar <- function(name) ncvar_get(nc, name, collapse_degen = FALSE)
matches <- function(actual, expected) {
  # ncdf4 can return NA or NaN for a missing slot, with a dim attribute for 1-D arrays.
  stopifnot(identical(is.na(as.numeric(actual)), is.na(expected)))
  all(actual[!is.na(actual)] == expected[!is.na(expected)])
}
stopifnot(calls == 10, identical(dim(getvar("precipitation")), c(2L, 1L, 3L)),
          ncvar_get(nc, "forecast_reference_time") == seconds(run),
          ncatt_get(nc, "downward_shortwave", "units")$value == "W m-2",
          all(ncvar_get(nc, "time") == seconds(times)),
          all(is.na(getvar("downward_shortwave")[2,1,])),
          matches(getvar("downward_shortwave")[1,1,], c(NA_real_, 3, 7)),
          matches(getvar("downward_shortwave_interval_seconds"), c(NA_integer_, 3600L, 10800L)),
          all(getvar("precipitation")[1,1,] == c(1, 3, 21)),
          matches(getvar("precipitation")[2,1,], c(1, 0, NA_real_)),
          all(getvar("precipitation_1h")[1,1,] == c(1, 4, 25)),
          matches(getvar("wind_speed_40m")[1,1,], c(NA_real_, 4, NA_real_)))
nc_close(nc)

calls <- 0
${forecast(false)}
nc <- nc_open(output)
stopifnot(calls == 9, ncatt_get(nc, "downward_shortwave", "units")$value == "J/m²",
          all(abs(getvar("precipitation")[2,1,] - c(1, .99999, .5)) < 1e-6),
          matches(getvar("downward_shortwave")[1,1,], c(NA_real_, 14400, 90000)))
nc_close(nc)

${analysis}
nc <- nc_open(output)
stopifnot(!"forecast_reference_time" %in% names(nc$var),
          all(getvar("precipitation_6h_final")[1,1,] == c(36, 144)))
nc_close(nc)
original <- tools::md5sum(output)
before <- list.files()
for (failure in c("xml", "grid")) {
  error <- try(download_data(), silent = TRUE)
  stopifnot(inherits(error, "try-error"), identical(original, tools::md5sum(output)),
            identical(before, list.files()))
}
`, encoding: 'utf8', timeout: 25_000 });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
}, 30_000);
