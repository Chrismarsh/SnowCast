"""Scientific/statistical behaviour and persistent publication of SWE limits."""
from datetime import datetime, timezone
import json

import numpy as np
import pytest
import rasterio
from rasterio.enums import Resampling
from rasterio.transform import from_origin

from snowcast_runner import colour_scale, publish_cogs as publisher
from snowcast_runner.project import load_project
from snowcast_runner.site import publish_project
from test_project_runner import project_file, change


def raster(folder, values, stamp='20261101T230000', *, scale=1, offset=0, mask=None, dtype='float32', variable='swe'):
    folder.mkdir(parents=True, exist_ok=True)
    filename = folder / f'{variable}-0.001x0.001_{stamp}.tiff'
    data = np.array(values, dtype=dtype).reshape(32, 32)
    with rasterio.open(filename, 'w', driver='GTiff', count=1, width=32, height=32,
                       dtype=dtype, nodata=-9999, tiled=True, blockxsize=16, blockysize=16,
                       crs='EPSG:4326', transform=from_origin(-116, 52, .001, .001)) as dst:
        dst.write(data, 1)
        dst.scales = (scale,)
        dst.offsets = (offset,)
        if mask is not None:
            dst.write_mask(np.array(mask, dtype='uint8').reshape(data.shape))
    return filename


def publish(source, output, **kwargs):
    return publisher.publish([source], output, **kwargs)['variables'][0]


@pytest.mark.parametrize('value,expected', [(0.01, 200), (200, 200), (200.01, 400), (599, 600), (600.01, 800)])
def test_outliers_do_not_control_nearest_rank_bound(tmp_path, value, expected):
    values = np.full(1024, value)
    values[:40] = 1e8  # Less than 5%; not a maximum or mean + standard deviation.
    source = raster(tmp_path, values)
    result = colour_scale.swe_upper_bound(source, 95, 200)
    assert result['upper_mm'] == expected
    assert result['valid_cells'] == 1024
    assert result['snow_cells'] == 1024


def test_exact_percentile_counts_native_cells_across_blocks_and_ignores_overviews(tmp_path):
    values = np.random.default_rng(18).uniform(0, 1800, 1024).astype('float32')
    values[::2] = 0  # Snow-free pixels must not dilute any percentile.
    source = raster(tmp_path, values)
    with rasterio.open(source, 'r+') as dataset:
        dataset.build_overviews([2, 4, 8], Resampling.average)
    for percentile in (5, 50, 95, 100):
        expected = np.ceil(np.quantile(values[values > 0], percentile / 100, method='inverted_cdf') / 200) * 200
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


def test_zero_snow_is_excluded_from_percentile(tmp_path):
    source = raster(tmp_path, [0] * 1000 + [5000] * 24)
    bound = colour_scale.swe_upper_bound(source, 95, 200)
    assert bound['upper_mm'] == 5000
    assert bound['valid_cells'] == 1024
    assert bound['snow_cells'] == 24


@pytest.mark.parametrize('scale,offset,raw_zero,raw_snow', [(10, -100, 10, 60), (-10, 100, 10, -40)])
def test_zeros_are_excluded_after_physical_scale_offset(tmp_path, scale, offset, raw_zero, raw_snow):
    source = raster(tmp_path, [raw_zero] * 1000 + [raw_snow] * 24, scale=scale, offset=offset)
    bound = colour_scale.swe_upper_bound(source, 95, 200)
    assert bound['upper_mm'] == 600  # Positive SWE is 500 mm in both encodings.
    assert bound['valid_cells'] == 1024
    assert bound['snow_cells'] == 24


def test_all_zero_snow_has_zero_bound_but_all_invalid_has_no_bound(tmp_path):
    source = raster(tmp_path, [0] * 1024)
    bound = colour_scale.swe_upper_bound(source, 95, 200)
    assert bound['upper_mm'] == 0 and bound['valid_cells'] == 1024 and bound['snow_cells'] == 0
    source = raster(tmp_path, [-9999] * 1024)
    bound = colour_scale.swe_upper_bound(source, 95, 200)
    assert bound['upper_mm'] is None and bound['valid_cells'] == 0 and bound['snow_cells'] == 0
    assert publish(source.parent, tmp_path / 'site')['range'] == [0, 400]


