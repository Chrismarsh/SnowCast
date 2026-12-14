"""Daily snapshots of the Centre for Hydrology's public telemetry charts.

The chart date and its fixed UTC offset describe observation time. HTTP cache
headers describe file generation and must never be used to date measurements.
The provider exposes a rolling window, so our locked, atomic cache accumulates
daily observations. Publication only reads this cache; it never contacts feeds.
"""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, time, timedelta, timezone
import gzip
import hashlib
from http.client import HTTPException
import json
import math
from pathlib import Path
import re
import sys
from urllib.request import Request, urlopen
import xml.etree.ElementTree as ET

from .cog_store import atomic_json, store_lock

UTC = timezone.utc
MAX_BYTES = 2 * 1024 * 1024


def stamp(value):
    return value.astimezone(UTC).isoformat(timespec='seconds').replace('+00:00', 'Z')


def station_definitions(source, base):
    filename = source.get('stations', 'builtin')
    if not isinstance(filename, str) or not filename:
        raise ValueError('Real-time source.stations must be builtin or a JSON path')
    path = Path(__file__).with_name('realtime_stations.json') if filename == 'builtin' else Path(base) / filename
    raw = json.loads(path.read_text())
    if raw.get('version') != 1 or not isinstance(raw.get('stations'), list):
        raise ValueError('Real-time stations require version 1 and stations')
    ids = set()
    for station in raw['stations']:
        identity = station.get('id', '')
        if not re.fullmatch(r'[a-z][a-z0-9_-]{0,63}', identity) or identity in ids:
            raise ValueError('Invalid or duplicate real-time station ID')
        ids.add(identity)
        for key in ('name', 'source_url'):
            if not isinstance(station.get(key), str) or not station[key]:
                raise ValueError(f'{identity}: missing {key}')
        if not station['source_url'].startswith('https://'):
            raise ValueError(f'{identity}: source_url must use HTTPS')
        for key, limit in (('lat', 90), ('lon', 180)):
            if type(station.get(key)) not in (float, int) or not math.isfinite(station[key]) or abs(station[key]) > limit:
                raise ValueError(f'{identity}: invalid {key}')
        elevation = station.setdefault('elevation', None)
        if elevation is not None and (type(elevation) not in (float, int) or not math.isfinite(elevation)):
            raise ValueError(f'{identity}: invalid elevation')
        if type(station.get('utc_offset_hours')) is not int or not -12 <= station['utc_offset_hours'] <= 14:
            raise ValueError(f'{identity}: invalid fixed UTC offset')
        if not isinstance(station.get('feeds'), dict) or not station['feeds'] or set(station['feeds']) - {'swe', 'depth'}:
            raise ValueError(f'{identity}: feeds must contain swe and/or depth')
        for variable, feed in station['feeds'].items():
            if not feed.get('url', '').startswith('https://') or feed.get('unit') not in ('mm', 'cm', 'm'):
                raise ValueError(f'{identity}: invalid {variable} URL/unit')
            if type(feed.get('unit_confirmed', True)) is not bool or feed.get('label_unit', feed['unit']) not in ('mm', 'cm', 'm'):
                raise ValueError(f'{identity}: invalid unit confirmation/label')
    return raw['stations']


