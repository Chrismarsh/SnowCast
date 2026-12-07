"""Scientific/statistical behaviour and persistent publication of SWE limits."""
from datetime import datetime, timezone

import numpy as np
import pytest
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_origin

from snowcast_runner import colour_scale, publish_cogs as publisher
from snowcast_runner.project import load_project
from snowcast_runner.site import publish_project
from test_project_runner import project_file, change


def raster(folder, values, stamp='20261101T230000', *, scale=1, offset=0, mask=None):
    folder.mkdir(parents=True, exist_ok=True)
    filename = folder / f'swe-0.001x0.001_{stamp}.tiff'
    data = np.array(values, dtype='float32').reshape(32, 32)
    with rasterio.open(filename, 'w', driver='GTiff', count=1, width=32, height=32,
                       dtype='float32', nodata=-9999, tiled=True, blockxsize=16, blockysize=16,
                       crs='EPSG:4326', transform=from_origin(-116, 52, .001, .001)) as dst:
        dst.write(data, 1)
        dst.scales = (scale,)
        dst.offsets = (offset,)
        if mask is not None:
            dst.write_mask(np.array(mask, dtype='uint8').reshape(data.shape))
    return filename


def publish(source, output, **kwargs):
    return publisher.publish([source], output, **kwargs)['variables'][0]


@pytest.mark.parametrize('value,expected', [(0, 0), (200, 200), (200.01, 400), (599, 600), (600.01, 800)])
def test_outliers_do_not_control_nearest_rank_bound(tmp_path, value, expected):
    values = np.full(1024, value)
    values[:40] = 1e8  # Less than 5%; not a maximum or mean + standard deviation.
    source = raster(tmp_path, values)
    result = colour_scale.swe_upper_bound(source, 95, 200)
    assert result['upper_mm'] == expected
    assert result['valid_cells'] == 1024


def test_exact_percentile_counts_native_cells_across_blocks_and_ignores_overviews(tmp_path):
    values = np.random.default_rng(18).uniform(0, 1800, 1024).astype('float32')
    source = raster(tmp_path, values)
    with rasterio.open(source, 'r+') as dataset:
        dataset.build_overviews([2, 4, 8], Resampling.average)
    for percentile in (5, 50, 95, 100):
        expected = np.ceil(np.quantile(values, percentile / 100, method='inverted_cdf') / 200) * 200
        assert colour_scale.swe_upper_bound(source, percentile, 200)['upper_mm'] == expected


def test_masks_nodata_finite_values_and_physical_scale_offset(tmp_path):
    values = np.full(1024, -9999.)
    values[:10] = [0, 10, 20, 30, 40, 50, -100, np.nan, np.inf, 1e8]
    mask = np.full(1024, 255)
    mask[9] = 0
    source = raster(tmp_path, values, scale=10, offset=100, mask=mask)
    result = colour_scale.swe_upper_bound(source, 95, 200)
    assert result['valid_cells'] == 6
    assert result['upper_mm'] == 600

    # Nodata remains excluded even if a negative scale would make it positive.
    with rasterio.open(source, 'r+') as dataset:
        dataset.scales = (-1,)
    assert colour_scale.swe_upper_bound(source, 95, 200)['valid_cells'] == 7


def test_zero_snow_counts_and_all_invalid_has_no_percentile(tmp_path):
    source = raster(tmp_path, [0] * 1000 + [5000] * 24)
    assert colour_scale.swe_upper_bound(source, 95, 200)['upper_mm'] == 0
    source = raster(tmp_path, [-9999] * 1024)
    bound = colour_scale.swe_upper_bound(source, 95, 200)
    assert bound['upper_mm'] is None and bound['valid_cells'] == 0
    assert publish(source.parent, tmp_path / 'site')['range'] == [0, 400]


def test_seasonal_range_rises_and_survives_melt_revision_and_retention(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [450] * 1024)
    first = publish(source, output, days=1, weekly_days=0)
    assert first['range'] == [0, 600]
    raster(source, [601] * 1024, '20261102T230000')
    second = publish(source, output, days=1, weekly_days=0)
    assert second['range'] == [0, 800]
    assert not (output / first['assets'][0]['path']).exists()
    raster(source, [50] * 1024, '20261102T230000')  # Corrected, smaller same-date SWE.
    assert publish(source, output, days=1, weekly_days=0)['range'] == [0, 800]
    raster(source, [0] * 1024, '20270601T230000')
    melted = publish(source, output, days=1, weekly_days=0)
    assert melted['range'] == [0, 800]
    assert len(melted['assets']) == 1
    assert melted['range_policy']['hydrological_year_start'] == '2026-09-01'


