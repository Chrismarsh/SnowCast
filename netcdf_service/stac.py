"""A browsable STAC catalogue backed by the same rolling manifests as exports.

QGIS Browser resolves the relative navigation links against the document URL.
Only asset URLs point to the public v3 server. No client URL, Host header or
publisher-supplied href is used to locate a file.
"""

from datetime import datetime, timezone
from pathlib import Path
import re

from .cogs import _manifest
from .common import Invalid


_VERSION = "1.1.0"
_COG = "image/tiff; application=geotiff; profile=cloud-optimized"
_PROJECT = r"[a-z][a-z0-9_-]{0,63}"
_FIELD = r"[a-zA-Z_][a-zA-Z0-9_]*"
_PATH = re.compile(rf"({_PROJECT})-({_FIELD})/(collection|[A-Za-z0-9_-]+)\.json")


def _link(rel, href, title=None):
    link = {"rel": rel, "href": href, "type": "application/geo+json" if rel == "item" else "application/json"}
    if title:
        link["title"] = title
    return link


def _read(path):
    # Unpublished projects and catalogues being replaced should not prevent
    # other projects from being browsed. _manifest enforces size and local paths.
    try:
        return _manifest(path)
    except (Invalid, KeyError, OSError, RuntimeError, TypeError, ValueError):
        return {}


def _records(variable, item):
    name = variable["id"]
    pattern = re.compile(rf"cogs/{name}/([A-Za-z0-9_-]+)\.tif")
    for asset in variable.get("assets", []):
        if not isinstance(asset, dict) or not isinstance(asset.get("path"), str):
            continue
        # STAC geometry and bounding boxes are always in lon/lat.
        if asset.get("projection") != "EPSG:4326":
            continue
        match = pattern.fullmatch(asset["path"])
        if not match or match[1] == "collection" or (item and match[1] != item):
            continue
        bbox = asset.get("bounds")
        if not (isinstance(bbox, list) and len(bbox) == 4 and all(type(n) in (int, float) for n in bbox)
                and -180 <= bbox[0] < bbox[2] <= 180 and -90 <= bbox[1] < bbox[3] <= 90):
            continue
        try:
            dt = datetime.fromisoformat(asset["datetime"].replace("Z", "+00:00"))
            if dt.tzinfo is None:
                continue
            stamp = dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")
        except (AttributeError, KeyError, OverflowError, TypeError, ValueError):
            continue
        yield stamp, match[1], bbox, asset["path"]


def _title(title, stamp):
    return f"{stamp[:10]} {stamp[11:16]} UTC · {title}"


def _collection(identity, title, records):
    records.sort(reverse=True)
    west, south, east, north = zip(*(record[2] for record in records))
    links = [_link("root", "../catalog.json"), _link("parent", "../catalog.json")]
    links.extend(_link("item", stem + ".json", _title(title, stamp)) for stamp, stem, _, _ in records)
    return {
        "stac_version": _VERSION, "type": "Collection", "id": identity, "title": title,
        "description": f"Published SnowCast model grids for {title}.",
        # The publication manifest does not specify an SPDX license.
        "license": "other",
        "extent": {
            "spatial": {"bbox": [[min(west), min(south), max(east), max(north)]]},
            "temporal": {"interval": [[records[-1][0], records[0][0]]]},
        },
        "links": links,
    }


def _item(project, identity, title, record):
    stamp, stem, bbox, path = record
    title = _title(title, stamp)
    w, s, e, n = bbox
    return {
        "stac_version": _VERSION, "type": "Feature", "id": f"{identity}-{stem}",
        "collection": identity, "bbox": bbox,
        "geometry": {"type": "Polygon", "coordinates": [[[w, s], [e, s], [e, n], [w, n], [w, s]]]},
        "properties": {"datetime": stamp, "title": title},
        "links": [_link("root", "../catalog.json"), _link("parent", "collection.json"),
                  _link("collection", "collection.json")],
        "assets": {"data": {"href": f"https://snowcast.ca/v3/data/{project}/{path}",
                            "type": _COG, "title": title, "roles": ["data"]}},
    }


def document(root: Path, path: str) -> dict | None:
    """Return one STAC resource, or None for unknown or expired resources."""
    route = _PATH.fullmatch(path)
    if not route and path != "catalog.json":
        return None
    root = root.resolve()
    site = _read(root / "site.json")
    if not isinstance(site.get("domains"), list):
        return None
    links = [_link("root", "catalog.json")]
    for entry in site["domains"]:
        if not isinstance(entry, dict) or entry.get("available", True) is not True:
            continue
        project = entry.get("id")
        if not isinstance(project, str) or not re.fullmatch(_PROJECT, project) or (route and project != route[1]):
            continue
        relative = f"data/{project}/catalog.json"
        if entry.get("catalogue") != relative:
            continue
        catalogue = _read(root / relative)
        domain = catalogue.get("domain")
        if (not isinstance(domain, dict) or domain.get("id") != project
                or not isinstance(catalogue.get("variables"), list)):
            continue
        for variable in catalogue["variables"]:
            if not isinstance(variable, dict) or not isinstance(variable.get("assets"), list):
                continue
            field = variable.get("id")
            if not isinstance(field, str) or not re.fullmatch(_FIELD, field) or (route and field != route[2]):
                continue
            identity = f"{project}-{field}"
            title = f"{entry.get('name') or project} · {variable.get('title') or field}"
            if variable.get("unit"):
                title += f" ({variable['unit']})"
            item = route[3] if route and route[3] != "collection" else None
            records = _records(variable, item)
            if not route:
                if next(records, None):
                    links.append(_link("child", f"{identity}/collection.json", title))
            elif item:
                record = next(records, None)
                return _item(project, identity, title, record) if record else None
            else:
                available = list(records)
                return _collection(identity, title, available) if available else None
    if route:
        return None
    return {
        "stac_version": _VERSION, "type": "Catalog", "id": "snowcast", "title": "SnowCast",
        "description": "SnowCast model grids by project, variable and UTC time.", "links": links,
    }