def parse_feed(xml, *, variable, unit, utc_offset_hours, label_unit=None):
    """Read FusionCharts compact XML, returning valid UTC (time, value) pairs.

    Month/day labels omit the year; clock-only Wolf Creek labels omit the day.
    Reconstruct backwards from the chart's last local date, rolling over at
    New Year/midnight. Reject changed schemas, units or offsets rather than
    silently assigning values to the wrong dates or units.
    """
    if len(xml) > MAX_BYTES or b'<!DOCTYPE' in xml.upper() or b'<!ENTITY' in xml.upper():
        raise ValueError('Unsupported or oversized telemetry XML')
    root = ET.fromstring(xml)
    attrs = {k.lower(): v for k, v in root.attrib.items()}
    if root.tag.lower() != 'chart' or attrs.get('compactdatamode') != '1':
        raise ValueError('Unsupported telemetry chart format')
    match = re.search(r'\[\s*(mm|cm|m)\s*\]', attrs.get('yaxisname', ''))
    if not match or match[1] != (label_unit or unit):
        raise ValueError(f'Telemetry units changed; expected [{unit}]')
    offset = re.search(r'UTC\s*([+-]\s*\d+)', attrs.get('xaxisname', ''))
    if not offset or int(offset[1].replace(' ', '')) != utc_offset_hours:
        raise ValueError('Telemetry UTC offset changed')
    # Avoid locale-dependent strptime month names in cron environments.
    caption = re.fullmatch(r'\s*([A-Za-z]{3})\s+(\d{1,2}),\s*(\d{4})\s*', attrs.get('subcaption', ''))
    months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
    if not caption or caption[1] not in months:
        raise ValueError('Telemetry chart lacks an observation date')
    anchor = date(int(caption[3]), months.index(caption[1]) + 1, int(caption[2]))
    categories, datasets = root.findall('categories'), root.findall('dataset')
    if len(categories) != 1 or len(datasets) != 1:
        raise ValueError('Expected one telemetry series')
    separator = attrs.get('dataseparator', ',')
    labels = (categories[0].text or '').strip().split(separator)
    values = (datasets[0].text or '').strip().split(separator)
    if len(labels) != len(values) or not labels or len(labels) > 10000:
        raise ValueError('Telemetry labels and values differ in length')
    zone = timezone(timedelta(hours=utc_offset_hours))
    ceiling = datetime.combine(anchor, time.max, zone)
    scale = {'mm': .001, 'cm': .01, 'm': 1}[unit] * (1000 if variable == 'swe' else 1)
    result = []
    for label, raw in reversed(list(zip(labels, values))):
        label = label.strip()
        dated = re.fullmatch(r'(\d{2})-(\d{2})\s+(\d{1,2})(?::(\d{2}))?', label)
        clock = re.fullmatch(r'(\d{1,2}):(\d{2})', label)
        if dated:
            month, day, hour, minute = map(int, [dated[1], dated[2], dated[3], dated[4] or '0'])
            # Search backward handles Feb 29 while crossing a year boundary.
            candidate = None
            for year in range(ceiling.year, ceiling.year - 5, -1):
                try:
                    proposed = datetime(year, month, day, hour, minute, tzinfo=zone)
                except ValueError:
                    continue
                if proposed <= ceiling:
                    candidate = proposed
                    break
            if candidate is None or ceiling - candidate > timedelta(days=32):
                raise ValueError('Invalid or non-monotonic telemetry dates')
        elif clock:
            candidate = datetime.combine(ceiling.date(), time(int(clock[1]), int(clock[2])), zone)
            if candidate > ceiling:
                candidate -= timedelta(days=1)
        else:
            raise ValueError(f'Unsupported telemetry time label: {label}')
        ceiling = candidate
        try:
            value = float(raw)
        except ValueError:
            if raw.strip().upper() not in ('', 'NAN', 'NULL', 'N/A', 'NA', 'INF', '-INF'):
                raise ValueError(f'Unrecognised telemetry value: {raw}') from None
            continue
        value *= scale
        if math.isfinite(value):
            result.append((stamp(candidate), value))
    return list(reversed(result))


def cache_path(entry, cache=None):
    from .observation_data import cache_root
    return cache_root(cache) / entry['id'] / entry['release'] / 'daily.json'


def refresh(entry, *, cache=None, force=False, now=None):
    """At most one attempt per UTC day across concurrent project runs.

    A failed channel keeps its previous daily data; successful channels advance
    independently. A failed attempt is also dated, preventing an outage from
    causing a request storm. Explicit download-data can retry the same day.
    """
    from .observation_data import public_dataset
    now = (now or datetime.now(UTC)).astimezone(UTC)
    checked = stamp(now)
    path = cache_path(entry, cache)
    revision = public_dataset(entry)['revision']
    with store_lock(path.parent):
        try:
            previous = json.loads(path.read_text()) if path.is_file() else {}
            if not isinstance(previous, dict) or previous and (previous.get('version') != 1 or not isinstance(previous.get('stations'), dict)):
                raise ValueError('Invalid telemetry cache')
        except (ValueError, AttributeError) as error:
            # Keep the damaged file for recovery/inspection before rebuilding the
            # provider's available window. Never pretend that it restores history.
            backup = path.with_name(f'daily-corrupt-{now:%Y%m%dT%H%M%S}.json')
            backup.write_bytes(path.read_bytes())
            print(f'WARNING: {error}; saved damaged cache to {backup}; rebuilding available history', file=sys.stderr)
            previous = {}
        if not force and previous.get('revision') == revision and previous.get('checked_at', '')[:10] == checked[:10]:
            return path
        retention = entry['source'].get('retention_days', 730)
        cutoff = (now.date() - timedelta(days=retention - 1)).isoformat()
        stations = {}
        requests = []
        for definition in entry['_stations']:
            identity = definition['id']
            old = previous.get('stations', {}).get(identity, {})
            station = {'days': old.get('days', {}), 'feeds': {}}
            stations[identity] = station
            for variable, feed in definition['feeds'].items():
                signature = hashlib.sha256(json.dumps([feed, definition['utc_offset_hours']], sort_keys=True).encode()).hexdigest()
                old_feed = old.get('feeds', {}).get(variable, {})
                if old_feed.get('signature') != signature:
                    for day in station['days'].values():
                        day.pop(variable, None)
                station['feeds'][variable] = {**old_feed, 'signature': signature, 'checked_at': checked}
                if feed.get('unit_confirmed', True):
                    requests.append((identity, variable, feed, definition['utc_offset_hours']))
                else:
                    station['feeds'][variable]['error'] = 'Values withheld: source units are unconfirmed'
                    station['feeds'][variable]['latest_at'] = None

        def fetch(request):
            identity, variable, feed, offset = request
            try:
                with urlopen(Request(feed['url'], headers={'User-Agent': 'SnowCast/0.3 (daily observations)'}), timeout=20) as response:
                    xml = response.read(MAX_BYTES + 1)
                samples = parse_feed(xml, variable=variable, unit=feed['unit'], utc_offset_hours=offset, label_unit=feed.get('label_unit'))
                if any(datetime.fromisoformat(t.replace('Z', '+00:00')) > now + timedelta(minutes=15) for t, _ in samples):
                    raise ValueError('Telemetry contains future observation times')
                return identity, variable, samples, None
            except (OSError, ValueError, ET.ParseError, HTTPException) as error:
                return identity, variable, [], str(error)

        print(f'{entry["label"]}: refreshing {len(requests)} snow telemetry feeds', flush=True)
        with ThreadPoolExecutor(max_workers=4) as pool:
            for identity, variable, samples, error in pool.map(fetch, requests):
                station = stations[identity]
                state = station['feeds'][variable]
                state['error'] = error
                if error:
                    print(f'WARNING: {identity} {variable}: {error}; keeping cached observations', file=sys.stderr)
                    continue
                state['succeeded_at'] = checked
                state['latest_at'] = samples[-1][0] if samples else None
                for observed_at, value in samples:
                    day = station['days'].setdefault(observed_at[:10], {})
                    if observed_at >= day.get(variable, {}).get('time', ''):
                        day[variable] = {'time': observed_at, 'value': value}
        for station in stations.values():
            station['days'] = {day: values for day, values in station['days'].items() if day >= cutoff and values}
        atomic_json(path, {'version': 1, 'revision': revision, 'checked_at': checked, 'stations': stations})
        print(f'{entry["label"]}: daily cache updated ({len(stations)} stations)', flush=True)
    return path


