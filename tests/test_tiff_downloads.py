from copy import deepcopy
import json
from pathlib import Path

import pytest

from snowcast_runner import downloads as indexer


def row(name, size='379M'):
    return f'<tr><td><img alt="[IMG]"></td><td><a href="{name}">shortened name</a></td><td>2026-03-18 10:45</td><td>{size}</td><td></td></tr>'


def project_fixture():
    return json.loads((Path(__file__).parent / 'fixtures' / 'downloads' / 'archive-index.json').read_text())


def test_parses_real_directory_layout_and_utc_filenames():
    fine = 'swe-0.001x0.001_20260317T230000.tiff'
    coarse = 'snowdepthavg-0.01x0.01_20260316T230000.tiff'
    ascii_name = 'swe_20260317230000.asc'
    result = indexer.make_index(row(fine) + row(indexer.SOURCE + coarse, '1.0G') + row(fine),
                                row(indexer.ASCII_SOURCE + ascii_name, '1.2M'))
    assert result['source'] == indexer.SOURCE
    assert result['ascii_source'] == indexer.ASCII_SOURCE
    assert result['files'] == [{'name': fine, 'size': '379M'}, {'name': ascii_name, 'size': '1.2M'}]


def test_rejects_external_links_unrecognized_grids_and_impossible_dates():
    good = 't-0.001x0.001_20260228T230000.tiff'
    bad = ['../' + good, 'https://example.com/' + good, good + '?download=1',
           good.replace('0228', '0230'), good.replace('0.001x0.001', '0.001x0.01'), 'catalog.json']
    ascii_name = 't_20260228230000.asc'
    bad_ascii = ['../' + ascii_name, 'https://example.com/' + ascii_name, ascii_name + '?x=1',
                 ascii_name.replace('0228', '0230'), ascii_name.replace('.asc', '.prj'),
                 ascii_name.replace('t_', 'unknown_'), indexer.SOURCE + ascii_name]
    result = indexer.make_index(row(good, '-') + ''.join(row(name) for name in bad),
                                row(ascii_name) * 2 + ''.join(row(name) for name in bad_ascii))
    assert result['files'] == [{'name': good, 'size': None}, {'name': ascii_name, 'size': '379M'}]


def test_ci_fixture_refresh_writes_both_formats_without_network(tmp_path, monkeypatch):
    def unexpected_request(*args, **kwargs):
        raise AssertionError('Offline CI fixtures must not contact the archive')

    monkeypatch.setattr(indexer, 'urlopen', unexpected_request)
    fixtures = Path(__file__).parent / 'fixtures' / 'downloads'
    output = tmp_path / 'download-index.json'
    indexer.refresh(output, fixtures / 'tiff.html', ascii_listing=fixtures / 'ascii.html')
    result = json.loads(output.read_text())
    assert result['version'] == 1
    assert result['source'] == indexer.SOURCE
    assert result['ascii_source'] == indexer.ASCII_SOURCE
    assert result['files'] == [
        {'name': 'swe-0.001x0.001_20260317T230000.tiff', 'size': '379M'},
        {'name': 'swe_20260317230000.asc', 'size': '1.2M'},
    ]


def test_empty_or_failed_refresh_never_replaces_a_working_index(tmp_path, monkeypatch):
    output = tmp_path / 'index.json'
    original = indexer.make_index(row('swe-0.001x0.001_20260317T230000.tiff'), row('swe_20260317230000.asc'))
    indexer.write_index(original, output)
    html = tmp_path / 'listing.html'
    html.write_text('<h1>Service unavailable</h1>')
    ascii_html = tmp_path / 'ascii.html'
    ascii_html.write_text(row('swe_20260317230000.asc'))
    with pytest.raises(ValueError, match='no recognized TIFF'):
        indexer.refresh(output, html, ascii_listing=ascii_html)
    assert json.loads(output.read_text()) == original

    original = project_fixture()
    indexer.write_index(original, output)
    def failed(*args, **kwargs):
        raise TimeoutError('network timeout')
    monkeypatch.setattr(indexer, 'urlopen', failed)
    indexer.refresh(output, allow_stale=True)
    assert json.loads(output.read_text()) == original
    with pytest.raises(TimeoutError):
        indexer.refresh(tmp_path / 'absent.json', allow_stale=True)


