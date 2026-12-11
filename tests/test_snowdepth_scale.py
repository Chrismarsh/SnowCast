"""Depth follows the snow-scale policy using its own physical metre values."""
import numpy as np
import pytest

from snowcast_runner import colour_scale, publish_cogs as publisher
from snowcast_runner.project import load_project
from snowcast_runner.site import publish_project
from test_colour_scale import raster
from test_project_runner import project_file, change


def depth(folder, values, stamp='20261101T230000', **kwargs):
    return raster(folder, values, stamp, variable='snowdepthavg', **kwargs)


def publish(source, output, **kwargs):
    kwargs.setdefault('ranges', {'snowdepthavg': [0, 1]})
    return next(v for v in publisher.publish([source], output, **kwargs)['variables']
                if v['id'] == 'snowdepthavg')


def test_depth_uses_positive_cells_in_metres_and_excludes_outliers(tmp_path):
    source = depth(tmp_path, [0] * 1000 + [2.1] * 23 + [1000])
    bound = colour_scale.snowdepth_upper_bound(source, 95, .5)
    assert bound['upper_m'] == 2.5
    assert bound['valid_cells'] == 1024 and bound['snow_cells'] == 24
    assert 'upper_mm' not in bound and 'step_mm' not in bound


def test_depth_applies_masks_and_scale_offset_before_excluding_zeros(tmp_path):
    values = np.full(1024, -9999.)
    values[:8] = [0, 5, 10, -10, -100, np.nan, np.inf, 1000]
    mask = np.full(1024, 255); mask[7] = 0
    source = depth(tmp_path, values, scale=.1, offset=1, mask=mask)
    bound = colour_scale.snowdepth_upper_bound(source, 95, .5)
    assert bound['upper_m'] == 2
    assert bound['valid_cells'] == 4 and bound['snow_cells'] == 3


@pytest.mark.parametrize('mode', ['rolling', 'seasonal', 'fixed'])
def test_depth_inherits_only_shared_swe_settings_and_can_override(mode):
    swe = {'mode': mode, 'percentile': 90, 'window_days': 28, 'step_mm': 400}
    assert colour_scale.snowdepth_scale_config(None, swe) == {
        'mode': mode, 'percentile': 90, 'window_days': 28, 'step_m': .5}
    assert colour_scale.snowdepth_scale_config({'mode': 'rolling', 'window_days': 7, 'step_m': .25}, swe) == {
        'mode': 'rolling', 'percentile': 90, 'window_days': 7, 'step_m': .25}