def test_new_season_resets_using_model_date_not_wall_clock(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    now = datetime(2028, 12, 1, tzinfo=timezone.utc)
    raster(source, [1550] * 1024, '20270831T230000')
    assert publish(source, output, now=now)['range'] == [0, 1600]
    raster(source, [100] * 1024, '20270901T230000')
    result = publish(source, output, now=now)
    assert result['range'] == [0, 400]
    assert result['range_policy']['hydrological_year_start'] == '2027-09-01'


def test_existing_cogs_seed_range_without_reencoding_then_cache_statistics(tmp_path, monkeypatch):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [700] * 1024)
    old = publish(source, output, swe_scale={'mode': 'fixed'})
    asset = output / old['assets'][0]['path']
    before = asset.read_bytes(), asset.stat().st_mtime_ns
    # Retained weekly COGs can outlive their original TIFFs.
    for path in source.glob('*'):
        path.unlink()
    result = publish(source, output)
    assert result['range'] == [0, 800]
    assert (asset.read_bytes(), asset.stat().st_mtime_ns) == before
    assert result['assets'][0]['swe_display_bound']['upper_mm'] == 800
    monkeypatch.setattr(colour_scale, 'swe_upper_bound', lambda *a: pytest.fail('Unchanged COG was rescanned'))
    assert publish(source, output) == result


def test_seed_includes_older_retained_dates_and_recomputes_changed_cogs(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [820] * 1024)
    raster(source, [450] * 1024, '20261102T230000')
    assert publish(source, output)['range'] == [0, 1000]
    raster(source, [1201] * 1024, '20261102T230000')
    assert publish(source, output)['range'] == [0, 1400]


def test_fixed_mode_and_configured_floor_and_step(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [850] * 1024)
    result = publish(source, output, ranges={'swe': [0, 200]}, swe_scale={'step_mm': 250})
    assert result['range'] == [0, 1000]
    fixed = publish(source, output, ranges={'swe': [0, 300]}, swe_scale={'mode': 'fixed'})
    assert fixed['range'] == [0, 300] and 'range_policy' not in fixed
    assert publish(source, output, ranges={'swe': [0, 1700]})['range'] == [0, 1800]


def test_changing_percentile_or_step_invalidates_cached_bound(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [100] * 920 + [900] * 104)
    low = publish(source, output, swe_scale={'percentile': 50})
    assert low['range'] == [0, 400]
    high = publish(source, output, swe_scale={'percentile': 95, 'step_mm': 250})
    assert high['range'] == [0, 1000]
    assert high['assets'][0]['swe_display_bound']['step_mm'] == 250


def test_failed_statistics_preserve_old_catalogue(tmp_path, monkeypatch):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [450] * 1024)
    publish(source, output)
    before = (output / 'catalog.json').read_bytes()
    raster(source, [850] * 1024)
    def fail(*args):
        raise OSError('failed raster read')
    monkeypatch.setattr(colour_scale, 'swe_upper_bound', fail)
    with pytest.raises(OSError, match='failed raster read'):
        publish(source, output)
    assert (output / 'catalog.json').read_bytes() == before


def test_projects_have_independent_scales_and_project_options_reach_publisher(project_file, tmp_path):
    project = load_project(project_file)
    raster(project.work / 'postprocess/tiff', [450] * 1024)
    result = publish_project(project, tmp_path / 'site')
    assert result['variables'][0]['range'] == [0, 600]
    change(project_file, lambda r: r.update(display={'ranges': {'swe': [0, 250]}, 'swe_scale': {'mode': 'fixed'}}))
    result = publish_project(load_project(project_file), tmp_path / 'site')
    assert result['variables'][0]['range'] == [0, 250]
    other = tmp_path / 'other-input'
    raster(other, [650] * 1024)
    assert publish(other, tmp_path / 'other-site')['range'] == [0, 800]


@pytest.mark.parametrize('bad', [[], True, {'other': 1}, {'mode': 'auto'}, {'percentile': 0},
    {'percentile': 101}, {'percentile': float('nan')}, {'percentile': True}, {'percentile': '95'},
    {'step_mm': 0}, {'step_mm': -1}, {'step_mm': 0.5}, {'step_mm': True}, {'step_mm': '200'}])
def test_invalid_scale_configuration_fails_before_creating_work(project_file, bad):
    change(project_file, lambda r: r.update(display={'swe_scale': bad}))
    with pytest.raises(ValueError, match='display.swe_scale'):
        load_project(project_file)
    assert not (project_file.parent / 'work').exists()
