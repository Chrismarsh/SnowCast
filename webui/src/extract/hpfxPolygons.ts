import { rVector } from './rScript';

// Watersheds are projected shapefiles. Coastal forecasts are geographic
// FeatureCollections with nested risk attributes that must survive clipping.
export function hpfxPolygons(shapefile: boolean, bounds: number[]) {
  const python = `# pip install geopandas
import geopandas as gpd
from shapely.geometry import box
${shapefile ? '' : 'import json\n'}
area = box(*${JSON.stringify(bounds)})

def clip(path, target):
${shapefile ? '    src = gpd.read_file(path).to_crs(4326)' : `    data = json.loads(path.read_text(encoding="utf-8"))
    if not data["features"]:
        return False
    src = gpd.GeoDataFrame(geometry=gpd.read_file(path).geometry)`}
    src.geometry = src.geometry.make_valid()
    tile = gpd.clip(src, area, keep_geom_type=True).sort_index()
    if tile.empty:
        return False
${shapefile ? '    tile.to_file(target, driver="GeoJSON")' : `    keep = []
    for i, shape in tile.geometry.items():
        feature = data["features"][i]
        feature["geometry"] = shape.__geo_interface__
        keep.append(feature)
    data["features"] = keep
    data.pop("bbox", None)
    target.write_text(json.dumps(data), encoding="utf-8")`}
    return True
`;
  const r = `# install.packages(c("terra"${shapefile ? '' : ', "jsonlite"'}))
library(terra)
${shapefile ? '' : 'library(jsonlite)\n'}bbox <- ${rVector(bounds)}

clip <- function(path, target) {
${shapefile ? '  src <- project(vect(path), "EPSG:4326")' : `  data <- read_json(path, simplifyVector = FALSE)
  if (!length(data$features)) return(FALSE)
  src <- vect(path)
  src$source_row <- seq_len(nrow(src))`}
  tile <- crop(makeValid(src), ext(bbox[c(1, 3, 2, 4)]))
  if (!nrow(tile)) return(FALSE)
${shapefile ? '  writeVector(tile, target, filetype = "GeoJSON")' : `  # Replace only geometry so the nested risk fields and validity times stay intact.
  tmp <- tempfile(fileext = ".geojson")
  on.exit(unlink(tmp))
  writeVector(tile, tmp, filetype = "GeoJSON")
  clipped <- read_json(tmp, simplifyVector = FALSE)
  data$features <- lapply(clipped$features, function(part) {
    feature <- data$features[[part$properties$source_row]]
    feature$geometry <- part$geometry
    feature
  })
  data$bbox <- NULL
  write_json(data, target, auto_unbox = TRUE, digits = NA, null = "null")`}
  TRUE
}
`;
  return { python, r };
}