def test_swe_depth_and_temperature_keep_independent_values_and_histories(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    raster(source, [850] * 1024)
    depth(source, [2.1] * 1024)
    raster(source, [-8] * 1024, variable='t')
    variables = {v['id']: v for v in publisher.publish([source], output,
        swe_scale={'window_days': 28}, ranges={'snowdepthavg': [0, 1]})['variables']}
    assert variables['swe']['range'] == [0, 1000]
    assert variables['snowdepthavg']['range'] == [0, 2.5]
    assert variables['t']['range'] == [-25, 10] and 'range_policy' not in variables['t']
    swe = variables['swe']['range_policy']; sd = variables['snowdepthavg']['range_policy']
    assert swe['window_days'] == sd['window_days'] == 28
    assert swe['history'][0]['upper_mm'] == 1000
    assert sd['history'][0]['upper_m'] == 2.5


def test_depth_grows_corrects_and_shrinks_after_inherited_window_despite_pruning(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    options = {'days': 1, 'weekly_days': 0, 'swe_scale': {'window_days': 28}}
    original = depth(source, [3.2] * 1024)
    peak = publish(source, output, **options)
    assert peak['range'] == [0, 3.5]
    original.unlink()
    depth(source, [5.1] * 1024, '20261102T230000')
    assert publish(source, output, **options)['range'] == [0, 5.5]
    assert not (output / peak['assets'][0]['path']).exists()
    depth(source, [.2] * 1024, '20261102T230000')
    assert publish(source, output, **options)['range'] == [0, 3.5]
    depth(source, [.2] * 1024, '20261128T230000')
    assert publish(source, output, **options)['range'] == [0, 3.5]
    depth(source, [.2] * 1024, '20261129T230000')
    assert publish(source, output, **options)['range'] == [0, 1]


def test_missing_depth_holds_range_and_snow_free_depth_allows_melt(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    depth(source, [3.2] * 1024)
    publish(source, output)
    # Another variable advances the model day; no new depth is not evidence of melt.
    raster(source, [0] * 1024, '20261201T230000')
    assert publish(source, output)['range'] == [0, 3.5]
    depth(source, [-9999] * 1024, '20261201T230000')
    assert publish(source, output)['range'] == [0, 3.5]
    depth(source, [0] * 1024, '20261202T230000')
    assert publish(source, output)['range'] == [0, 1]


def test_depth_resets_each_september_and_seasonal_mode_can_still_only_rise(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    depth(source, [4.1] * 1024, '20270501T230000')
    assert publish(source, output, snowdepth_scale={'mode': 'seasonal'})['range'] == [0, 4.5]
    depth(source, [0] * 1024, '20270831T230000')
    assert publish(source, output, snowdepth_scale={'mode': 'seasonal'})['range'] == [0, 4.5]
    depth(source, [.1] * 1024, '20270901T230000')
    assert publish(source, output, snowdepth_scale={'mode': 'seasonal'})['range'] == [0, 1]


def test_upgrade_seeds_existing_depth_cog_without_reencoding_and_then_reuses_stats(tmp_path, monkeypatch):
    source, output = tmp_path / 'input', tmp_path / 'site'
    original = depth(source, [2.1] * 1024)
    old = publish(source, output, snowdepth_scale={'mode': 'fixed'})
    assert old['range'] == [0, 1] and 'range_policy' not in old
    cog = output / old['assets'][0]['path']
    before = cog.read_bytes(), cog.stat().st_mtime_ns
    original.unlink()
    monkeypatch.setattr(publisher, 'convert', lambda *a: pytest.fail('Existing COG was reencoded'))
    new = publish(source, output)
    assert new['range'] == [0, 2.5]
    assert (cog.read_bytes(), cog.stat().st_mtime_ns) == before
    assert new['assets'][0]['snowdepth_display_bound']['upper_m'] == 2.5
    monkeypatch.setattr(colour_scale, 'snowdepth_upper_bound', lambda *a: pytest.fail('Depth was rescanned'))
    assert publish(source, output) == new


def test_depth_backfill_measures_unretained_originals_without_extra_cogs(tmp_path, monkeypatch):
    source, output = tmp_path / 'input', tmp_path / 'site'
    depth(source, [3.1] * 1024)
    depth(source, [.8] * 1024, '20261120T230000')
    result = publish(source, output, days=1, weekly_days=0)
    assert result['range'] == [0, 3.5]
    assert len(list(output.rglob('*.tif'))) == 1
    assert len(result['range_policy']['history']) == 2
    monkeypatch.setattr(colour_scale, 'snowdepth_upper_bound', lambda *a: pytest.fail('Backfill was rescanned'))
    assert publish(source, output, days=1, weekly_days=0) == result


def test_depth_setting_changes_invalidate_statistics_but_not_cogs(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    depth(source, [1.1] * 920 + [3.2] * 104)
    result = publish(source, output, snowdepth_scale={'percentile': 50})
    assert result['range'] == [0, 1.5]
    cog = output / result['assets'][0]['path']; before = cog.stat().st_mtime_ns
    result = publish(source, output, snowdepth_scale={'percentile': 95, 'step_m': .25})
    assert result['range'] == [0, 3.25]
    assert result['assets'][0]['snowdepth_display_bound']['step_m'] == .25
    assert cog.stat().st_mtime_ns == before
    fixed = publish(source, output, ranges={'snowdepthavg': [.2, 1.3]}, snowdepth_scale={'mode': 'fixed'})
    assert fixed['range'] == [.2, 1.3] and 'range_policy' not in fixed


def test_decimal_depth_steps_do_not_creep_on_republish(tmp_path):
    source, output = tmp_path / 'input', tmp_path / 'site'
    depth(source, [.29] * 1024)
    for _ in range(3):
        result = publish(source, output, ranges={'snowdepthavg': [0, .3]},
                         snowdepth_scale={'mode': 'seasonal', 'step_m': .1})
        assert result['range'] == [0, .3]


def test_failed_depth_statistics_leave_previous_catalogue_intact(tmp_path, monkeypatch):
    source, output = tmp_path / 'input', tmp_path / 'site'
    depth(source, [2.1] * 1024); publish(source, output)
    before = (output / 'catalog.json').read_bytes()
    depth(source, [3.1] * 1024)
    def fail(*args):
        raise OSError('depth read failed')
    monkeypatch.setattr(colour_scale, 'snowdepth_upper_bound', fail)
    with pytest.raises(OSError, match='depth read failed'):
        publish(source, output)
    assert (output / 'catalog.json').read_bytes() == before


def test_project_depth_options_reach_publisher(project_file, tmp_path):
    change(project_file, lambda raw: raw.update(display={
        'ranges': {'snowdepthavg': [0, 1]}, 'swe_scale': {'window_days': 28},
        'snowdepth_scale': {'step_m': .25}}))
    project = load_project(project_file)
    depth(project.work / 'postprocess/tiff', [2.1] * 1024)
    result = publish_project(project, tmp_path / 'site')['variables'][0]
    assert result['range'] == [0, 2.25]
    assert result['range_policy']['window_days'] == 28
    assert result['range_policy']['minimum_upper_m'] == 1


@pytest.mark.parametrize('bad', [[], True, {'step_mm': 200}, {'mode': 'auto'},
    {'step_m': 0}, {'step_m': -.5}, {'step_m': True}, {'step_m': '0.5'},
    {'step_m': float('nan')}, {'step_m': float('inf')}, {'percentile': 0}, {'window_days': 0}])
def test_invalid_depth_settings_fail_before_creating_work(project_file, bad):
    change(project_file, lambda raw: raw.update(display={'snowdepth_scale': bad}))
    with pytest.raises(ValueError, match='display.snowdepth_scale'):
        load_project(project_file)
    assert not (project_file.parent / 'work').exists()
