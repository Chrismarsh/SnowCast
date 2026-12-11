"""Weekly OpenSkiData acquisition and atomic, site-sized ski overlays.

The worldwide exports are streamed and cached compressed, never loaded as one
Python object. The public file contains only clipped geometry and display fields.
Source and site locks cover parallel project publishers; no web-server scheduler
or requests to OpenSkiMap's restricted vector-tile service are needed.
"""
from datetime import datetime, timedelta, timezone
import gzip
import hashlib
from http.client import HTTPException
import json
import math
import os
from pathlib import Path
import shlex
import shutil
import sys
import tempfile
from urllib.request import Request, urlopen
import uuid

from .cog_store import atomic_json, site_action, store_lock
from .observation_data import cache_root
from .project import keys, path
from .upload import _run_with_retry

SOURCE = 'https://tiles.openskimap.org'
DATASETS = {'ski_areas': 'skiAreas', 'runs': 'runs', 'lifts': 'lifts'}
ATTRIBUTION = "Data from OpenSkiData / OpenSkiMap.org, © OpenStreetMap contributors (ODbL), Skimap.org, Who's On First, © Mapterhorn"
FORMAT_VERSION = 1


def options(raw, base):
    if raw is False or raw is None:
        return None
    if raw is True:
        raw = {}
    keys(raw, 'refresh_days buffer_km cache', 'site.ski')
    days, buffer = raw.get('refresh_days', 7), raw.get('buffer_km', 25)
    if type(days) is not int or not 1 <= days <= 365:
        raise ValueError('site.ski.refresh_days must be an integer from 1 to 365')
    if type(buffer) not in (int, float) or not math.isfinite(buffer) or not 0 <= buffer <= 200:
        raise ValueError('site.ski.buffer_km must be between 0 and 200')
    return {'refresh_days': days, 'buffer_km': buffer,
            'cache': path(base, raw['cache']) if 'cache' in raw else cache_root() / 'openskidata'}


def read_json(filename):
    return json.loads(filename.read_text()) if filename.is_file() else {}


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError('OpenSkiData timestamps must be strings')
    result = datetime.fromisoformat(value.replace('Z', '+00:00'))
    if result.tzinfo is None:
        raise ValueError('OpenSkiData timestamps must include a timezone')
    return result


def request(url):
    return urlopen(Request(url, headers={'User-Agent': 'SnowCast ski overlay (+https://snowcast.ca)',
                                        'Accept-Encoding': 'gzip'}), timeout=60)


def response_stream(response):
    encoding = response.headers.get('Content-Encoding', '').lower()
    if encoding not in ('', 'identity', 'gzip'):
        raise ValueError(f'Unsupported OpenSkiData HTTP encoding: {encoding}')
    return gzip.GzipFile(fileobj=response) if encoding == 'gzip' else response


def download_metadata():
    with request(f'{SOURCE}/metadata.json') as response:
        data = json.load(response_stream(response))
    timestamp(data['run']['finishedAt'])
    for key in DATASETS.values():
        count = data['counts'][key]
        if key == 'skiAreas':
            count = count['total']
        if type(count) is not int or count <= 0:
            raise ValueError(f'Invalid OpenSkiData count for {key}')
    return data


def features(filename):
    import ijson
    try:
        with gzip.open(filename, 'rb') as stream:
            yield from ijson.items(stream, 'features.item', use_float=True)
    except (ijson.JSONError, EOFError) as error:
        raise ValueError(f'Invalid OpenSkiData JSON in {filename.name}') from error


def download_dataset(name, destination, expected):
    print(f'Ski overlay: downloading {name}…', flush=True)
    with request(f'{SOURCE}/geojson/{name}.geojson') as response, gzip.open(destination, 'wb', compresslevel=1) as output:
        shutil.copyfileobj(response_stream(response), output, 1024 * 1024)
    # Detect truncated JSON and schema changes before replacing a good cache.
    count = 0
    for feature in features(destination):
        if not isinstance(feature, dict) or feature.get('type') != 'Feature' or not isinstance(feature.get('properties'), dict) or not feature.get('geometry'):
            raise ValueError(f'Invalid OpenSkiData {name} feature')
        count += 1
    if count != expected:
        raise ValueError(f'OpenSkiData {name}: expected {expected} features, received {count}; retained previous data')


def source_files(cache, state):
    return {name: cache / state['generation'] / f'{name}.geojson.gz' for name in DATASETS} if state else {}


