"""Seasonal SWE display limits, independent of the immutable raster encoding."""
from collections import Counter
import math


DEFAULT_SWE_SCALE = {'mode': 'seasonal', 'percentile': 95, 'step_mm': 200}


def swe_scale_config(raw=None):
    """Validate both project JSON and direct publisher arguments."""
    if raw is None:
        raw = {}
    if not isinstance(raw, dict) or set(raw) - DEFAULT_SWE_SCALE.keys():
        raise ValueError('display.swe_scale must contain only mode, percentile and step_mm')
    config = {**DEFAULT_SWE_SCALE, **raw}
    if config['mode'] not in ('seasonal', 'fixed'):
        raise ValueError('display.swe_scale.mode must be seasonal or fixed')
    percentile = config['percentile']
    if type(percentile) not in (int, float) or not math.isfinite(percentile) or not 0 < percentile <= 100:
        raise ValueError('display.swe_scale.percentile must be greater than 0 and at most 100')
    if type(config['step_mm']) is not int or config['step_mm'] <= 0:
        raise ValueError('display.swe_scale.step_mm must be a positive integer')
    return config


def swe_upper_bound(path, percentile, step_mm):
    """Exact nearest-rank percentile rounded UP to a display step, in physical mm.

    Count native-resolution pixels in (0, step], (step, 2*step], ... bins,
    with a separate zero bin. The first bin containing the percentile rank is
    exactly ceil(Q / step) * step; no sorting/holding of the full grid or
    sampling of averaged overviews is needed. Memory holds one raster block
    and a sparse counter (one entry per occupied display interval).

    Snow-free cells count. Nodata, explicit masks, NaN/Inf and negative physical
    SWE do not. Each raster cell has equal weight, not geographic area weight.
    """
    import numpy as np
    import rasterio

    counts = Counter()
    total = 0
    with rasterio.open(path) as source:
        for _, window in source.block_windows(1):
            raw = source.read(1, window=window, masked=True)
            values = raw.compressed().astype('float64')
            # Explicit GDAL masks can supersede the nodata-derived mask. Match
            # the viewer by checking both, before physical scale/offset.
            values = values[np.isfinite(values) & (values != source.nodata)]
            with np.errstate(over='ignore', invalid='ignore'):
                values = values * source.scales[0] + source.offsets[0]
            values = values[np.isfinite(values) & (values >= 0)]
            total += values.size
            bins, frequencies = np.unique(np.ceil(values / step_mm), return_counts=True)
            counts.update({float(b): int(n) for b, n in zip(bins, frequencies)})
    upper = None
    if total:
        rank = math.ceil(total * percentile / 100)
        cumulative = 0
        for bin_number, count in sorted(counts.items()):
            cumulative += count
            if cumulative >= rank:
                upper = bin_number * step_mm
                if not math.isfinite(upper):
                    raise ValueError(f'SWE display limit is not finite: {path}')
                break
    return {'version': 1, 'percentile': percentile, 'step_mm': step_mm,
            'valid_cells': int(total), 'upper_mm': upper}


def seasonal_swe_range(assets, output, baseline, previous_upper, year_start, config):
    """Cache per-asset bounds and persist the season's high-water mark in catalog.json.

    All retained SWE dates seed the first publication after upgrading. Thereafter
    the previous range preserves peaks even after those dates leave retention or
    their sources are revised. Model dates, never publication wall time, choose
    the September rollover. Removing local staging loses this accumulated state.
    """
    step = config['step_mm']
    upper = max(step, math.ceil(baseline[1] / step) * step)
    if previous_upper is not None:
        upper = max(upper, math.ceil(previous_upper / step) * step)

    for asset in assets:
        bound = asset.get('swe_display_bound')
        if not (isinstance(bound, dict) and bound.get('version') == 1
                and bound.get('percentile') == config['percentile'] and bound.get('step_mm') == step):
            print(f"SWE colour scale: measuring {asset['datetime']}…", flush=True)
            bound = swe_upper_bound(output / asset['path'], config['percentile'], step)
            asset['swe_display_bound'] = bound
        if bound['upper_mm'] is not None:
            upper = max(upper, bound['upper_mm'])

    span = [baseline[0], upper]
    policy = {**config, 'hydrological_year_start': year_start.isoformat(),
              'minimum_upper_mm': baseline[1]}
    print(f"SWE colour scale: {span[0]:g}–{upper:g} mm "
          f"({config['percentile']:g}th percentile, {step} mm steps; season {year_start})", flush=True)
    return span, policy
