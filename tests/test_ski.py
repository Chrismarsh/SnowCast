"""Acquisition cadence, clipping and publication recovery for the ski overlay."""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import datetime, timedelta, timezone
import gzip
import io
import json
from pathlib import Path
import shlex
import shutil
import subprocess

import pytest
from shapely.geometry import shape

from snowcast_runner import ski
from snowcast_runner.cli import main
from snowcast_runner.cog_store import store_lock
from snowcast_runner.site import deploy_ui, publish_project
from snowcast_runner.site_config import configure, load_site, publish_selected
from test_project_runner import project_file
from test_site_config import site_file

NOW = datetime(2026, 12, 11, tzinfo=timezone.utc)


def feature(kind='runs', coordinates=None, **props):
    geometry = {'type': 'Point', 'coordinates': [0.5, 0.5, 200]} if kind == 'ski_areas' else {
        'type': 'LineString', 'coordinates': coordinates or [[-1, .5, 100], [2, .5, 200]]}
    return {'type': 'Feature', 'geometry': geometry, 'properties': {
        'id': 'source-id', 'name': 'Test <run>', 'status': 'operating', 'uses': ['downhill'],
        'difficulty': 'intermediate', 'difficultyConvention': 'north_america', 'sources': [{'type': 'openstreetmap', 'id': 'way/1'}], **props}}


def save_source(path, features):
    path.write_bytes(gzip.compress(json.dumps({'type': 'FeatureCollection', 'features': features}).encode()))


@pytest.fixture
def provider(monkeypatch):
    state = {'time': NOW, 'calls': [], 'fail': False}
    def metadata():
        state['calls'].append('metadata')
        if state['fail']:
            raise OSError('provider unavailable')
        return {'run': {'finishedAt': state['time'].isoformat()}, 'counts': {'skiAreas': {'total': 1}, 'runs': 1, 'lifts': 1}}
    def download(name, target, count):
        state['calls'].append(name)
        save_source(target, [feature(name)])
    monkeypatch.setattr(ski, 'download_metadata', metadata)
    monkeypatch.setattr(ski, 'download_dataset', download)
    return state


def refresh(cache, now=NOW, days=7):
    with store_lock(cache):
        return ski.refresh_source(cache, days, now)


def test_weekly_refresh_and_same_build_skip_downloads(tmp_path, provider):
    first = refresh(tmp_path)
    assert len(provider['calls']) == 4
    assert refresh(tmp_path, NOW + timedelta(days=6, hours=23)) == first
    assert len(provider['calls']) == 4
    unchanged = refresh(tmp_path, NOW + timedelta(days=7))
    assert unchanged['generation'] == first['generation']
    assert provider['calls'].count('runs') == 1
    assert unchanged['checked_at'] == (NOW + timedelta(days=7)).isoformat()
    provider['time'] += timedelta(days=14)
    new = refresh(tmp_path, NOW + timedelta(days=14))
    assert new['generation'] != first['generation']
    assert len(list(tmp_path.glob('source-*'))) == 1
    assert provider['calls'].count('runs') == 2


def test_failed_refresh_preserves_cache_and_throttles_retries(tmp_path, provider):
    first = refresh(tmp_path)
    before = (tmp_path / 'current.json').read_bytes()
    provider['fail'] = True
    assert refresh(tmp_path, NOW + timedelta(days=7)) == first
    calls = len(provider['calls'])
    assert refresh(tmp_path, NOW + timedelta(days=7, hours=23)) == first
    assert len(provider['calls']) == calls
    assert (tmp_path / 'current.json').read_bytes() == before
    provider['fail'] = False
    provider['time'] += timedelta(days=8)
    assert refresh(tmp_path, NOW + timedelta(days=8))['generation'] != first['generation']


def test_first_failure_has_no_partial_cache_and_cannot_redownload_within_day(tmp_path, provider):
    provider['fail'] = True
    with pytest.raises(ValueError, match='refresh failed'):
        refresh(tmp_path)
    assert not (tmp_path / 'current.json').exists()
    with pytest.raises(ValueError, match='last 24 hours'):
        refresh(tmp_path, NOW + timedelta(hours=23))
    assert provider['calls'] == ['metadata']


