"""Rolling SWE display limits, independent of the immutable raster encoding."""
from collections import Counter
from datetime import timedelta
import math


DEFAULT_SWE_SCALE = {'mode': 'rolling', 'percentile': 95, 'step_mm': 200, 'window_days': 21}
# Version 1 included snow-free pixels in the percentile population.
SWE_BOUND_VERSION = 2


def swe_scale_config(raw=None):
    """Validate both project JSON and direct publisher arguments."""
    if raw is None:
        raw = {}
    if not isinstance(raw, dict) or set(raw) - DEFAULT_SWE_SCALE.keys():
        raise ValueError('display.swe_scale must contain only mode, percentile, step_mm and window_days')
    config = {**DEFAULT_SWE_SCALE, **raw}
    if config['mode'] not in ('rolling', 'seasonal', 'fixed'):
        raise ValueError('display.swe_scale.mode must be rolling, seasonal or fixed')
    percentile = config['percentile']
    if type(percentile) not in (int, float) or not math.isfinite(percentile) or not 0 < percentile <= 100:
        raise ValueError('display.swe_scale.percentile must be greater than 0 and at most 100')
    if type(config['step_mm']) is not int or config['step_mm'] <= 0:
        raise ValueError('display.swe_scale.step_mm must be a positive integer')
    if type(config['window_days']) is not int or not 1 <= config['window_days'] <= 366:
        raise ValueError('display.swe_scale.window_days must be an integer between 1 and 366')
    return config


def scale_start(latest, year_start, config):
    """Inclusive model-day cutoff; never extend into the previous snow season."""
    if config['mode'] == 'seasonal':
        return year_start
    return max(year_start, latest.date() - timedelta(days=config['window_days'] - 1))


def matching_bound(bound, config):
    return (isinstance(bound, dict) and bound.get('version') == SWE_BOUND_VERSION
            and bound.get('percentile') == config['percentile']
            and bound.get('step_mm') == config['step_mm'])


def swe_upper_bound(path, percentile, step_mm):
    """Exact nearest-rank percentile rounded UP to a display step, in physical mm.

    Count positive native-resolution pixels in (0, step], (step, 2*step], ...
    bins. The first bin containing the percentile rank is
    exactly ceil(Q / step) * step; no sorting/holding of the full grid or
    sampling of averaged overviews is needed. Memory holds one raster block
    and a sparse counter (one entry per occupied display interval).

    Snow-free cells are excluded after physical scale/offset conversion, as are
    nodata, explicit masks, NaN/Inf and negative SWE. Each positive raster cell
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
            bins, frequencies = np.unique(np.ceil(values / step_mm), return_counts=True)
            counts.update({float(b): int(n) for b, n in zip(bins, frequencies)})
    upper = 0 if valid_cells else None
    if snow_cells:
        rank = math.ceil(snow_cells * percentile / 100)
        cumulative = 0
        for bin_number, count in sorted(counts.items()):
            cumulative += count
            if cumulative >= rank:
                upper = bin_number * step_mm
                if not math.isfinite(upper):
                    raise ValueError(f'SWE display limit is not finite: {path}')
                break
    return {'version': SWE_BOUND_VERSION, 'percentile': percentile, 'step_mm': step_mm,
            'valid_cells': int(valid_cells), 'snow_cells': int(snow_cells), 'upper_mm': upper}


def swe_colour_range(observations, baseline, previous, latest, year_start, config):
    """Keep a rolling maximum of daily spatial percentiles, not pooled pixels.

    Observations supply local paths and source hashes; only compact daily bounds
    go into public history. These survive COG/source pruning until their model
    dates leave the window. Revisions replace a day's bound rather than keeping
    its old peak. The latest timestamp wins when a model day has multiple outputs.
    The caller passes previous state only for the same grid and hydrological year.
    """
    step = config['step_mm']
    upper = max(step, math.ceil(baseline[1] / step) * step)
    cutoff = scale_start(latest, year_start, config).isoformat()
    latest_day = latest.date().isoformat()
    history = {}
    for entry in (previous or {}).get('range_policy', {}).get('history', []):
        day = entry['datetime'][:10]
        if cutoff <= day <= latest_day and matching_bound(entry, config):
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
        bound = asset.get('swe_display_bound') if asset else None
        if not matching_bound(bound, config):
            if (cached and cached['datetime'] == stamp
                    and cached['source_sha256'] == observation['source_sha256']):
                bound = {key: cached[key] for key in ('version', 'percentile', 'step_mm',
                                                     'valid_cells', 'snow_cells', 'upper_mm')}
            else:
                print(f"SWE colour scale: measuring {stamp}…", flush=True)
                bound = swe_upper_bound(observation['path'], config['percentile'], step)
        if asset is not None:
            asset['swe_display_bound'] = bound
        history[day] = {'datetime': stamp, 'source_sha256': observation['source_sha256'], **bound}

    valid = [entry['upper_mm'] for entry in history.values() if entry['upper_mm'] is not None]
    if valid:
        upper = max(upper, *valid)
    # Missing data is not evidence of melt. With no valid observations anywhere
    # in the window, hold the last range until SWE data resume. A valid all-zero
    # raster *is* evidence of melt and permits returning to the configured floor.
    if previous and (not valid or config['mode'] == 'seasonal'):
        upper = max(upper, math.ceil(previous['range'][1] / step) * step)

    span = [baseline[0], upper]
    policy = {**config, 'hydrological_year_start': year_start.isoformat(),
              'minimum_upper_mm': baseline[1], 'window_start': cutoff,
              'history': [history[day] for day in sorted(history)]}
    period = f"{config['window_days']}-day window" if config['mode'] == 'rolling' else f'season {year_start}'
    print(f"SWE colour scale: {span[0]:g}–{upper:g} mm "
          f"({config['percentile']:g}th percentile of positive SWE, {step} mm steps; {period})", flush=True)
    return span, policy
