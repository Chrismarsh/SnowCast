"""STAC metadata must need only the current, local SnowCast manifests."""

import json
from urllib.parse import urljoin

import pytest

from netcdf_service.stac import document


@pytest.fixture
def publication(tmp_path):
    # No TIFFs here. Browsing the catalogue must not open or stat the rasters.
    entry = {"id": "western-cordillera", "name": "Western Cordillera", "available": True,
             "catalogue": "data/western-cordillera/catalog.json"}
    site = {"version": 1, "domains": [entry]}
    (tmp_path / "site.json").write_text(json.dumps(site))
    path = tmp_path / entry["catalogue"]
    path.parent.mkdir(parents=True)
    assets = [
        {"path": f"cogs/swe/2026110{day}T230000-352a9e38608bde563330-float32-v1.tif",
         "href": "https://ignored.invalid/raster.tif", "datetime": f"2026-11-0{day}T23:00:00Z",
         "bounds": [-125, 48, -110, 60], "projection": "EPSG:4326"}
        for day in (1, 3, 2)
    ]
    catalog = {"version": 1, "domain": {"id": entry["id"]}, "variables": [
        {"id": "swe", "title": "Snow water equivalent", "unit": "mm", "assets": assets},
        {"id": "t", "title": "Air temperature", "unit": "°C", "assets": []},
    ]}
    path.write_text(json.dumps(catalog))
    return path, catalog


def test_browse_and_open_snowcast_cog(tmp_path, publication):
    base = "https://data.example.org/api/exports/stac/"
    root = document(tmp_path, "catalog.json")
    assert root["type"] == "Catalog" and root["id"] == "snowcast"
    child, = [link for link in root["links"] if link["rel"] == "child"]
    assert child["title"] == "Western Cordillera · Snow water equivalent (mm)"
    assert child["href"] == "western-cordillera-swe/collection.json"
    collection = document(tmp_path, child["href"])
    assert collection["type"] == "Collection"
    assert collection["extent"]["temporal"]["interval"] == [["2026-11-01T23:00:00Z", "2026-11-03T23:00:00Z"]]
    assert collection["extent"]["spatial"]["bbox"] == [[-125, 48, -110, 60]]
    dates = [link for link in collection["links"] if link["rel"] == "item"]
    assert [link["title"][:10] for link in dates] == ["2026-11-03", "2026-11-02", "2026-11-01"]
    uri = urljoin(base + child["href"], dates[0]["href"])
    path = uri.removeprefix(base)
    item = document(tmp_path, path)
    assert item["type"] == "Feature" and item["collection"] == collection["id"]
    assert item["properties"]["datetime"] == "2026-11-03T23:00:00Z"
    assert item["geometry"]["coordinates"] == [[[-125, 48], [-110, 48], [-110, 60], [-125, 60], [-125, 48]]]
    assert {link["rel"]: urljoin(uri, link["href"]) for link in item["links"]} == {
        "root": base + "catalog.json", "parent": base + child["href"], "collection": base + child["href"]}
    asset = item["assets"]["data"]
    assert asset["type"] == "image/tiff; application=geotiff; profile=cloud-optimized"
    assert asset["href"] == ("https://snowcast.ca/v3/data/western-cordillera/cogs/swe/"
                             "20261103T230000-352a9e38608bde563330-float32-v1.tif")
    # Expiring a COG removes its item and its listing on the next request.
    manifest, data = publication
    data["variables"][0]["assets"].pop(1)
    manifest.write_text(json.dumps(data))
    assert document(tmp_path, path) is None
    assert dates[0] not in document(tmp_path, child["href"])["links"]


def test_unknown_routes_and_unpublished_projects(tmp_path, publication):
    for path in ("../catalog.json", "/catalog.json", "other-swe/collection.json", "western-cordillera-t/collection.json",
                 "western-cordillera-swe/../site.json", "western-cordillera-swe/%2fsite.json", "https://example.org/"):
        assert document(tmp_path, path) is None
    site = tmp_path / "site.json"
    data = json.loads(site.read_text())
    entry = data["domains"][0]
    for change in ({"available": False}, {"catalogue": "elsewhere.json"}, {"id": ".."}):
        site.write_text(json.dumps({"version": 1, "domains": [{**entry, **change}]}))
        assert not any(link["rel"] == "child" for link in document(tmp_path, "catalog.json")["links"])
        assert document(tmp_path, "western-cordillera-swe/collection.json") is None
    site.unlink()
    assert document(tmp_path, "catalog.json") is None


def test_invalid_publication_data_is_not_advertised(tmp_path, publication):
    path, catalog = publication
    var = catalog["variables"][0]
    good = var["assets"][0]
    var["assets"] = [{**good, **change} for change in (
        {"path": "cogs/swe/../../elsewhere.tif"}, {"path": "https://example.org/x.tif"},
        {"path": "cogs/t/other.tif"}, {"bounds": [0, 0, 10, 100]}, {"datetime": "2026-11-01"},
        {"projection": "EPSG:3857"},
    )]
    path.write_text(json.dumps(catalog))
    assert document(tmp_path, "western-cordillera-swe/collection.json") is None
    var["assets"] = [good]
    catalog["domain"]["id"] = "other"
    path.write_text(json.dumps(catalog))
    assert document(tmp_path, "western-cordillera-swe/collection.json") is None
    catalog["domain"]["id"] = "western-cordillera"
    alt = tmp_path / "alt.json"
    alt.write_text(json.dumps(catalog))
    path.unlink()
    path.symlink_to(alt)
    assert document(tmp_path, "western-cordillera-swe/collection.json") is None