def test_partial_download_failure_preserves_complete_previous_generation(tmp_path, provider, monkeypatch):
    first = refresh(tmp_path)
    provider['time'] += timedelta(days=7)
    def fail(name, target, expected):
        if name == 'runs':
            raise ValueError('truncated source')
        save_source(target, [feature(name)])
    monkeypatch.setattr(ski, 'download_dataset', fail)
    assert refresh(tmp_path, NOW + timedelta(days=7)) == first
    assert len(list(tmp_path.glob('source-*'))) == 1
    assert not list(tmp_path.glob('.incoming-*'))


def test_cleanup_failure_keeps_new_committed_source(tmp_path, provider, monkeypatch):
    first = refresh(tmp_path)
    provider['time'] += timedelta(days=7)
    original = ski.shutil.rmtree
    def fail_old(folder, *args, **kwargs):
        if Path(folder).name == first['generation']:
            raise OSError('old source is busy')
        return original(folder, *args, **kwargs)
    monkeypatch.setattr(ski.shutil, 'rmtree', fail_old)
    new = refresh(tmp_path, NOW + timedelta(days=7))
    assert new['generation'] != first['generation']
    assert json.loads((tmp_path / 'current.json').read_text()) == new
    assert all(p.is_file() for p in ski.source_files(tmp_path, new).values())


def test_truncated_http_gzip_preserves_previous_source(tmp_path, provider, monkeypatch):
    first = refresh(tmp_path)
    def truncated():
        raise EOFError('Compressed file ended before the end-of-stream marker')
    monkeypatch.setattr(ski, 'download_metadata', truncated)
    assert refresh(tmp_path, NOW + timedelta(days=7)) == first


@pytest.mark.parametrize('compressed', [False, True])
def test_http_download_streams_plain_or_gzip_and_validates_count(tmp_path, monkeypatch, compressed):
    data = json.dumps({'type': 'FeatureCollection', 'features': [feature()]}).encode()
    class Response(io.BytesIO):
        headers = {'Content-Encoding': 'gzip'} if compressed else {}
    monkeypatch.setattr(ski, 'request', lambda url: Response(gzip.compress(data) if compressed else data))
    target = tmp_path / 'runs.gz'
    ski.download_dataset('runs', target, 1)
    assert len(list(ski.features(target))) == 1
    with pytest.raises(ValueError, match='expected 2'):
        ski.download_dataset('runs', target, 2)
    monkeypatch.setattr(ski, 'request', lambda url: Response(gzip.compress(b'{') if compressed else b'{'))
    with pytest.raises(ValueError, match='Invalid OpenSkiData JSON'):
        ski.download_dataset('runs', target, 1)


def test_clips_crossing_lines_to_union_once_and_retains_attribution_fields():
    domains = [{'bounds': [0, 0, 1, 1]}, {'bounds': [.5, 0, 1.5, 1]}]
    region = ski.clip_region(domains, 0)
    converted = ski.convert_feature(feature(), 'runs', region)
    geometry = shape(converted['geometry'])
    assert geometry.bounds == (0, .5, 1.5, .5)
    assert not geometry.has_z
    assert converted['properties']['sources'] == [{'type': 'openstreetmap', 'id': 'way/1'}]
    assert ski.convert_feature(feature(status='abandoned'), 'lifts', region) is None
    assert ski.convert_feature(feature(uses=['hike']), 'runs', region) is None
    assert ski.convert_feature(feature(coordinates=[[10, 10], [11, 11]]), 'runs', region) is None
    area = ski.convert_feature(feature('ski_areas'), 'ski_areas', region)
    assert area['geometry']['type'] == 'Point'


def test_buffer_wraps_dateline_without_selecting_the_world():
    region = ski.clip_region([{'bounds': [179.8, 50, 179.9, 51]}], 25)
    from shapely.geometry import Point
    assert region.contains(Point(-179.9, 50.5))
    assert not region.contains(Point(0, 50.5))


def configured_site(site_file, tmp_path):
    raw = json.loads(site_file.read_text())
    raw['ski'] = {'cache': str(tmp_path / 'cache'), 'refresh_days': 7, 'buffer_km': 0}
    site_file.write_text(json.dumps(raw))
    site = load_site(site_file); configure(site)
    publish_project(site.projects[0], site.staging)
    return site


def read_bundle(path):
    return json.loads(gzip.decompress(path.read_bytes()))


