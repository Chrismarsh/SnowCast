"""Rolling SWE/depth display limits, independent of immutable raster encoding."""
from collections import Counter
from datetime import timedelta
from decimal import Decimal
import math


DEFAULT_SWE_SCALE = {'mode': 'rolling', 'percentile': 95, 'step_mm': 200, 'window_days': 21}
# Version 1 SWE statistics included snow-free pixels. Both variables now use
# the positive-cell calculation, retaining compatibility with SWE version 2.
SNOW_BOUND_VERSION = 2
SCALES = {
    'swe': {'label': 'SWE', 'unit': 'mm', 'config': 'swe_scale', 'bound': 'swe_display_bound'},
    'snowdepthavg': {'label': 'Snow depth', 'unit': 'm', 'config': 'snowdepth_scale',
                     'bound': 'snowdepth_display_bound'},
}


def swe_scale_config(raw=None):
    """Validate both project JSON and direct publisher arguments."""
    return _scale_config(raw, DEFAULT_SWE_SCALE, 'swe')


def snowdepth_scale_config(raw=None, swe_scale=None):
    """Follow SWE's temporal/statistical policy unless depth overrides it.

    Depth is measured from its own raster in metres, never inferred from SWE or
    a snow density. Only mode, percentile and window length are inherited.
    """
    inherited = swe_scale_config(swe_scale)
    defaults = {key: inherited[key] for key in ('mode', 'percentile', 'window_days')}
    return _scale_config(raw, {**defaults, 'step_m': 0.5}, 'snowdepthavg')


def _scale_config(raw, defaults, variable):
    settings = SCALES[variable]
    name, step_key = 'display.' + settings['config'], 'step_' + settings['unit']
    if raw is None:
        raw = {}
    if not isinstance(raw, dict) or set(raw) - defaults.keys():
        raise ValueError(f'{name} must contain only mode, percentile, {step_key} and window_days')
    config = {**defaults, **raw}
    if config['mode'] not in ('rolling', 'seasonal', 'fixed'):
        raise ValueError(f'{name}.mode must be rolling, seasonal or fixed')
    percentile = config['percentile']
    if type(percentile) not in (int, float) or not math.isfinite(percentile) or not 0 < percentile <= 100:
        raise ValueError(f'{name}.percentile must be greater than 0 and at most 100')
    step = config[step_key]
    if variable == 'swe':
        if type(step) is not int or step <= 0:
            raise ValueError(f'{name}.{step_key} must be a positive integer')
    elif type(step) not in (int, float) or not math.isfinite(step) or step <= 0:
        raise ValueError(f'{name}.{step_key} must be a positive finite number in metres')
    if type(config['window_days']) is not int or not 1 <= config['window_days'] <= 366:
        raise ValueError(f'{name}.window_days must be an integer between 1 and 366')
    return config


def scale_start(latest, year_start, config):
    """Inclusive model-day cutoff; never extend into the previous snow season."""
    if config['mode'] == 'seasonal':
        return year_start
    return max(year_start, latest.date() - timedelta(days=config['window_days'] - 1))


def matching_bound(bound, config, variable='swe'):
    step_key = 'step_' + SCALES[variable]['unit']
    return (isinstance(bound, dict) and bound.get('version') == SNOW_BOUND_VERSION
            and bound.get('percentile') == config['percentile']
            and bound.get(step_key) == config[step_key])


def _step_multiple(count, step):
    # Decimal steps such as 0.1 m must not produce 0.30000000000000004, which
    # would advance another step when a seasonal upper bound is reused.
    return float(Decimal(str(count)) * Decimal(str(step)))


def _round_up(value, step):
    return _step_multiple(math.ceil(Decimal(str(value)) / Decimal(str(step))), step)


def swe_upper_bound(path, percentile, step_mm):
    """Positive-cell SWE percentile, rounded upwards in physical millimetres."""
    return _snow_upper_bound(path, percentile, step_mm, 'swe')


def snowdepth_upper_bound(path, percentile, step_m):
    """Positive-cell snow-depth percentile, rounded upwards in physical metres."""
    return _snow_upper_bound(path, percentile, step_m, 'snowdepthavg')


