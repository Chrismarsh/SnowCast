import { rVector } from './rScript';

// Individual hydrometric CSVs carry a station ID but no coordinates. Use the
// station list for the same archive day and exclude province-wide aggregates.
export function hpfxHydrometric(bounds: number[]) {
  const python = `import csv
from io import TextIOWrapper
from urllib.request import urlopen

west, south, east, north = ${JSON.stringify(bounds)}

def station_files(url, matches):
    index = url.split("/csv/")[0] + "/doc/hydrometric_StationList.csv"
    with urlopen(index, timeout=60) as response:
        rows = csv.DictReader(TextIOWrapper(response, encoding="utf-8-sig"))
        stations = {row["ID"]: (float(row["Longitude"]), float(row["Latitude"])) for row in rows}
    keep = []
    for name in matches:
        parts = name.split("_")  # AB_05AA008_hourly_hydrometric.csv
        if len(parts) != 4:
            continue  # Province-wide files have no station ID.
        if parts[1] not in stations:
            print("Skipping unlisted station", parts[1], index)
            continue
        lon, lat = stations[parts[1]]
        if west <= lon <= east and south <= lat <= north:
            keep.append(name)
    return keep
`;
  const r = `bbox <- ${rVector(bounds)}

station_files <- function(url, matches) {
  index <- sub("/csv/.*$", "/doc/hydrometric_StationList.csv", url)
  stations <- read.csv(index, colClasses = "character")
  lon <- as.numeric(stations$Longitude)
  lat <- as.numeric(stations$Latitude)
  inside <- bbox[1] <= lon & lon <= bbox[3] & bbox[2] <= lat & lat <= bbox[4]
  # AB_05AA008_hourly_hydrometric.csv. Skip files for the whole province.
  parts <- strsplit(matches, "_", fixed = TRUE)
  individual <- lengths(parts) == 4L
  ids <- vapply(parts[individual], "[", character(1), 2L)
  missing <- setdiff(ids, stations$ID)
  if (length(missing)) message("Skipping stations absent from ", index, " ", paste(missing, collapse = ", "))
  matches[individual][ids %in% stations$ID[inside]]
}
`;
  return { python, r };
}

// Keep entire station records, including all reported times and any elevation.
// The location in a CaSR watershed file is the published representative point.
export function hpfxFeatures(kind: string, bounds: number[]) {
  const pythonBox = `west, south, east, north = ${JSON.stringify(bounds)}`;
  const rBox = `bbox <- ${rVector(bounds)}`;
  if (kind === 'XML') {
    const python = `import xml.etree.ElementTree as ET

${pythonBox}

def clip(path, target):
    tree = ET.parse(path)
    root = tree.getroot()
    members = root.findall("{*}member")
    if not members:
        raise ValueError("Expected an observation collection")
    kept = 0
    for i, member in enumerate(members):
        # The first member carries the summary metadata, with an empty position.
        pos = member.findtext(".//{*}pos")
        if i == 0 and pos == "":
            continue
        if not pos:
            raise ValueError("Missing weather station position")
        lat, lon = map(float, pos.split())
        if west <= lon <= east and south <= lat <= north:
            kept += 1
        else:
            root.remove(member)
    if not kept:
        return False
    tree.write(target, encoding="utf-8", xml_declaration=True)
    return True
`;
    const r = `# install.packages("xml2")
library(xml2)
${rBox}

clip <- function(path, target) {
  doc <- read_xml(path, options = "NONET")
  members <- xml_find_all(doc, "./om:member")
  if (!length(members)) stop("Expected an observation collection")
  # Keep the initial metadata member with its empty position.
  pos <- xml_text(xml_find_first(members, ".//gml:pos"))
  header <- seq_along(pos) == 1L & pos == ""
  inside <- vapply(strsplit(trimws(pos[!header]), "[[:space:]]+"), function(p) {
    xy <- as.numeric(p)  # GML uses latitude, longitude here.
    if (length(xy) != 2 || any(!is.finite(xy))) stop("Invalid weather station position")
    bbox[1] <= xy[2] && xy[2] <= bbox[3] && bbox[2] <= xy[1] && xy[1] <= bbox[4]
  }, logical(1))
  if (!any(inside)) return(FALSE)
  xml_remove(members[!header][!inside])
  write_xml(doc, target)
  TRUE
}
`;
    return { python, r };
  }

  const python = `import json

${pythonBox}

def clip(path, target):
    with open(path, encoding="utf-8") as src:
        data = json.load(src)
    if data.get("type") != "FeatureCollection":
        raise ValueError("Expected a GeoJSON FeatureCollection")
    keep = []
    for feature in data["features"]:
        geom = feature["geometry"]
        if not geom or geom["type"] != "Point":
            raise ValueError("Expected a GeoJSON point")
        lon, lat = geom["coordinates"][:2]
        if west <= lon <= east and south <= lat <= north:
            keep.append(feature)
    if not keep:
        return False
    data["features"] = keep
    data.pop("bbox", None)
    with open(target, "w", encoding="utf-8") as out:
        json.dump(data, out, ensure_ascii=False)
    return True
`;
  const r = `# install.packages("jsonlite")
library(jsonlite)
${rBox}

clip <- function(path, target) {
  data <- read_json(path, simplifyVector = FALSE)
  if (!identical(data$type, "FeatureCollection") || is.null(data$features))
    stop("Expected a GeoJSON FeatureCollection")
  keep <- vapply(data$features, function(feature) {
    geom <- feature$geometry
    if (!identical(geom$type, "Point")) stop("Expected a GeoJSON point")
    xy <- unlist(geom$coordinates[1:2])
    if (length(xy) != 2 || !is.numeric(xy) || any(!is.finite(xy))) stop("Invalid point coordinates")
    bbox[1] <= xy[1] && xy[1] <= bbox[3] && bbox[2] <= xy[2] && xy[2] <= bbox[4]
  }, logical(1))
  if (!any(keep)) return(FALSE)
  data$features <- data$features[keep]
  data$bbox <- NULL
  write_json(data, target, auto_unbox = TRUE, digits = NA, null = "null")
  TRUE
}
`;
  return { python, r };
}
