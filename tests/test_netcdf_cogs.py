"""Use the real publisher to exercise IDs, sparse timestamps and native COG reads."""

import json

import numpy as np
import pytest
import rasterio
from rasterio.transform import from_origin
import xarray as xr

from netcdf_service import cogs
from netcdf_service.common import Invalid
from snowcast_runner.publish_cogs import publish


@pytest.fixture
def selection(tmp_path):
    for field, day in [("swe", 1), ("swe", 3), ("t", 3)]:
        source = tmp_path / f"{field}-0.001x0.001_2026110{day}T230000.tif"
        with rasterio.open(source, "w", driver="GTiff", count=1, width=520, height=8,
                           dtype="float32", nodata=-9999, crs="EPSG:4326",
                           transform=from_origin(-116, 52, .001, .001)) as out:
            values = np.arange(8 * 520, dtype=np.float32).reshape(8, 520) + day
            values[2, 2] = -9999
            out.write(values, 1)
            out.scales, out.offsets = (.5,), (2,)
    data = tmp_path / "data/test"
    cat = publish([tmp_path], data, domain={"id": "test", "name": "Test"},
                  base_url="https://not-used.invalid/")
    domain = {"id": "test", "name": "Test", "catalogue": "data/test/catalog.json"}
    (tmp_path / "site.json").write_text(json.dumps({"version": 1, "domains": [domain]}))
    # Select past the east edge, including part of the second tile.
    return {"source": "snowcast", "project": "test", "bounds": [-115.9989, 51.9961, -115, 51.9989],
            "fields": [{"id": v["id"], "assets": [a["id"] for a in reversed(v["assets"])]}
                       for v in cat["variables"]]}


def test_sparse_window_and_physical_values(selection, tmp_path):
    assert cogs.plan(selection, tmp_path) == (519 * 3 * 2 * 2 * 4, 3)
    completed = []
    target = tmp_path / "snowcast.nc"
    cogs.write(selection, tmp_path, target, lambda: completed.append(True))
    assert len(completed) == 3
    with xr.open_dataset(target, decode_coords="all") as ds:
        assert ds.sizes == {"time": 2, "y": 3, "x": 519}
        assert ds.time.dt.day.values.tolist() == [1, 3] and ds.time.timezone == "UTC"
        assert ds.swe.units == "mm" and ds.t.units == "°C"
        assert ds.t[0].isnull().all() and ds.swe[:, 1, 1].isnull().all()
        assert ds.swe[0, 0, 0] == (520 + 1 + 1) * .5 + 2
        assert ds.t[1, 2, -1] == (520 * 3 + 519 + 3) * .5 + 2
        np.testing.assert_allclose(ds.x[[0, -1]], [-115.9985, -115.4805])
        np.testing.assert_allclose(ds.y, [51.9985, 51.9975, 51.9965])
        assert ds.swe.encoding["grid_mapping"] == "spatial_ref"
        assert rasterio.CRS.from_wkt(ds.spatial_ref.crs_wkt).to_epsg() == 4326
        np.testing.assert_allclose(np.fromstring(ds.spatial_ref.GeoTransform, sep=" "),
                                   [-115.999, .001, 0, 51.999, 0, -.001])


def test_client_selections_never_specify_files(selection, tmp_path):
    entry = selection["fields"][0]
    for change in ({"project": "../test"}, {"project": "other"}, {"bounds": [0, 0, 1, 1]},
                   {"fields": [dict(entry, path="/etc/passwd")]},
                   {"fields": [dict(entry, assets=["https://example.invalid/"])]},
                   {"fields": [dict(entry, assets=entry["assets"] * 2)]}):
        with pytest.raises(Invalid):
            cogs.plan({**selection, **change}, tmp_path)
    site = tmp_path / "site.json"
    data = json.loads(site.read_text())
    data["domains"][0]["available"] = False
    site.write_text(json.dumps(data))
    with pytest.raises(Invalid):
        cogs.plan(selection, tmp_path)


def test_reject_unsafe_or_stale_published_paths(selection, tmp_path):
    path = tmp_path / "data/test/catalog.json"
    data = json.loads(path.read_text())
    asset = data["variables"][0]["assets"][0]
    original = asset["path"]
    for bad in ("../other/file.tif", "https://example.invalid/file.tif", "cogs/swe/../../file.tif"):
        asset["path"] = bad
        path.write_text(json.dumps(data))
        with pytest.raises(Invalid):
            cogs.plan(selection, tmp_path)
    asset["path"] = original
    path.write_text(json.dumps(data))
    cogs.plan(selection, tmp_path)
    folder = path.parent / "cogs"
    folder.rename(tmp_path / "remote")
    folder.symlink_to(tmp_path / "remote", target_is_directory=True)
    with pytest.raises(Invalid):
        cogs.write(selection, tmp_path, tmp_path / "output.nc", lambda: None)


def test_validate_metadata_against_disk_and_recheck_size(selection, tmp_path, monkeypatch):
    path = tmp_path / "data/test/catalog.json"
    data = json.loads(path.read_text())
    size, count = cogs.plan(selection, tmp_path)
    monkeypatch.setattr(cogs, "MAX_BYTES", size - 1)
    with pytest.raises(Invalid, match="25 MiB"):
        cogs.write(selection, tmp_path, tmp_path / "oversize.nc", lambda: None)
    assert not (tmp_path / "oversize.nc").exists()
    monkeypatch.setattr(cogs, "MAX_BYTES", size)
    # One out-of-date grid in the catalogue must fail before queuing.
    data["variables"][0]["assets"][0]["shape"][1] -= 1
    path.write_text(json.dumps(data))
    with pytest.raises(Invalid, match="matching"):
        cogs.plan(selection, tmp_path)
    # A consistent but stale catalogue must fail against the actual raster.
    for v in data["variables"]:
        for a in v["assets"]:
            a["shape"][1] = 519
    path.write_text(json.dumps(data))
    assert cogs.plan(selection, tmp_path) == (518 * 3 * 2 * 2 * 4, count)
    with pytest.raises(Invalid, match="raster"):
        cogs.write(selection, tmp_path, tmp_path / "stale.nc", lambda: pytest.fail("read stale COG"))


def test_worker_uses_remaining_spool_space_and_recovers(selection, tmp_path, monkeypatch):
    import time
    from netcdf_service import jobs

    def finish(queue):
        job = queue.submit(selection)
        for _ in range(400):
            status = queue.status(job["id"])
            if status["state"] in ("ready", "failed"):
                return status
            time.sleep(.025)
        pytest.fail("Local export did not finish")

    spool = tmp_path / "spool"
    with jobs.Exports(tmp_path, spool) as queue:
        size, _ = cogs.plan(selection, tmp_path)
        # A one-pixel selection fits the raw budget but NetCDF headers need more.
        selection["bounds"] = [-115.9999, 51.9992, -115.9998, 51.9993]
        monkeypatch.setattr(jobs, "MAX_STORAGE", 256)
        assert cogs.plan(selection, tmp_path)[0] < 256 < size
        assert finish(queue)["state"] == "failed"
        assert not list(spool.iterdir())
        monkeypatch.undo()
        result = finish(queue)
        assert result["state"] == "ready" and result["done"] == 3
        name, stream = queue.download(result["id"])
        assert name == "snowcast.nc"
        with stream, xr.open_dataset(stream.name) as ds:
            assert ds.sizes == {"time": 2, "x": 1, "y": 1}
            assert ds.swe.isel(time=0).item() == 2.5