def refresh_source(cache, days, now):
    """Caller owns the cache lock, including while clipping its current generation.

    Failures retain the entire previous generation and throttle network attempts
    for 24 hours. The weekly timestamp advances only after a successful check.
    """
    state_path = cache / 'current.json'
    state = read_json(state_path)
    usable = state and all(p.is_file() for p in source_files(cache, state).values())
    if usable and now - timestamp(state['checked_at']) < timedelta(days=days):
        return state
    attempt = read_json(cache / 'attempt.json')
    if attempt and now - timestamp(attempt['at']) < timedelta(days=1):
        if usable:
            print('WARNING: Ski source refresh deferred for 24 hours; using the previous source.', file=sys.stderr)
            return state
        raise ValueError('Ski source download already attempted in the last 24 hours; retry after that interval')
    atomic_json(cache / 'attempt.json', {'at': now.isoformat()})
    try:
        metadata = download_metadata()
        if usable and metadata['run']['finishedAt'] == state['source']['run']['finishedAt']:
            state['checked_at'] = now.isoformat()
            atomic_json(state_path, state)
            return state
        with tempfile.TemporaryDirectory(prefix='.incoming-', dir=cache) as temporary:
            folder = Path(temporary)
            for name, key in DATASETS.items():
                count = metadata['counts'][key]
                download_dataset(name, folder / f'{name}.geojson.gz', count['total'] if name == 'ski_areas' else count)
            generation = 'source-' + uuid.uuid4().hex
            folder.rename(cache / generation)
        new_state = {'generation': generation, 'checked_at': now.isoformat(), 'source': metadata}
        atomic_json(state_path, new_state)
        # Only our generated source folders; never retain a growing weekly archive.
        for old in cache.glob('source-*'):
            if old.name != generation and old.is_dir() and not old.is_symlink():
                try:
                    shutil.rmtree(old)
                except OSError as error:
                    # The new generation is already committed. A cleanup failure
                    # must not return a partly deleted previous generation.
                    print(f'WARNING: Could not remove old ski source {old}: {error}', file=sys.stderr)
        return new_state
    except (OSError, ValueError, KeyError, TypeError, EOFError, HTTPException) as error:
        if usable:
            print(f'WARNING: Ski source refresh failed; using previous data: {error}', file=sys.stderr)
            return state
        raise ValueError(f'Ski source refresh failed: {error}') from error


def clip_region(domains, buffer_km):
    """Union buffered geographic boxes, splitting any longitude wrap at ±180°."""
    from shapely.geometry import box
    from shapely.ops import unary_union
    boxes = []
    for domain in domains:
        west, south, east, north = domain['bounds']
        dy = buffer_km / 111.0
        dx = dy / max(.01, math.cos(math.radians(min(89.9, max(abs(south), abs(north)) + dy))))
        lo, hi = max(-90, south - dy), min(90, north + dy)
        if east - west + 2 * dx >= 360:
            boxes.append(box(-180, lo, 180, hi))
            continue
        left, right = west - dx, east + dx
        boxes.append(box(max(-180, left), lo, min(180, right), hi))
        if left < -180:
            boxes.append(box(left + 360, lo, 180, hi))
        if right > 180:
            boxes.append(box(-180, lo, right - 360, hi))
    return unary_union(boxes)


def convert_feature(feature, name, region):
    from shapely import force_2d, make_valid
    from shapely.geometry import shape, mapping
    p = feature['properties']
    # Lifecycle status is geographic metadata, not a live opening/closure feed.
    if p.get('status') not in (None, 'operating'):
        return None
    if name == 'runs' and not set(p.get('uses') or []).intersection({'downhill', 'nordic', 'skitour', 'snow_park', 'connection'}):
        return None
    geometry = force_2d(shape(feature['geometry']))
    if geometry.is_empty or not all(math.isfinite(v) for v in geometry.bounds):
        raise ValueError('Invalid OpenSkiData geometry')
    if not geometry.intersects(region):
        return None
    if not geometry.is_valid:
        geometry = make_valid(geometry)
    clipped = geometry.intersection(region)
    if clipped.is_empty:
        return None
    if name == 'ski_areas':
        clipped = clipped.representative_point()
    elif clipped.geom_type not in ('LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'):
        return None
    fields = ('name', 'ref', 'difficulty', 'difficultyConvention', 'liftType')
    properties = {key: p[key][:200] for key in fields if isinstance(p.get(key), str)}
    properties.update(kind={'runs': 'run', 'lifts': 'lift', 'ski_areas': 'area'}[name])
    # Preserve upstream identifiers and attribution in the downloadable derivative.
    properties['sources'] = p.get('sources', [])
    properties['uses'] = p.get('uses', [])
    identity = p.get('id') or feature.get('id')
    geometry = mapping(clipped)
    def rounded(value):
        return [rounded(v) for v in value] if isinstance(value, (list, tuple)) else round(value, 6)
    geometry['coordinates'] = rounded(geometry['coordinates'])
    return {'type': 'Feature', 'id': f'{name}:{identity}', 'properties': properties, 'geometry': geometry}


