"""Refresh the Western Cordillera compatibility index from its public archive."""
import argparse
from datetime import datetime, timezone
from html.parser import HTMLParser
import json
import math
from pathlib import Path
import re
import sys
import tempfile
from urllib.parse import unquote, urljoin, urlsplit
from urllib.request import Request, urlopen

SOURCE = 'https://hpfx.collab.science.gc.ca/~chm003/tiff/'
ASCII_SOURCE = 'https://hpfx.collab.science.gc.ca/~chm003/asc/'
# The flat roots above describe saved v1 listings only. Live archives moved to
# project directories; their manifests carry the actual grids, links and sizes.
PROJECT = 'western-cordillera'
ARCHIVE_INDEX = f'https://hpfx.collab.science.gc.ca/~chm003/{PROJECT}/archive-index.json'
NAME = re.compile(r'(swe|snowdepthavg|t)-0\.001x0\.001_(?P<time>\d{8}T\d{6})\.tiff?')
ASCII_NAME = re.compile(r'(swe|snowdepthavg|t)_(?P<time>\d{14})\.asc')


class Directory(HTMLParser):
    def __init__(self, source=SOURCE, pattern=NAME, time_format='%Y%m%dT%H%M%S'):
        super().__init__()
        self.source, self.pattern, self.time_format = source, pattern, time_format
        self.files = {}
        self.cells = None
        self.cell = None
        self.links = []

    def handle_starttag(self, tag, attrs):
        if tag == 'tr':
            self.cells, self.links = [], []
        elif tag == 'td' and self.cells is not None:
            self.cell = []
        elif tag == 'a' and self.cells is not None:
            href = dict(attrs).get('href', '')
            url = urlsplit(urljoin(self.source, href))
            base = urlsplit(self.source)
            name = unquote(url.path.removeprefix(base.path))
            if (url.scheme, url.netloc) == (base.scheme, base.netloc) and not url.query and not url.fragment and self.pattern.fullmatch(name):
                self.links.append(name)

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag == 'td' and self.cell is not None:
            self.cells.append(''.join(self.cell).strip())
            self.cell = None
        elif tag == 'tr' and self.cells is not None:
            size = self.cells[3] if len(self.cells) > 3 else ''
            size = size if re.fullmatch(r'\d+(?:\.\d+)?[KMGT]?', size) else None
            for name in self.links:
                try:
                    datetime.strptime(self.pattern.fullmatch(name)['time'], self.time_format)
                except ValueError:
                    continue
                self.files[name] = {'name': name, 'size': size}
            self.cells, self.cell = None, None


