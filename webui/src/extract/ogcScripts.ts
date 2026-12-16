import type { Download } from './ogc';
import { rVector } from './rScript';
import type { Result } from './selection';

// GeoMet feature pages can include nested attributes and polygons. Keep the
// raw GeoJSON instead of flattening it to a point table or loading every page
// in memory. Offset advances by the number returned, even on a short page.
export function apiScripts(files: Download[], paged: boolean): Result {
  const urls = files.map(f => f.url);
  const names = files.map(f => f.name);
  const code = `# Python 3, standard library only
from pathlib import Path
from tempfile import mkdtemp
from urllib.request import urlopen
import ${paged ? 'json' : 'shutil'}

folder = Path(mkdtemp(prefix="geomet-", dir="."))
print(folder.resolve())
urls = ${JSON.stringify(urls)}
names = ${JSON.stringify(names)}

for name, url in zip(names, urls):
${paged ? `    offset = 0
    while True:
        with urlopen(url + "&offset=" + str(offset), timeout=120) as response:
            body = response.read()
        page = json.loads(body)
        count = len(page["features"])
        if count == 0:
            break
        path = folder / f"{name}-{offset:08}.geojson"
        path.write_bytes(body)
        print(path, count, "features")
        offset += count
        if not any(link["rel"] == "next" for link in page["links"]):
            break` : `    path = folder / name
    partial = path.with_suffix(".part")
    with urlopen(url, timeout=180) as response, partial.open("wb") as f:
        shutil.copyfileobj(response, f)
    partial.replace(path)
    print(path)`}
`;
  const rCode = `# R${paged ? ' with jsonlite. Install once with install.packages("jsonlite")' : ''}
options(timeout = max(180, getOption("timeout")))
folder <- tempfile("geomet-", tmpdir = ".")
stopifnot(dir.create(folder))
print(normalizePath(folder))
urls <- ${rVector(urls)}
filenames <- ${rVector(names)}

for (i in seq_along(urls)) {
    partial <- file.path(folder, "download.part")
${paged ? `    offset <- 0
    repeat {
        url <- paste0(urls[i], "&offset=", offset)
        stopifnot(download.file(url, partial, mode = "wb", quiet = TRUE) == 0)
        page <- jsonlite::fromJSON(partial, simplifyVector = FALSE)
        stopifnot(identical(page$type, "FeatureCollection"))
        n <- length(page$features)
        if (n == 0) {
            unlink(partial)
            break
        }
        path <- file.path(folder, sprintf("%s-%08d.geojson", filenames[i], offset))
        stopifnot(file.rename(partial, path))
        message(path, "  ", n, " features")
        offset <- offset + n
        if (!any(vapply(page$links, function(x) identical(x$rel, "next"), logical(1)))) break
    }` : `    path <- file.path(folder, filenames[i])
    stopifnot(download.file(urls[i], partial, mode = "wb", quiet = TRUE) == 0)
    stopifnot(file.rename(partial, path))
    print(path)`}
}
`;
  return { code, rCode, count: files.length };
}