def refresh_project(project):
    """Observation outages never prevent a model run or its postprocessing."""
    if project.observations is False:
        return
    from .observation_data import load_registry
    options = project.observations or {}
    try:
        for entry in load_registry(options.get('registry'))['datasets']:
            if entry['enabled'] and entry['adapter'] == 'cfh-telemetry':
                refresh(entry, cache=options.get('cache'))
    except (OSError, ValueError, RuntimeError) as error:
        print(f'WARNING: Real-time observations could not refresh: {error}; model run continues', file=sys.stderr)


def prepare(source, output, *, domains, entry):
    """Export all selected live sites, including sites outside model coverage."""
    from .observation_data import public_dataset
    snapshot = json.loads(Path(source).read_text())
    if snapshot.get('version') != 1 or snapshot.get('revision') != public_dataset(entry)['revision']:
        raise ValueError('Real-time cache changed configuration; refresh and retry publication')
    output = Path(output)
    (output / 'stations').mkdir(parents=True, exist_ok=True)
    stations = []
    empty_bins = [{'bin': i, 'years': 0, 'first': None, 'last': None, 'q25': None,
                   'median': None, 'q75': None, 'samples': []} for i in range(24)]
    for definition in entry['_stations']:
        identity = definition['id']
        cached = snapshot['stations'].get(identity, {'days': {}, 'feeds': {}})
        records, observed_at = [], {}
        for day, samples in sorted(cached['days'].items()):
            values = [samples.get(variable, {}).get('value') for variable in ('swe', 'depth')]
            records.append([day, *values, '', '', *['negative' if v is not None and v < 0 else '' for v in values]])
            observed_at[day] = {k: v['time'] for k, v in samples.items()}
        detail = {'version': 1, 'id': identity, 'records': records, 'observed_at': observed_at,
                  'seasonal': {'swe': empty_bins, 'depth': empty_bins}}
        encoded = json.dumps(detail, sort_keys=True, separators=(',', ':')).encode()
        compressed = gzip.compress(encoded, compresslevel=9, mtime=0)
        digest = hashlib.sha256(encoded).hexdigest()[:12]
        href = f'stations/{identity}-{digest}.json.gz'
        (output / href).write_bytes(compressed)
        dates = [row[0] for row in records]
        stations.append({k: definition[k] for k in ('id', 'name', 'lat', 'lon', 'elevation', 'source_url')})
        stations[-1].update(agency='Centre for Hydrology, University of Saskatchewan',
                           automated=True, method='Latest valid reading per variable per UTC day; provisional',
                           first=dates[0] if dates else None, last=dates[-1] if dates else None,
                           counts={v: sum(row[i] is not None for row in records) for v, i in [('swe', 1), ('depth', 2)]},
                           href=href, snapshot_at=snapshot['checked_at'], feeds=cached['feeds'],
                           notes=definition.get('notes', ''))
    dates = [s['last'] for s in stations if s['last']]
    bounds = [min(s['lon'] for s in stations), min(s['lat'] for s in stations),
              max(s['lon'] for s in stations), max(s['lat'] for s in stations)] if stations else [-180, -90, 180, 90]
    return {'version': 1, 'dataset': {'name': entry['label'], 'version': entry['release'], **entry['metadata'],
                                    'kind': 'realtime', 'through': max(dates, default=''), 'checked_at': snapshot['checked_at']},
            'bounds': bounds, 'domains': domains, 'stations': stations, 'minimum_years': 10,
            'nearby_km': entry['selection']['nearby_km'],
            'summary': 'Latest valid reading per variable per UTC day. Provisional, uncorrected telemetry; gaps are not interpolated.'}
