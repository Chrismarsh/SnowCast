"""Telemetry tests are offline; fixtures exercise the provider's actual formats."""
from concurrent.futures import ThreadPoolExecutor
from copy import deepcopy
from datetime import datetime, timezone
import gzip
import io
import json
from pathlib import Path

import pytest

from snowcast_runner import realtime, observations
from snowcast_runner.cli import main
from snowcast_runner.cog_store import atomic_json, commit_observations
from snowcast_runner.observation_data import load_registry, public_dataset, require_source
from snowcast_runner.project import load_project
from snowcast_runner.site_config import load_site
from test_project_runner import project_file
from test_canswe import regional_site, regional_source
from test_site_config import site_file

NOW = datetime(2026, 12, 11, 23, tzinfo=timezone.utc)


def chart(labels='12-11 08,12-11 15,12-11 16', values='1,2,NAN', *, unit='m', caption='Dec 11, 2026', offset=-6):
    return (f'<chart subcaption="{caption}" yaxisname="Snow [{unit}]" xaxisname="Time (UTC{offset:+})" '
            f'compactdatamode="1" dataseparator=","><categories>{labels}</categories>'
            f'<dataset>{values}</dataset></chart>').encode()


@pytest.fixture
def entry():
    entry = deepcopy(load_registry()['datasets'][1])
    entry['_stations'] = [deepcopy(next(s for s in entry['_stations'] if s['id'] == 'upper-clearing'))]
    station = entry['_stations'][0]
    station['feeds'] = {'depth': {'url': 'https://example.org/depth.xml', 'unit': 'm'},
                        'swe': {'url': 'https://example.org/swe.xml', 'unit': 'mm'}}
    return entry


def test_chart_utc_conversion_year_rollover_and_latest_times():
    samples = realtime.parse_feed(chart('12-31 16,12-31 20,01-01 01', '1,2,3', caption='Jan 1, 2027'),
                                  variable='depth', unit='m', utc_offset_hours=-6)
    assert samples == [('2026-12-31T22:00:00Z', 1), ('2027-01-01T02:00:00Z', 2), ('2027-01-01T07:00:00Z', 3)]
    # A leap-day label before Jan 2025 belongs to the preceding leap year.
    samples = realtime.parse_feed(chart('02-28 23,02-29 00,03-01 00', '0,1,2', caption='Mar 1, 2024'),
                                  variable='swe', unit='m', utc_offset_hours=-6)
    assert samples[1] == ('2024-02-29T06:00:00Z', 1000)


def test_clock_only_labels_cross_midnight_and_keep_source_offset():
    samples = realtime.parse_feed(chart('17:06,23:06,05:06,11:06', '10,20,30,40', unit='cm', offset=-7),
                                  variable='depth', unit='cm', utc_offset_hours=-7)
    assert samples == [('2026-12-11T00:06:00Z', .1), ('2026-12-11T06:06:00Z', .2),
                       ('2026-12-11T12:06:00Z', .3), ('2026-12-11T18:06:00Z', .4)]


def test_missing_zero_negative_and_unit_override_are_explicit():
    samples = realtime.parse_feed(chart('12-11 08,12-11 09,12-11 10,12-11 11', 'NAN,0,-1,2', unit='cm'),
                                  variable='depth', unit='cm', utc_offset_hours=-6)
    assert [v for _, v in samples] == [0, -.01, .02]
    samples = realtime.parse_feed(chart(values='NAN,0,2', unit='cm'), variable='depth', unit='m', label_unit='cm', utc_offset_hours=-6)
    assert samples[-1][1] == 2


@pytest.mark.parametrize('xml', [chart(unit='cm'), chart(offset=-7), chart(values='1,2'),
                                chart(caption='bad'), chart(labels='bad,bad,bad'),
                                chart(values='1,broken,3'), b'<!DOCTYPE chart><chart/>'])
def test_changed_units_offsets_schema_or_dates_fail_closed(xml):
    with pytest.raises(ValueError):
        realtime.parse_feed(xml, variable='depth', unit='m', utc_offset_hours=-6)


