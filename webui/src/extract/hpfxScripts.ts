import { hpfxClip } from './hpfxClip';
import { hpfxFeatures, hpfxHydrometric } from './hpfxFeatures';
import { hpfxPolygons } from './hpfxPolygons';
import type { Listing } from './hpfx';
import { rString, rVector } from './rScript';

// One native file per field/time keeps memory independent of the length of a
// request. Filter exact link targets (never the truncated Apache link text).
export function hpfxScripts({ folders, pattern, patterns, leads, kind }: Listing, bounds?: number[]) {
  const shape = !!bounds && kind === 'Shapefile';
  const stations = bounds && kind === 'CSV' ? hpfxHydrometric(bounds) : undefined;
  const polygons = shape || kind === 'GeoJSON polygons';
  const features = polygons || kind === 'GeoJSON' || kind === 'XML';
  const subset = !bounds || !kind || stations ? undefined : polygons ? hpfxPolygons(shape, bounds)
    : features ? hpfxFeatures(kind, bounds) : hpfxClip(kind, bounds);
  const filters = patterns?.some(p => p !== pattern) ? patterns : undefined;
  const suffixes = leads.length ? leads.map(h => h + '/') : [''];
  const code = `# ECCC HPFX. Download matching files from each selected directory.
import re
import shutil
from pathlib import Path
from tempfile import mkdtemp, TemporaryDirectory
from urllib.error import HTTPError
from urllib.request import urlopen

folders = ${JSON.stringify(folders)}
steps = ${JSON.stringify(suffixes)}
patterns = ${filters ? JSON.stringify(filters) : '[' + JSON.stringify(pattern) + '] * len(folders)'}
output = Path(mkdtemp(prefix="hpfx-", dir="."))
${subset?.python ?? stations?.python ?? ''}
count = 0
for base, pattern in zip(folders, patterns):
    field = re.compile(pattern)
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
        ${stations ? 'matches = station_files(url, matches)\n        ' : ''}if not matches:
            print("No matching files at", url)
            continue
        folder = output / url.split(".ca/", 1)[1]
        folder.mkdir(parents=True, exist_ok=True)
        for name in matches:
            ${shape ? 'if not name.endswith(".shp"):\n                continue\n            ' : ''}print(url + name)
            with TemporaryDirectory(dir=output) as tmp:
                path = Path(tmp) / name
                ${shape ? `for ext in (".shp", ".shx", ".dbf", ".prj"):
                    part = path.with_suffix(ext)
                    with urlopen(url + part.name, timeout=180) as response, part.open("wb") as dest:
                        shutil.copyfileobj(response, dest)` : `with urlopen(url + name, timeout=180) as response, path.open("wb") as dest:
                    shutil.copyfileobj(response, dest)`}
                ${!subset ? 'path.replace(folder / name)' : features ? `tile = path.with_suffix(".subset.${kind === 'XML' ? 'xml' : 'geojson'}")
                if not clip(path, tile):
                    continue
                tile.replace(folder / tile.name)` : `clip(path)
                for tile in path.parent.glob("*.subset.nc"):
                    if tile != path:
                        tile.replace(folder / tile.name)`}
            count += 1
if not count:
    raise RuntimeError("No files. Check your selection${bounds ? ' and download area' : ''}.")
print("Saved", count, "files under", output.resolve())
`;
  const rCode = `# ECCC HPFX. Download matching files from each selected directory.
options(timeout = max(180, getOption("timeout")))
folders <- ${rVector(folders)}
steps <- ${rVector(suffixes)}
patterns <- ${filters ? rVector(filters) : 'rep(' + rString(pattern) + ', length(folders))'}
output <- tempfile("hpfx-", tmpdir = ".")
if (!dir.create(output)) stop("Could not create output directory")
${subset?.r ?? stations?.r ?? ''}
save_one <- function(url, folder, name) {
  message(url, name)
  ${shape ? `if (!endsWith(name, ".shp")) return(FALSE)
  files <- paste0(tools::file_path_sans_ext(name), c(".shp", ".shx", ".dbf", ".prj"))
  tmp <- tempfile()
  dir.create(tmp)
  on.exit(unlink(tmp, recursive = TRUE))
  for (f in files)
    if (download.file(paste0(url, f), file.path(tmp, f), method = "libcurl", mode = "wb", quiet = TRUE) != 0)
      stop("Download failed for ", f)
  path <- file.path(tmp, name)` : `path <- tempfile(fileext = paste0("-", name))
  on.exit(unlink(path))
  if (download.file(paste0(url, name), path, method = "libcurl", mode = "wb", quiet = TRUE) != 0)
    stop("Download failed for ", name)`}
  ${subset ? `extension <- ".subset.${!features ? 'nc' : kind === 'XML' ? 'xml' : 'geojson'}"
  tile <- tempfile(tmpdir = folder, fileext = extension)
  on.exit(unlink(tile), add = TRUE)
  ${features ? 'if (!clip(path, tile)) return(FALSE)' : 'clip(path, tile)'}
  target <- file.path(folder, paste0(${features ? 'tools::file_path_sans_ext(name)' : 'name'}, extension))
  if (!file.rename(tile, target)) stop("Could not save ", name)` :
    'if (!file.copy(path, file.path(folder, name))) stop("Could not save ", name)'}
  TRUE
}

count <- 0
for (i in seq_along(folders)) for (step in steps) {
  url <- paste0(folders[i], step)
  page <- tryCatch(readLines(url, warn = FALSE), error = function(e) {
    message("Cannot read ", url, " ", conditionMessage(e))
    NULL
  })
  if (is.null(page)) next
  links <- gregexpr('(?<=href=")[a-zA-Z0-9][a-zA-Z0-9_.+-]*(?=")', page, perl = TRUE)
  files <- unlist(regmatches(page, links))
  matches <- unique(grep(patterns[i], files, value = TRUE, perl = TRUE))
  ${stations ? 'matches <- station_files(url, matches)\n  ' : ''}if (!length(matches)) {
    message("No matching files at ", url)
    next
  }
  folder <- file.path(output, sub("^https://[^/]+/", "", url))
  dir.create(folder, recursive = TRUE, showWarnings = FALSE)
  for (name in matches) {
    if (save_one(url, folder, name)) count <- count + 1
  }
}
if (!count) stop("No files. Check your selection${bounds ? ' and download area' : ''}.")
message("Saved ", count, " files under ", normalizePath(output))
`;
  return { code, rCode };
}