def test_ascii_failure_retains_both_previous_archives(tmp_path, monkeypatch):
    original = indexer.make_index(row('swe-0.001x0.001_20260317T230000.tiff'), row('swe_20260317230000.asc'))
    output = tmp_path / 'index.json'
    indexer.write_index(original, output)
    html, ascii_html = tmp_path / 'tiff.html', tmp_path / 'ascii.html'
    html.write_text(row('swe-0.001x0.001_20260318T230000.tiff'))
    ascii_html.write_text('<h1>Service unavailable</h1>')
    with pytest.raises(ValueError, match='no recognized ASCII'):
        indexer.refresh(output, html, ascii_listing=ascii_html)
    assert json.loads(output.read_text()) == original


def test_live_refresh_preserves_authoritative_project_manifest_and_mirrors(tmp_path, monkeypatch):
    original = project_fixture()
    mirror = deepcopy(original['sources'][0])
    mirror.update(id='object-store', name='Object storage', url='https://archive.example/western-cordillera/')
    original['sources'].append(mirror)
    sources = []
    def listing(source, saved):
        sources.append((source, saved))
        return json.dumps(original)
    monkeypatch.setattr(indexer, 'read_listing', listing)
    output = tmp_path / 'download-index.json'
    indexer.refresh(output)
    assert sources == [(indexer.ARCHIVE_INDEX, None)]
    assert json.loads(output.read_text()) == original  # Includes attribution, grids, bytes and sidecars.


@pytest.mark.parametrize(('field', 'value'), [
    ('path', '../swe.tiff'), ('path', None), ('name', 'other.tiff'),
    ('format', 'ASCII'), ('variable', 'unknown'), ('time', '2026-02-30T23:00:00Z'),
    ('resolution', [float('nan'), 1]), ('crs', 'not-a-crs'), ('bytes', -1),
    ('sidecars', ['tiff/../../outside.tiff']),
])
def test_invalid_project_files_never_replace_working_snapshot(tmp_path, monkeypatch, field, value):
    previous = project_fixture()
    output = tmp_path / 'download-index.json'
    indexer.write_index(previous, output)
    invalid = deepcopy(previous)
    invalid['sources'][0]['files'][0][field] = value
    monkeypatch.setattr(indexer, 'read_listing', lambda *args: json.dumps(invalid))
    with pytest.raises(ValueError):
        indexer.refresh(output)
    assert json.loads(output.read_text()) == previous


@pytest.mark.parametrize('mutation', ['project', 'empty', 'url', 'wrong-project-url', 'retired-url', 'duplicate-source', 'timestamp'])
def test_rejects_wrong_project_empty_or_invalid_source_metadata(mutation):
    invalid = project_fixture()
    if mutation == 'project':
        invalid['project']['id'] = 'tvc'
    elif mutation == 'empty':
        invalid['sources'][0]['files'] = []
    elif mutation == 'url':
        invalid['sources'][0]['url'] = 'javascript:alert(1)'
    elif mutation == 'wrong-project-url':
        invalid['sources'][0]['url'] = 'https://hpfx.collab.science.gc.ca/~chm003/tvc/'
    elif mutation == 'retired-url':
        invalid['sources'][0]['url'] = indexer.SOURCE
    elif mutation == 'duplicate-source':
        invalid['sources'].append(deepcopy(invalid['sources'][0]))
    else:
        invalid['indexed_at'] = '2026-02-30T23:00:00Z'
    with pytest.raises(ValueError):
        indexer.project_index(invalid)


def test_failed_live_refresh_explicitly_rejects_retired_flat_url_snapshot(tmp_path, monkeypatch):
    output = tmp_path / 'download-index.json'
    old = indexer.make_index(row('swe-0.001x0.001_20260317T230000.tiff'), row('swe_20260317230000.asc'))
    indexer.write_index(old, output)
    def failed(*args):
        raise TimeoutError('Archive unavailable')
    monkeypatch.setattr(indexer, 'read_listing', failed)
    with pytest.raises(ValueError, match='flat HPFX download URLs are retired'):
        indexer.refresh(output, allow_stale=True)
    assert json.loads(output.read_text()) == old