def test_rolling_range_rises_and_decreases_with_revisions_and_melt(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [450] * 1024)
    first = publish(source, output, days=1, weekly_days=0)
    assert first['range'] == [0, 600]
    raster(source, [601] * 1024, '20261102T230000')
    second = publish(source, output, days=1, weekly_days=0)
    assert second['range'] == [0, 800]
    assert not (output / first['assets'][0]['path']).exists()
    raster(source, [50] * 1024, '20261102T230000')  # Corrected, smaller same-date SWE.
    assert publish(source, output, days=1, weekly_days=0)['range'] == [0, 600]
    raster(source, [0] * 1024, '20270601T230000')
    melted = publish(source, output, days=1, weekly_days=0)
    assert melted['range'] == [0, 400]
    assert len(melted['assets']) == 1
    assert melted['range_policy']['hydrological_year_start'] == '2026-09-01'
    assert melted['range_policy']['mode'] == 'rolling'
    assert melted['range_policy']['window_start'] == '2027-05-12'


def test_rolling_window_keeps_summary_after_cog_pruning_then_expires_on_day_22(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    peak_source = raster(source, [950] * 1024)
    peak = publish(source, output, days=1, weekly_days=0)
    peak_source.unlink()
    raster(source, [50] * 1024, '20261102T230000')
    assert publish(source, output, days=1, weekly_days=0)['range'] == [0, 1000]
    assert not (output / peak['assets'][0]['path']).exists()
    raster(source, [50] * 1024, '20261121T230000')
    day21 = publish(source, output, days=1, weekly_days=0)
    assert day21['range'] == [0, 1000]
    assert day21['range_policy']['history'][0]['datetime'] == '2026-11-01T23:00:00Z'
    raster(source, [50] * 1024, '20261122T230000')
    day22 = publish(source, output, days=1, weekly_days=0)
    assert day22['range'] == [0, 400]
    assert all(h['datetime'] >= '2026-11-02' for h in day22['range_policy']['history'])


def test_backfill_measures_unretained_originals_and_reuses_their_summaries(tmp_path, monkeypatch):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [1201] * 1024, '20261101T230000')
    raster(source, [450] * 1024, '20261120T230000')
    result = publish(source, output, days=1, weekly_days=0)
    assert result['range'] == [0, 1400]
    assert len(result['assets']) == 1  # No extra COG/upload/storage for statistics.
    assert len(list(output.rglob('*.tif'))) == 1
    assert len(result['range_policy']['history']) == 2
    original = colour_scale.swe_upper_bound
    monkeypatch.setattr(colour_scale, 'swe_upper_bound', lambda *a: pytest.fail('Unchanged daily bound was rescanned'))
    assert publish(source, output, days=1, weekly_days=0) == result
    monkeypatch.setattr(colour_scale, 'swe_upper_bound', original)
    raster(source, [50] * 1024, '20261101T230000')
    assert publish(source, output, days=1, weekly_days=0)['range'] == [0, 600]