def test_parallel_runs_refresh_once_daily_and_keep_latest_valid_per_variable(entry, tmp_path, monkeypatch):
    calls = []
    def fetch(request, **kwargs):
        calls.append(request.full_url)
        return io.BytesIO(chart(values='5,NAN,9', unit='mm') if request.full_url.endswith('swe.xml') else chart())
    monkeypatch.setattr(realtime, 'urlopen', fetch)
    with ThreadPoolExecutor(2) as pool:
        paths = list(pool.map(lambda _: realtime.refresh(entry, cache=tmp_path, now=NOW), range(2)))
    assert len(calls) == 2 and paths[0] == paths[1]
    snapshot = json.loads(paths[0].read_text())
    daily = snapshot['stations']['upper-clearing']['days']['2026-12-11']
    assert daily == {'depth': {'time': '2026-12-11T21:00:00Z', 'value': 2},
                     'swe': {'time': '2026-12-11T22:00:00Z', 'value': 9}}
    assert require_source(entry, cache=tmp_path) == paths[0]


def test_retry_partial_failure_older_feeds_and_retention(entry, tmp_path, monkeypatch):
    monkeypatch.setattr(realtime, 'urlopen', lambda request, **kw: io.BytesIO(chart(unit='mm' if 'swe.xml' in request.full_url else 'm')))
    path = realtime.refresh(entry, cache=tmp_path, now=NOW)
    original = json.loads(path.read_text())['stations']['upper-clearing']['days']
    def failing(request, **kw):
        if 'depth.xml' in request.full_url:
            raise OSError('offline')
        return io.BytesIO(chart('12-11 07', '88', unit='mm'))
    monkeypatch.setattr(realtime, 'urlopen', failing)
    realtime.refresh(entry, cache=tmp_path, force=True, now=NOW)
    station = json.loads(path.read_text())['stations']['upper-clearing']
    assert station['days'] == original  # old payload cannot overwrite a newer reading
    assert station['feeds']['depth']['error'] == 'offline'
    monkeypatch.setattr(realtime, 'urlopen', lambda *a, **kw: io.BytesIO(chart(values='0,0,0', unit='m')))
    # The corrected, same-timestamp depth value replaces its earlier value.
    realtime.refresh(entry, cache=tmp_path, force=True, now=NOW)
    assert json.loads(path.read_text())['stations']['upper-clearing']['days']['2026-12-11']['depth']['value'] == 0
    entry['source']['retention_days'] = 1
    realtime.refresh(entry, cache=tmp_path, now=datetime(2026, 12, 12, 23, tzinfo=timezone.utc))
    assert json.loads(path.read_text())['stations']['upper-clearing']['days'] == {}


def test_unconfirmed_units_are_not_fetched_or_published_as_measurements(entry, tmp_path, monkeypatch):
    entry['_stations'][0]['feeds'] = {'depth': {'url': 'https://example.org/depth.xml', 'unit': 'cm', 'unit_confirmed': False}}
    monkeypatch.setattr(realtime, 'urlopen', lambda *a, **kw: pytest.fail('Unconfirmed units must be withheld'))
    path = realtime.refresh(entry, cache=tmp_path, now=NOW)
    index = realtime.prepare(path, tmp_path / 'output', domains=[], entry=entry)
    station = index['stations'][0]
    assert station['first'] is None and station['counts']['depth'] == 0
    assert 'unconfirmed' in station['feeds']['depth']['error']


def test_future_feed_does_not_replace_cached_data(entry, tmp_path, monkeypatch):
    monkeypatch.setattr(realtime, 'urlopen', lambda request, **kw: io.BytesIO(chart(caption='Dec 12, 2026', labels='12-12 15', values='2', unit='mm' if 'swe.xml' in request.full_url else 'm')))
    path = realtime.refresh(entry, cache=tmp_path, now=NOW)
    station = json.loads(path.read_text())['stations']['upper-clearing']
    assert station['days'] == {} and 'future' in station['feeds']['swe']['error']


def test_corrupt_cache_is_preserved_before_rebuilding(entry, tmp_path, monkeypatch):
    path = realtime.cache_path(entry, tmp_path); path.parent.mkdir(parents=True)
    path.write_bytes(b'broken json')
    monkeypatch.setattr(realtime, 'urlopen', lambda request, **kw: io.BytesIO(chart(unit='mm' if 'swe.xml' in request.full_url else 'm')))
    realtime.refresh(entry, cache=tmp_path, now=NOW)
    assert json.loads(path.read_text())['stations']['upper-clearing']['days']
    assert next(path.parent.glob('daily-corrupt-*.json')).read_bytes() == b'broken json'