def _snow_upper_bound(path, percentile, step, variable):
    """Exact nearest-rank percentile rounded UP to a physical-unit display step.

    Count positive native-resolution pixels in (0, step], (step, 2*step], ...
    bins. The first bin containing the percentile rank is
    exactly ceil(Q / step) * step; no sorting/holding of the full grid or
    sampling of averaged overviews is needed. Memory holds one raster block
    and a sparse counter (one entry per occupied display interval).

    Snow-free cells are excluded after physical scale/offset conversion, as are
    nodata, explicit masks, NaN/Inf and negative values. Each positive raster cell
    has equal weight, not geographic area weight. Count valid zero cells only
    to distinguish a snow-free raster (upper 0) from missing data (upper None).
    """
    import numpy as np
    import rasterio

    counts = Counter()
    valid_cells = 0
    snow_cells = 0
    with rasterio.open(path) as source:
        for _, window in source.block_windows(1):
            raw = source.read(1, window=window, masked=True)
            values = raw.compressed().astype('float64')
            # Explicit GDAL masks can supersede the nodata-derived mask. Match
            # the viewer by checking both, before physical scale/offset.
            values = values[np.isfinite(values) & (values != source.nodata)]
            with np.errstate(over='ignore', invalid='ignore'):
                # Unretained source TIFFs may be Float64. Match the published
                # Float32 encoding without creating another COG just for stats.
                values = values.astype('float32').astype('float64')
                if source.nodata is not None:
                    values = values[values != float(np.float32(source.nodata))]
                values = values * source.scales[0] + source.offsets[0]
            values = values[np.isfinite(values) & (values >= 0)]
            valid_cells += values.size
            values = values[values > 0]
            snow_cells += values.size
            bins, frequencies = np.unique(np.ceil(values / step), return_counts=True)
            counts.update({float(b): int(n) for b, n in zip(bins, frequencies)})
    upper = 0 if valid_cells else None
    if snow_cells:
        rank = math.ceil(snow_cells * percentile / 100)
        cumulative = 0
        for bin_number, count in sorted(counts.items()):
            cumulative += count
            if cumulative >= rank:
                upper = _step_multiple(bin_number, step)
                if not math.isfinite(upper):
                    raise ValueError(f'{SCALES[variable]["label"]} display limit is not finite: {path}')
                break
    unit = SCALES[variable]['unit']
    return {'version': SNOW_BOUND_VERSION, 'percentile': percentile, 'step_' + unit: step,
            'valid_cells': int(valid_cells), 'snow_cells': int(snow_cells), 'upper_' + unit: upper}


def swe_colour_range(observations, baseline, previous, latest, year_start, config):
    return _snow_colour_range(observations, baseline, previous, latest, year_start, config,
                              'swe', swe_upper_bound)


def snowdepth_colour_range(observations, baseline, previous, latest, year_start, config):
    return _snow_colour_range(observations, baseline, previous, latest, year_start, config,
                              'snowdepthavg', snowdepth_upper_bound)


def _snow_colour_range(observations, baseline, previous, latest, year_start, config, variable, measure):
    """Keep a rolling maximum of daily spatial percentiles, not pooled pixels.

    Observations supply local paths and source hashes; only compact daily bounds
    go into public history. These survive COG/source pruning until their model
    dates leave the window. Revisions replace a day's bound rather than keeping
    its old peak. The latest timestamp wins when a model day has multiple outputs.
    The caller passes previous state only for the same grid and hydrological year.
    """
    settings = SCALES[variable]
    label, unit, bound_key = settings['label'], settings['unit'], settings['bound']
    step_key, upper_key = 'step_' + unit, 'upper_' + unit
    step = config[step_key]
    upper = max(step, _round_up(baseline[1], step))
    cutoff = scale_start(latest, year_start, config).isoformat()
    latest_day = latest.date().isoformat()
    history = {}
    for entry in (previous or {}).get('range_policy', {}).get('history', []):
        day = entry['datetime'][:10]
        if cutoff <= day <= latest_day and matching_bound(entry, config, variable):
            if day not in history or entry['datetime'] > history[day]['datetime']:
                history[day] = entry

    for observation in sorted(observations, key=lambda entry: entry['datetime']):
        stamp = observation['datetime']
        day = stamp[:10]
        if not cutoff <= day <= latest_day:
            continue
        cached = history.get(day)
        if cached and cached['datetime'] > stamp:
            continue
        asset = observation.get('asset')
        bound = asset.get(bound_key) if asset else None
        if not matching_bound(bound, config, variable):
            if (cached and cached['datetime'] == stamp
                    and cached['source_sha256'] == observation['source_sha256']):
                bound = {key: cached[key] for key in ('version', 'percentile', step_key,
                                                     'valid_cells', 'snow_cells', upper_key)}
            else:
                print(f"{label} colour scale: measuring {stamp}…", flush=True)
                bound = measure(observation['path'], config['percentile'], step)
        if asset is not None:
            asset[bound_key] = bound
        history[day] = {'datetime': stamp, 'source_sha256': observation['source_sha256'], **bound}

    valid = [entry[upper_key] for entry in history.values() if entry[upper_key] is not None]
    if valid:
        upper = max(upper, *valid)
    # Missing data is not evidence of melt. With no valid observations anywhere
    # in the window, hold the last range until data resume. A valid all-zero
    # raster *is* evidence of melt and permits returning to the configured floor.
    if previous and (not valid or config['mode'] == 'seasonal'):
        upper = max(upper, _round_up(previous['range'][1], step))

    span = [baseline[0], upper]
    policy = {**config, 'hydrological_year_start': year_start.isoformat(),
              'minimum_upper_' + unit: baseline[1], 'window_start': cutoff,
              'history': [history[day] for day in sorted(history)]}
    period = f"{config['window_days']}-day window" if config['mode'] == 'rolling' else f'season {year_start}'
    population = 'SWE' if variable == 'swe' else 'snow depth'
    print(f"{label} colour scale: {span[0]:g}–{upper:g} {unit} "
          f"({config['percentile']:g}th percentile of positive {population}, {step:g} {unit} steps; {period})", flush=True)
    return span, policy
