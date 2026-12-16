import { rString } from './rScript';

// The Climate WCS uses named bands instead of TIME. Query one band per tile
// (the same streaming loop as Weather). Some climate NetCDF tiles have
// inconsistent coordinate arrays, so use the GeoTIFF transform instead.
// https://eccc-msc.github.io/open-data/msc-geomet/wcs_en/#geomet-climate
export function climateReaders(bands: Record<string, number>) {
  const lengths = Object.entries(bands).map(([id, n]) => `${rString(id)} = ${n}`).join(', ');
  return {
    python: `from rasterio.io import MemoryFile
from rasterio.transform import from_bounds

# Number of date characters in each band name. A fixed-period summary
# is a single unnamed band, indexed in the output by the period start.
band_width = ${JSON.stringify(bands)}

def read(coverage, valid):
    params = dict(SERVICE="WCS", VERSION="2.0.1", REQUEST="GetCoverage",
                  COVERAGEID=coverage, SUBSETTINGCRS="EPSG:4326", OUTPUTCRS="EPSG:4326",
                  SUBSET=[f"x({west},{east})", f"y({south},{north})"],
                  SIZE=[f"x({width})", f"y({height})"],
                  INTERPOLATION="NEAREST", FORMAT="image/tiff")
    if band_width[coverage]:
        params["RANGESUBSET"] = "B" + valid[:band_width[coverage]]
    url = "https://geo.weather.gc.ca/geomet-climate?" + urlencode(params, doseq=True, safe="(),:/")
    print(coverage, valid)
    request = Request(url, headers={"User-Agent": "SnowCast/1.0 (+https://snowcast.ca)"})
    with urlopen(request, timeout=90) as response:
        data = response.read()
    with MemoryFile(data) as mem, mem.open() as tile:
        expected = from_bounds(west, south, east, north, width, height)
        if tile.count != 1 or tile.shape != (height, width) or not tile.transform.almost_equals(expected):
            raise ValueError(f"Unexpected climate grid for {coverage} at {valid}")
        # GeoTIFF rows start at the north edge. Output latitude is ascending.
        return tile.read(1, masked=True).astype("float32").filled(np.nan)[::-1]`,
    r: `# Fixed-period summaries have no date band. Label them with the period start.
band_width <- c(${lengths})

read_tile <- function(coverage, valid) {
  b <- format(bounds, scientific = FALSE, trim = TRUE, digits = 16, decimal.mark = ".")
  k <- band_width[[coverage]]
  url <- paste0(
    "https://geo.weather.gc.ca/geomet-climate?SERVICE=WCS&VERSION=2.0.1&REQUEST=GetCoverage",
    "&COVERAGEID=", URLencode(coverage, reserved = TRUE),
    if (k) paste0("&RANGESUBSET=B", substr(valid, 1, k)) else "",
    "&SUBSETTINGCRS=EPSG:4326&OUTPUTCRS=EPSG:4326",
    "&SUBSET=x(", b[1], ",", b[3], ")&SUBSET=y(", b[2], ",", b[4], ")",
    "&SIZE=x(", nx, ")&SIZE=y(", ny, ")&INTERPOLATION=NEAREST&FORMAT=image/tiff"
  )
  message(coverage, " ", valid)
  path <- tempfile(fileext = ".tif")
  on.exit(unlink(path))
  download.file(url, path, method = "libcurl", mode = "wb", quiet = TRUE)
  tile <- terra::rast(path)
  if (terra::nlyr(tile) != 1 || ncol(tile) != nx || nrow(tile) != ny ||
      any(abs(as.vector(terra::ext(tile)) - bounds[c(1,3,2,4)]) > 1e-7))
    stop("Unexpected climate grid for ", coverage, " at ", valid)
  # Fill columns of the (longitude, latitude) matrix from south to north.
  matrix(terra::values(tile, mat = FALSE), nrow = nx)[, ny:1, drop = FALSE]
}`,
  };
}