def test_site_cache_domain_changes_disable_reenable_and_deploy_preservation(site_file, tmp_path, provider):
    site = configured_site(site_file, tmp_path)
    target = ski.sync(site, remote=False, now=NOW)
    before = target.read_bytes(), target.stat().st_mtime_ns
    ski.sync(site, remote=False, now=NOW + timedelta(days=2))
    assert (target.read_bytes(), target.stat().st_mtime_ns) == before
    assert len(provider['calls']) == 4
    publish_project(site.projects[1], site.staging)
    ski.sync(site, remote=False, now=NOW + timedelta(days=2))
    assert len(read_bundle(target)['snowcast']['domains']) == 2
    assert len(provider['calls']) == 4
    ski.sync(replace(site, ski=None), remote=False, now=NOW)
    assert not read_bundle(target)['snowcast']['enabled']
    ski.sync(site, remote=False, now=NOW)
    assert read_bundle(target)['snowcast']['enabled']
    dist = tmp_path / 'dist'; dist.mkdir()
    (dist / 'index.html').write_text('test UI')
    (dist / 'ski.geojson.gz').write_bytes(b'wrong')
    deploy_ui(dist, site.staging)
    assert read_bundle(target)['snowcast']['enabled']


def test_concurrent_project_publications_download_only_once(site_file, tmp_path, provider):
    site = configured_site(site_file, tmp_path)
    with ThreadPoolExecutor(max_workers=2) as pool:
        list(pool.map(lambda p: publish_selected(site, p.id, remote=False), site.projects[:2]))
    assert provider['calls'].count('runs') == 1
    assert {d['id'] for d in read_bundle(site.staging / 'ski.geojson.gz')['snowcast']['domains']} == {'west', 'tvc'}


def test_failed_build_retains_published_snapshot(site_file, tmp_path, provider, monkeypatch):
    site = configured_site(site_file, tmp_path)
    target = ski.sync(site, remote=False, now=NOW)
    before = target.read_bytes()
    def fail(*args):
        raise ValueError('changed schema')
    monkeypatch.setattr(ski, 'build_bundle', fail)
    changed = replace(site, ski={**site.ski, 'buffer_km': 50})
    with pytest.raises(ValueError, match='changed schema'):
        ski.sync(changed, remote=False, now=NOW)
    assert target.read_bytes() == before


def test_cli_and_upload_retry_use_existing_bundle(site_file, tmp_path, provider, monkeypatch):
    site = configured_site(site_file, tmp_path)
    monkeypatch.setattr('snowcast_runner.site_config.remote_site', lambda *a: None)
    calls = []
    def upload(site, filename):
        calls.append(filename)
        if len(calls) == 1:
            raise OSError('SSH disconnected')
    monkeypatch.setattr(ski, 'upload_bundle', upload)
    assert main(['site', 'sync-ski', str(site_file)]) == 1
    assert main(['site', 'sync-ski', str(site_file)]) == 0
    assert len(calls) == 2 and provider['calls'].count('runs') == 1
    assert main(['site', 'sync-ski', str(site_file), '--no-upload']) == 0
    assert len(calls) == 2


def test_sync_cli_checks_real_remote_helper_and_uploads_snapshot(site_file, tmp_path, provider, monkeypatch):
    site = configured_site(site_file, tmp_path)
    remote = Path(site.deploy['directory'])
    actual_run = subprocess.run
    def local_transport(command, **kwargs):
        if command[0] == 'ssh':
            return actual_run(shlex.split(command[2]), capture_output=True, **kwargs)
        assert command[0] == 'rsync'
        shutil.copyfile(command[-2], command[-1].split(':', 1)[1])
        return subprocess.CompletedProcess(command, 0)
    monkeypatch.setattr(subprocess, 'run', local_transport)
    configure(site, remote=True)
    assert main(['site', 'sync-ski', str(site_file)]) == 0
    target = remote / 'ski.geojson.gz'
    assert read_bundle(target)['snowcast']['enabled']
    assert target.read_bytes() == (site.staging / 'ski.geojson.gz').read_bytes()
    assert main(['site', 'sync-ski', str(site_file)]) == 0
    assert provider['calls'].count('runs') == 1
    before = target.read_bytes()
    config = remote / '.site-config.json'
    config.write_text(json.dumps({**site.spec, 'title': 'changed remotely'}))
    assert main(['site', 'sync-ski', str(site_file)]) == 1
    assert target.read_bytes() == before


@pytest.mark.parametrize('bad', [{'refresh_days': 0}, {'refresh_days': True}, {'buffer_km': -1}, {'buffer_km': float('nan')}, {'buffer_km': 201}, {'extra': 1}, []])
def test_invalid_options(bad, tmp_path):
    with pytest.raises(ValueError):
        ski.options(bad, tmp_path)
