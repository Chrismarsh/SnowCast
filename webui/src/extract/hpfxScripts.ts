import type { Listing } from './hpfx';
import { rString, rVector } from './rScript';

// One native file per field/time keeps memory independent of the length of a
// request. Filter exact link targets (never the truncated Apache link text).
export function hpfxScripts({ folders, pattern, leads }: Listing, bounds?: number[]) {
  const suffixes = leads.length ? leads.map(h => h + '/') : [''];
  const code = `# ECCC HPFX. Download matching files from each selected directory.
${bounds ? '# pip install xarray cfgrib netCDF4\nimport xarray as xr\n' : ''}import re
import shutil
from pathlib import Path
from tempfile import mkdtemp, TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import urlopen

folders = ${JSON.stringify(folders)}
steps = ${JSON.stringify(suffixes)}
field = re.compile(${JSON.stringify(pattern)})
output = Path(mkdtemp(prefix="hpfx-", dir="."))
${bounds ? `west, south, east, north = ${JSON.stringify(bounds)}

def clip(path, target):
    # Select geographic cell centres, also on rotated grids.
    with xr.open_dataset(path, engine="cfgrib", backend_kwargs={"indexpath": ""}) as src:
        lon = (src.longitude + 180) % 360 - 180
        inside = ((lon >= west) & (lon <= east) &
                  (src.latitude >= south) & (src.latitude <= north))
        if not inside.any():
            raise ValueError(f"No grid centres inside the selected area for {target.name}")
        tile = src.where(inside, drop=True)
        tile.attrs["source_file"] = target.stem
        tile.to_netcdf(target, engine="netcdf4")
` : ''}
count = 0
for base in folders:
    for step in steps:
        url = base + step
        try:
            with urlopen(url, timeout=60) as response:
                html = response.read().decode("utf-8", errors="replace")
        except HTTPError as exc:
            if exc.code != 404:
                raise
            print("Missing directory", url)
            continue
        names = re.findall(r'href="([a-zA-Z0-9][a-zA-Z0-9_.+-]*)"', html)
        matches = sorted(set(n for n in names if field.search(n)))
        if not matches:
            print("No matching files at", url)
            continue
        folder = output / url.split(".ca/", 1)[1]
        folder.mkdir(parents=True, exist_ok=True)
        for name in matches:
            print(url + name)
            with TemporaryDirectory(dir=output) as tmp:
                path = Path(tmp) / name
                with urlopen(url + name, timeout=180) as response, path.open("wb") as dest:
                    shutil.copyfileobj(response, dest)
                ${bounds ? 'clip(path, folder / (name + ".nc"))' : 'path.replace(folder / name)'}
            count += 1
if not count:
    raise RuntimeError("No files. Check the archive date, field and forecast hours.")
print("Saved", count, "files under", output.resolve())
`;
  const rCode = `# ECCC HPFX. Download matching files from each selected directory.
${bounds ? '# install.packages(c("terra", "ncdf4"))\nlibrary(terra)\nlibrary(ncdf4)\n' : ''}options(timeout = max(180, getOption("timeout")))
folders <- ${rVector(folders)}
steps <- ${rVector(suffixes)}
field <- ${rString(pattern)}
output <- tempfile("hpfx-", tmpdir = ".")
if (!dir.create(output)) stop("Could not create output directory")
${bounds ? `bbox <- ${rVector(bounds)}
setGDALconfig("GRIB_NORMALIZE_UNITS", "NO")

clip <- function(path, target) {
  src <- rast(path)
  if (grepl("RLatLon", path, fixed = TRUE) &&
      !grepl("ob_tran", crs(src, proj = TRUE), fixed = TRUE))
    stop("Check GDAL rotated GRIB2 support")
  # Keep native grid values. Project cell centres, not the raster.
  ll <- project(xyFromCell(src, seq_len(ncell(src))), crs(src), "EPSG:4326")
  lon <- (ll[, 1] + 180) %% 360 - 180
  keep <- lon >= bbox[1] & lon <= bbox[3] & ll[, 2] >= bbox[2] & ll[, 2] <= bbox[4]
  if (!any(keep)) stop("No grid centres inside this area")
  if (nlyr(src) != 1) stop("Use the native option for multi-layer GRIBs")
  rc <- rowColFromCell(src, which(keep))
  x <- min(rc[, 2]):max(rc[, 2])
  y <- max(rc[, 1]):min(rc[, 1])
  cells <- outer(x, (y - 1) * ncol(src), "+")
  pick <- function(v) matrix(v[cells], length(x), length(y))
  tile <- pick(values(src, mat = FALSE))
  tile[!pick(keep)] <- NA_real_

  # Store true lon/lat coordinates, not rotated axes labelled as degrees east/north.
  dims <- list(ncdim_def("x", "", seq_along(x), create_dimvar = FALSE),
               ncdim_def("y", "", seq_along(y), create_dimvar = FALSE))
  vars <- list(ncvar_def("longitude", "degrees_east", dims, prec = "double"),
               ncvar_def("latitude", "degrees_north", dims, prec = "double"),
               ncvar_def("field", units(src)[1], dims, missval = NA_real_,
                         longname = names(src)[1], compression = 4))
  nc <- nc_create(target, vars, force_v4 = TRUE)
  on.exit(nc_close(nc))
  ncatt_put(nc, 0, "source_file", sub("[.]nc$", "", basename(target)))
  if (has.time(src)) ncatt_put(nc, 0, "valid_time", format(time(src)[1], tz = "UTC", usetz = TRUE))
  ncatt_put(nc, "field", "coordinates", "latitude longitude")
  ncvar_put(nc, "longitude", pick(lon))
  ncvar_put(nc, "latitude", pick(ll[, 2]))
  ncvar_put(nc, "field", tile)
}
` : ''}
save_one <- function(url, folder, name) {
  path <- tempfile(fileext = paste0("-", name))
  on.exit(unlink(path))
  message(url, name)
  if (download.file(paste0(url, name), path, method = "libcurl", mode = "wb", quiet = TRUE) != 0)
    stop("Download failed for ", name)
  ${bounds ? 'clip(path, file.path(folder, paste0(name, ".nc")))' :
    'if (!file.copy(path, file.path(folder, name))) stop("Could not save ", name)'}
}

count <- 0
for (base in folders) for (step in steps) {
  url <- paste0(base, step)
  page <- tryCatch(readLines(url, warn = FALSE), error = function(e) {
    message("Cannot read ", url, " ", conditionMessage(e))
    NULL
  })
  if (is.null(page)) next
  links <- gregexpr('(?<=href=")[a-zA-Z0-9][a-zA-Z0-9_.+-]*(?=")', page, perl = TRUE)
  files <- unlist(regmatches(page, links))
  matches <- unique(grep(field, files, value = TRUE, perl = TRUE))
  if (!length(matches)) {
    message("No matching files at ", url)
    next
  }
  folder <- file.path(output, sub("^https://[^/]+/", "", url))
  dir.create(folder, recursive = TRUE, showWarnings = FALSE)
  for (name in matches) {
    save_one(url, folder, name)
    count <- count + 1
  }
}
if (!count) stop("No files. Check the archive date, field and forecast hours.")
message("Saved ", count, " files under ", normalizePath(output))
`;
  return { code, rCode };
}
