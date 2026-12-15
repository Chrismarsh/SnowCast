import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';
import { hrdpsRSnippet } from './hrdpsR';

const code = hrdpsRSnippet(
  ['TMP_AGL-2m', 'UGRD_AGL-10m', 'APCP-Accum1h_Sfc', 'DLWRF_Sfc'],
  [-117, 53.405, -114, 54.5], '2026-01-01', '2026-01-01',
);

it('pins the archive selection and uses original HRDPS units in R', () => {
  expect(code).toContain('bbox <- c(-117, 53.405, -114, 54.5)');
  expect(code).toContain('field_units <- c("K", "m s-1", "kg m-2", "J m-2")');
  expect(code).toContain('setGDALconfig("GRIB_NORMALIZE_UNITS", "NO")');
  expect(code).toContain('output = "hrdps.nc"');
});

const ready = spawnSync('Rscript', ['--vanilla', '-e',
  'stopifnot(all(c("terra","ncdf4") %in% rownames(installed.packages())))']).status === 0;

// Replace just the network and GRIB decoder, exercising terra's real rotation,
// masked grid window and ncdf4 writer at every selected time.
it.runIf(ready)('downloads each UTC hour across New Year and preserves rotated cells', () => {
  const result = spawnSync('Rscript', ['--vanilla', '-'], { input: `
setwd(tempdir())
urls <- character()
bad_time <- FALSE
download.file <- function(url, ...) {
  urls <<- c(urls, url)
  0L
}
rast <- function(path) {
  hour <- (length(urls) - 1) %/% 4
  r <- terra::rast(ncols = 3, nrows = 2, xmin = -1.5, xmax = 1.5, ymin = -1, ymax = 1,
                   crs = "+proj=ob_tran +o_proj=longlat +o_lon_p=0 +o_lat_p=36.08852 +lon_0=-114.694858 +R=6371229")
  values(r) <- 1:6 + 10 * hour
  time(r) <- as.POSIXct("2026-01-01", tz = "UTC") + (hour + bad_time) * 3600
  r
}
${code}
stopifnot(length(unique(urls)) == 96, length(urls) == 96,
  urls[1] == "https://dd.weather.gc.ca/20251231/WXO-DD/model_hrdps/continental/2.5km/18/006/20251231T18Z_MSC_HRDPS_TMP_AGL-2m_RLatLon0.0225_PT006H.grib2",
  endsWith(urls[96], "/18/005/20260101T18Z_MSC_HRDPS_DLWRF_Sfc_RLatLon0.0225_PT005H.grib2"))
nc <- nc_open("hrdps.nc")
v <- ncvar_get(nc, "tmp_agl_2m")
stopifnot(identical(dim(v), c(2L, 2L, 24L)),
          isTRUE(all.equal(v[, , 24], matrix(c(NA, 235, 231, 232), 2))),
          abs(ncvar_get(nc, "latitude")[2, 1] - 53.41148) < 1e-5,
          abs(ncvar_get(nc, "longitude")[2, 1] + 114.694858) < 1e-5,
          ncatt_get(nc, "ugrd_agl_10m", "GRIB_uvRelativeToGrid")$value == 1,
          ncatt_get(nc, "apcp_accum1h_sfc", "units")$value == "kg m-2",
          ncatt_get(nc, "dlwrf_sfc", "units")$value == "J m-2",
          ncvar_get(nc, "forecast_reference_time")[1] == as.numeric(first) - 21600,
          all(ncvar_get(nc, "time") == as.numeric(first) + (0:23) * 3600))
nc_close(nc)

# Failed reruns leave the last successful file intact.
before <- tools::md5sum("hrdps.nc")
bad_time <- TRUE
stopifnot(inherits(try(download_hrdps(), silent = TRUE), "try-error"),
          identical(before, tools::md5sum("hrdps.nc")))
`, encoding: 'utf8', timeout: 45_000 });
  expect(result.status, result.error?.message ?? result.stderr).toBe(0);
}, 50_000);