def make_index(html, ascii_html):
    directory = Directory()
    directory.feed(html)
    ascii_directory = Directory(ASCII_SOURCE, ASCII_NAME, '%Y%m%d%H%M%S')
    ascii_directory.feed(ascii_html)
    if not directory.files:
        raise ValueError('The directory contained no recognized TIFF files; keeping the previous index.')
    if not ascii_directory.files:
        raise ValueError('The directory contained no recognized ASCII files; keeping the previous index.')
    return {
        'version': 1, 'source': SOURCE, 'ascii_source': ASCII_SOURCE,
        'indexed_at': datetime.now(timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z'),
        'files': sorted([*directory.files.values(), *ascii_directory.files.values()], key=lambda f: f['name']),
    }


def project_index(value):
    """Validate the published v2 schema without inventing or relabelling data."""
    if not isinstance(value, dict) or value.get('version') != 2:
        raise ValueError('Expected a version 2 project archive index')
    project = value.get('project')
    if (not isinstance(project, dict) or project.get('id') != PROJECT
            or not isinstance(project.get('name'), str) or not project['name'].strip()):
        raise ValueError('Archive index must identify Western Cordillera')
    try:
        indexed_at = datetime.fromisoformat(value['indexed_at'].replace('Z', '+00:00'))
        if indexed_at.tzinfo is None:
            raise ValueError('Archive index timestamp must include a time zone')
    except (KeyError, TypeError, AttributeError, ValueError) as error:
        raise ValueError('Invalid archive index timestamp') from error
    sources = value.get('sources')
    if not isinstance(sources, list) or not sources:
        raise ValueError('Archive index contains no public sources')
    source_ids, total = set(), 0
    for source in sources:
        if (not isinstance(source, dict) or not isinstance(source.get('id'), str)
                or not re.fullmatch(r'[a-z][a-z0-9_-]{0,63}', source['id']) or source['id'] in source_ids
                or not isinstance(source.get('name'), str) or not source['name'].strip()
                or not isinstance(source.get('url'), str) or any(c.isspace() for c in source['url'])):
            raise ValueError('Invalid archive source')
        url = urlsplit(source['url'])
        if url.scheme not in ('http', 'https') or not url.netloc or url.username or url.password or url.query or url.fragment:
            raise ValueError('Invalid archive source URL')
        expected = urlsplit(ARCHIVE_INDEX)
        if url.hostname == expected.hostname and url.path.rstrip('/') != expected.path.rsplit('/', 1)[0]:
            raise ValueError('HPFX source must use the Western Cordillera project directory')
        source_ids.add(source['id'])
        if not isinstance(source.get('files'), list):
            raise ValueError('Invalid archive file list')
        paths = set()
        for entry in source['files']:
            if not isinstance(entry, dict):
                raise ValueError('Invalid archived file')
            relative = entry.get('path')
            path = re.fullmatch(r'(tiff|asc)/([a-zA-Z0-9_.+-]+)', relative) if isinstance(relative, str) else None
            resolution = entry.get('resolution')
            if (not path or path[2] != entry.get('name') or entry['path'] in paths
                    or entry.get('variable') not in ('swe', 'snowdepthavg', 't')
                    or entry.get('format') != {'tiff': 'GeoTIFF', 'asc': 'ASCII'}[path[1]]
                    or not isinstance(resolution, list) or len(resolution) != 2
                    or not all(type(n) in (int, float) and math.isfinite(n) and n > 0 for n in resolution)
                    or not isinstance(entry.get('crs'), str) or not re.fullmatch(r'EPSG:\d+', entry['crs'])
                    or type(entry.get('bytes')) is not int or not 0 <= entry['bytes'] <= 2**53 - 1):
                raise ValueError('Invalid archived file metadata')
            try:
                date = datetime.strptime(entry['time'], '%Y-%m-%dT%H:%M:%SZ')
                if date.strftime('%Y-%m-%dT%H:%M:%SZ') != entry['time']:
                    raise ValueError('Noncanonical timestamp')
            except (KeyError, TypeError, ValueError) as error:
                raise ValueError('Invalid archived file timestamp') from error
            sidecars = entry.get('sidecars', [])
            if (not isinstance(sidecars, list) or any(not isinstance(name, str)
                    or not re.fullmatch(r'(tiff|asc)/[a-zA-Z0-9_.+-]+', name) for name in sidecars)):
                raise ValueError('Invalid archive sidecar path')
            paths.add(entry['path'])
            total += 1
    if not total:
        raise ValueError('Archive index contains no downloadable files; keeping the previous index.')
    return value


def write_index(index, output):
    output = Path(output)
    output.parent.mkdir(parents=True, exist_ok=True)
    # Atomic replacement lets the host serve this index during a scheduled refresh.
    with tempfile.NamedTemporaryFile(mode='w', dir=output.parent, delete=False) as temporary:
        path = Path(temporary.name)
        json.dump(index, temporary, separators=(',', ':'))
        temporary.write('\n')
    try:
        path.chmod(0o644)
        path.replace(output)
    finally:
        path.unlink(missing_ok=True)


def read_listing(source, listing):
    if listing:
        return Path(listing).read_text()
    request = Request(source, headers={'User-Agent': 'SnowCast-download-index/1.0', 'Cache-Control': 'no-cache'})
    with urlopen(request, timeout=25) as response:
        content = response.read(5_000_001)
        if len(content) > 5_000_000:
            raise ValueError('Archive metadata exceeds 5 MB')
        return content.decode('utf-8')


def refresh(output, listing=None, allow_stale=False, ascii_listing=None):
    if bool(listing) != bool(ascii_listing):
        raise ValueError('Provide both --listing and --ascii-listing for an offline refresh')
    try:
        index = (make_index(read_listing(SOURCE, listing), read_listing(ASCII_SOURCE, ascii_listing))
                 if listing else project_index(json.loads(read_listing(ARCHIVE_INDEX, None))))
        write_index(index, output)
        count = len(index['files']) if index['version'] == 1 else sum(len(s['files']) for s in index['sources'])
        print(f"Indexed {count} daily GeoTIFF/ASCII files → {output}")
    except Exception as error:
        if allow_stale and Path(output).is_file():
            previous = json.loads(Path(output).read_text())
            if listing:
                valid = previous.get('version') == 1 and previous.get('source') == SOURCE and previous.get('files')
            else:
                if previous.get('version') == 1:
                    raise ValueError('Cannot reuse a legacy v1 snapshot: its flat HPFX download URLs are retired. '
                                     f'Refresh from {ARCHIVE_INDEX}.') from error
                valid = project_index(previous)
            if valid:
                print(f"WARNING: Could not refresh download index: {error}. Using snapshot from {previous['indexed_at']}.", file=sys.stderr)
                return
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--output', type=Path, default=Path('download-index.json'))
    parser.add_argument('--listing', type=Path, help='Read a saved legacy TIFF directory listing instead of the live project manifest')
    parser.add_argument('--ascii-listing', type=Path, help='Saved legacy ASCII directory listing; use together with --listing')
    parser.add_argument('--allow-stale', action='store_true', help='Keep an existing index if refreshing fails')
    args = parser.parse_args()
    refresh(args.output, args.listing, args.allow_stale, args.ascii_listing)


if __name__ == '__main__':
    main()