def test_unretained_float64_statistics_match_float32_cog_values(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    # Float32 rounds this back to exactly 600, so it must not force an 800 limit.
    raster(source, [600.000001] * 1024, dtype='float64')
    raster(source, [450] * 1024, '20261120T230000')
    assert publish(source, output, days=1, weekly_days=0)['range'] == [0, 600]


def test_sources_outside_scale_window_are_not_opened_for_statistics(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [450] * 1024, '20261122T230000')
    (source / 'swe-0.001x0.001_20261101T230000.tiff').write_bytes(b'unreadable old source')
    assert publish(source, output, days=1, weekly_days=0)['range'] == [0, 600]


def test_custom_window_and_archive_peaks_do_not_hold_rolling_scale(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [1401] * 1024, '20261101T230000')
    raster(source, [450] * 1024, '20261120T230000')
    initial = publish(source, output)
    assert initial['range'] == [0, 1600]
    shorter = publish(source, output, swe_scale={'window_days': 7})
    assert len(shorter['assets']) == 2  # November 1 remains a weekly archive COG.
    assert shorter['range'] == [0, 600]
    assert shorter['range_policy']['window_start'] == '2026-11-14'
    longer = publish(source, output, swe_scale={'window_days': 28})
    assert longer['range'] == [0, 1600]
    raster(source, [450] * 1024, '20261122T230000')
    assert publish(source, output)['range'] == [0, 600]


def test_latest_output_per_day_replaces_earlier_peak(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [1401] * 1024, '20261101T120000')
    publish(source, output)
    raster(source, [450] * 1024, '20261101T230000')
    result = publish(source, output)
    assert result['range'] == [0, 600]
    assert len(result['range_policy']['history']) == 1
    assert result['range_policy']['history'][0]['datetime'] == '2026-11-01T23:00:00Z'


def test_missing_data_does_not_imply_melt_but_valid_zero_does(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [1401] * 1024, '20261101T230000')
    publish(source, output)
    raster(source, [-9999] * 1024, '20261201T230000')
    assert publish(source, output)['range'] == [0, 1600]
    raster(source, [0] * 1024, '20261202T230000')
    assert publish(source, output)['range'] == [0, 400]


def test_legacy_annual_range_does_not_pin_new_rolling_range(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [1401] * 1024, '20261101T230000')
    assert publish(source, output, swe_scale={'mode': 'seasonal'})['range'] == [0, 1600]
    raster(source, [0] * 1024, '20270601T230000')
    assert publish(source, output, swe_scale={'mode': 'seasonal'})['range'] == [0, 1600]
    old_catalogue = json.loads((output / 'catalog.json').read_text())
    old_catalogue['variables'][0]['range_policy'].pop('history')  # Original PR format.
    (output / 'catalog.json').write_text(json.dumps(old_catalogue))
    assert publish(source, output)['range'] == [0, 400]


def test_all_originals_missing_still_uses_recent_available_cogs(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [1401] * 1024, '20261101T230000')
    raster(source, [450] * 1024, '20261201T230000')
    publish(source, output, swe_scale={'mode': 'fixed'})
    for path in source.glob('*'):
        path.unlink()
    assert publish(source, output)['range'] == [0, 600]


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


def test_upgrade_recomputes_zero_inclusive_asset_and_history_caches(tmp_path, monkeypatch):
    source, output = tmp_path / 'input', tmp_path / 'site'
    # One unretained source and one retained COG exercise both cache paths.
    raster(source, [0] * 1000 + [850] * 24, '20261101T230000')
    latest_source = raster(source, [0] * 1000 + [650] * 24, '20261102T230000')
    publish(source, output, days=1, weekly_days=0)
    catalogue_path = output / 'catalog.json'
    legacy = json.loads(catalogue_path.read_text())
    variable = legacy['variables'][0]
    variable['range'] = [0, 400]
    for bound in [*variable['range_policy']['history'], variable['assets'][0]['swe_display_bound']]:
        bound.update(version=1, upper_mm=0)
        bound.pop('snow_cells')
    catalogue_path.write_text(json.dumps(legacy))
    latest_source.unlink()  # Recompute the retained date directly from its COG.
    asset_path = output / variable['assets'][0]['path']
    before = asset_path.read_bytes(), asset_path.stat().st_mtime_ns

    upgraded = publish(source, output, days=1, weekly_days=0)
    assert upgraded['range'] == [0, 1000]
    assert (asset_path.read_bytes(), asset_path.stat().st_mtime_ns) == before
    history = upgraded['range_policy']['history']
    assert [h['upper_mm'] for h in history] == [1000, 800]
    assert all(h['version'] == 2 and h['valid_cells'] == 1024 and h['snow_cells'] == 24 for h in history)
    assert upgraded['assets'][0]['swe_display_bound']['upper_mm'] == 800
    monkeypatch.setattr(colour_scale, 'swe_upper_bound', lambda *a: pytest.fail('Upgraded bound was rescanned'))
    assert publish(source, output, days=1, weekly_days=0) == upgraded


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
    {'step_mm': 0}, {'step_mm': -1}, {'step_mm': 0.5}, {'step_mm': True}, {'step_mm': '200'},
    {'window_days': 0}, {'window_days': 367}, {'window_days': 2.5}, {'window_days': True}, {'window_days': '21'}])
def test_invalid_scale_configuration_fails_before_creating_work(project_file, bad):
    change(project_file, lambda r: r.update(display={'swe_scale': bad}))
    with pytest.raises(ValueError, match='display.swe_scale'):
        load_project(project_file)
    assert not (project_file.parent / 'work').exists()