def test_publish_uses_snapshot_cache_and_merges_newest_across_projects(entry, regional_site, tmp_path, monkeypatch):
    station_file = tmp_path / 'stations.json'
    station_file.write_text(json.dumps({'version': 1, 'stations': entry.pop('_stations')}))
    entry['source']['stations'] = str(station_file)
    registry = tmp_path / 'registry.json'; registry.write_text(json.dumps({'version': 1, 'datasets': [entry]}))
    entry = load_registry(registry)['datasets'][0]
    raw = json.loads(regional_site.read_text()); raw['observations'] = {'registry': str(registry), 'cache': str(tmp_path / 'cache')}
    regional_site.write_text(json.dumps(raw)); site = load_site(regional_site)
    atomic_json(site.staging / '.site-config.json', site.spec)
    monkeypatch.setattr(realtime, 'urlopen', lambda request, **kw: io.BytesIO(chart(unit='mm' if 'swe.xml' in request.full_url else 'm')))
    path = realtime.refresh(entry, cache=site.observation_cache, now=NOW)
    old_payload, errors = observations.prepare_project(site, site.projects[0]); assert not errors
    newer = json.loads(path.read_text()); newer['checked_at'] = '2026-12-12T23:00:00Z'
    newer['stations']['upper-clearing']['days']['2026-12-12'] = {'swe': {'time': '2026-12-12T12:00:00Z', 'value': 50}}
    atomic_json(path, newer)
    monkeypatch.setattr(realtime, 'urlopen', lambda *a, **kw: pytest.fail('publish must stay offline'))
    _, errors = observations.prepare_project(site, site.projects[1]); assert not errors
    # Replaying an old project's upload cannot roll back the shared live series.
    commit_observations(site.staging, old_payload)
    public = json.loads((site.staging / 'observations.json').read_text())['datasets'][0]
    assert public['through'] == '2026-12-12' and public['checked_at'] == newer['checked_at']
    index = json.loads((site.staging / public['index']).read_text())
    assert len(index['stations']) == 1 and len(index['domains']) == 2
    station = index['stations'][0]
    detail = json.loads(gzip.decompress((site.staging / 'observations/realtime' / station['href']).read_bytes()))
    assert detail['records'][-1] == ['2026-12-12', 50, None, '', '', '', '']
    assert detail['observed_at']['2026-12-12']['swe'] == '2026-12-12T12:00:00Z'
    assert station['source_url'].startswith('https://')
    assert str(tmp_path) not in json.dumps(public)
    # Also protect a newer contribution from an older upload of the same project.
    observations.prepare_project(site, site.projects[0])
    commit_observations(site.staging, old_payload)
    private = json.loads((site.staging / '.observation-projects/realtime/west.json').read_text())
    assert private['index']['dataset']['checked_at'] == newer['checked_at']


def test_run_refreshes_even_when_model_is_already_current(project_file, monkeypatch):
    raw = json.loads(project_file.read_text()); raw.pop('observations'); project_file.write_text(json.dumps(raw))
    seen = []
    monkeypatch.setattr(realtime, 'refresh_project', lambda p: seen.append(p.id))
    monkeypatch.setattr('snowcast_runner.model.run_model', lambda p: 'up_to_date')
    assert main(['run', str(project_file)]) == 0
    assert seen == ['west']


def test_refresh_failure_does_not_fail_model_run(project_file, monkeypatch, capsys):
    raw = json.loads(project_file.read_text()); raw['observations'] = {'registry': 'missing.json'}; project_file.write_text(json.dumps(raw))
    monkeypatch.setattr('snowcast_runner.model.run_model', lambda p: 'up_to_date')
    assert main(['run', str(project_file)]) == 0
    assert 'model run continues' in capsys.readouterr().err


def test_default_station_selection_and_configuration():
    entry = load_registry()['datasets'][1]
    assert len(entry['_stations']) == 19
    assert sum(bool(s['feeds'].get('swe')) for s in entry['_stations']) == 5
    assert sum(s['feeds']['depth'].get('unit_confirmed') is False for s in entry['_stations']) == 4
    assert not {'athabasca', 'cougar-creek'} & {s['id'] for s in entry['_stations']}
    assert public_dataset(entry)['kind'] == 'realtime'
    assert '_stations' not in public_dataset(entry)