def build_bundle(files, state, domains, config, now):
    from shapely.errors import ShapelyError
    region = clip_region(domains, config['buffer_km'])
    selected, counts = [], dict.fromkeys(DATASETS, 0)
    for name, filename in files.items():
        print(f'Ski overlay: clipping {name} to {len(domains)} project region(s)…', flush=True)
        for feature in features(filename):
            try:
                converted = convert_feature(feature, name, region)
            except (ShapelyError, KeyError, TypeError) as error:
                raise ValueError(f'Invalid OpenSkiData {name} geometry or properties: {error}') from error
            if converted:
                selected.append(converted)
                counts[name] += 1
    return {'type': 'FeatureCollection', 'features': selected,
            'snowcast': {'version': FORMAT_VERSION, 'enabled': True, 'updated_at': now.isoformat(),
                         'source_updated_at': state['source']['run']['finishedAt'], 'domains': domains,
                         'buffer_km': config['buffer_km'], 'refresh_days': config['refresh_days'],
                         'counts': counts, 'attribution': ATTRIBUTION,
                         'licence': 'ODbL-1.0', 'licence_url': 'https://opendatacommons.org/licenses/odbl/1-0/',
                         'source_url': 'https://www.openskidata.org/'}}


def site_domains(site):
    from .canswe import geographic_bounds
    domains = []
    for project in site.projects:
        catalogue = site.staging / 'data' / project.id / 'catalog.json'
        if catalogue.is_file():
            data = read_json(catalogue)
            if data.get('domain', {}).get('id') != project.id:
                raise ValueError('Ski selection catalogue has the wrong project identity')
            domains.append({'id': project.id, 'name': project.name,
                            'bounds': geographic_bounds(data['bounds'], project.id)})
    return domains


def write_bundle(target, bundle):
    """One gzip-compressed, compact GeoJSON snapshot, replaced atomically."""
    content = json.dumps(bundle, separators=(',', ':'), ensure_ascii=False, allow_nan=False).encode()
    fd, name = tempfile.mkstemp(prefix='.ski-', dir=target.parent)
    temporary = Path(name)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(gzip.compress(content, compresslevel=6, mtime=0))
            stream.flush()
            os.fchmod(stream.fileno(), 0o644)
            os.fsync(stream.fileno())
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)


def upload_bundle(site, filename):
    """A single snapshot is atomic both locally and remotely (assets cannot race)."""
    host, directory = site.deploy['host'], site.deploy['directory']
    temporary = f'{directory}/.ski-{uuid.uuid4().hex}.geojson.gz'
    _run_with_retry(
        ['rsync', '-tp', '--chmod=F644', '--protect-args', str(filename), f'{host}:{temporary}'],
        ['ssh', host, f'mv -- {shlex.quote(temporary)} {shlex.quote(directory + "/ski.geojson.gz")}'],
    )


def sync(site, *, remote=True, now=None):
    """Publish all configured, available domains. No model or observation work."""
    if site.ski is None and not (site.staging / 'ski.geojson.gz').exists():
        return None
    if remote and site.deploy is None:
        raise ValueError('Ski sync uploads by default; set site.deploy or use --no-upload')
    site_action('check-site', site.staging, site.spec)
    if remote:
        from .site_config import remote_site
        remote_site(site, 'check-site')
    now = now or datetime.now(timezone.utc)
    with store_lock(site.staging / '.ski-build'):
        target = site.staging / 'ski.geojson.gz'
        if target.is_symlink():
            raise ValueError('Ski overlay cannot be a symlink')
        if site.ski is None:
            if not target.exists():
                return None
            bundle = {'type': 'FeatureCollection', 'features': [], 'snowcast': {'version': 1, 'enabled': False}}
            write_bundle(target, bundle)
            (site.staging / '.ski-build/current.json').unlink(missing_ok=True)
        else:
            domains = site_domains(site)
            if not domains:
                raise ValueError('Publish at least one selected model project before syncing the ski overlay')
            cache = site.ski['cache']
            with store_lock(cache):
                state = refresh_source(cache, site.ski['refresh_days'], now)
                signature = hashlib.sha256(json.dumps([FORMAT_VERSION, state['generation'], domains,
                    site.ski['buffer_km'], site.ski['refresh_days']], sort_keys=True).encode()).hexdigest()
                receipt = site.staging / '.ski-build/current.json'
                if not target.exists() or read_json(receipt).get('signature') != signature:
                    bundle = build_bundle(source_files(cache, state), state, domains, site.ski, now)
                    write_bundle(target, bundle)
                    atomic_json(receipt, {'signature': signature})
        # A failed upload is always retried, even while the weekly cache is fresh.
        if remote:
            upload_bundle(site, target)
        print(f'Ski overlay: published {target.stat().st_size / 1e6:.1f} MB' + (' locally' if not remote else ' to the website'), flush=True)
        return target
