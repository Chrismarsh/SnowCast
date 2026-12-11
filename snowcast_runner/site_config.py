"""Authored site selection and independent publication of model projects."""
from dataclasses import dataclass
import json
from pathlib import Path, PurePosixPath
import subprocess

from .cog_store import site_action, validate_site_spec
from .project import Project, keys, load_project, path
from .site import publish_project
from .state import workspace
from .upload import _remote_store, _validate_destination, upload


@dataclass(frozen=True)
class Site:
    file: Path
    staging: Path
    projects: list[Project]
    spec: dict
    deploy: dict | None
    observations: list
    observation_registry: Path | None
    observation_cache: Path | None
    ski: dict | None = None


def load_site(filename):
    filename = Path(filename).expanduser().resolve()
    raw = json.loads(filename.read_text())
    keys(raw, 'version title projects staging deploy overview_ranges observations ski', 'site')
    if type(raw.get('version')) is not int or raw['version'] != 1:
        raise ValueError('site.version must be 1')
    entries = raw.get('projects')
    if not isinstance(entries, list) or not entries:
        raise ValueError('site.projects must list project folders or manifest paths')
    projects = [load_project(path(filename.parent, value)) for value in entries]
    staging = path(filename.parent, raw.get('staging'))
    if any(staging == p.work or staging.is_relative_to(p.work) for p in projects):
        raise ValueError('Site staging must be outside every project work directory')
    spec = {'version': 1, 'title': raw.get('title', 'SnowCast'),
            'domains': [{'id': p.id, 'name': p.name, 'catalogue': f'data/{p.id}/catalog.json'} for p in projects],
            'overview_ranges': raw.get('overview_ranges', {})}
    from .observation_data import load_registry, public_dataset
    options = raw.get('observations', {})
    if options is False:
        entries, registry, cache = [], None, None
    else:
        keys(options, 'registry cache', 'site.observations')
        registry = path(filename.parent, options['registry']) if 'registry' in options else None
        cache = path(filename.parent, options['cache']) if 'cache' in options else None
        entries = [d for d in load_registry(registry)['datasets'] if d['enabled']]
    spec['observations'] = [public_dataset(d) for d in entries]
    validate_site_spec(spec)
    deploy = raw.get('deploy')
    if deploy is not None:
        keys(deploy, 'host directory', 'site.deploy')
        if not all(isinstance(deploy.get(k), str) for k in ('host', 'directory')):
            raise ValueError('site.deploy requires host and directory')
        _validate_destination(deploy['host'], deploy['directory'])
    from .ski import options as ski_options
    ski = ski_options(raw.get('ski'), filename.parent)
    return Site(filename, staging, projects, spec, deploy, entries, registry, cache, ski)


def remote_site(site, action, project_id=None):
    if site.deploy is None:
        raise ValueError('--upload requires site.deploy.host and site.deploy.directory')
    command = _remote_store(site.deploy['host'], site.deploy['directory'], action, project_id or '')
    # Configuration conflicts need operator action, not hours of transfer retries.
    subprocess.run(command, input=json.dumps(site.spec).encode(), check=True)


def configure(site, *, remote=False):
    if remote and site.deploy is None:
        raise ValueError('--upload requires site.deploy.host and site.deploy.directory')
    site_action('configure-site', site.staging, site.spec)
    if remote:
        remote_site(site, 'configure-site')


def publish_selected(site, project_id, *, remote=True):
    project = next((p for p in site.projects if p.id == project_id), None)
    if project is None:
        raise ValueError(f'Project {project_id} is not selected for this site')
    if remote and site.deploy is None:
        raise ValueError('Publishing uploads by default; set site.deploy.host and site.deploy.directory, '
                         'or use --no-upload for local-only publication')
    site_action('check-site', site.staging, site.spec, project_id)
    if remote:
        remote_site(site, 'check-site', project_id)
    with workspace(project):
        catalogue = publish_project(project, site.staging)
        if remote:
            destination = str(PurePosixPath(site.deploy['directory']) / 'data' / project_id)
            upload(site.staging / 'data' / project_id, site.deploy['host'], destination,
                   refresh_downloads=False)
            remote_site(site, 'register-site', project_id)
        from .archive import publish_downloads
        publish_downloads(site, project, remote=remote)
        from .observations import prepare_project, upload_observations
        payload, errors = prepare_project(site, project)
        if remote:
            upload_observations(site, payload)
        if errors:
            raise ValueError('Model published, but observations were incomplete; previous valid observations retained. '
                             + '; '.join(errors))
    # An optional overlay failure must not invalidate a completed model publish.
    from .ski import sync
    try:
        sync(site, remote=remote)
    except (ValueError, OSError, RuntimeError, subprocess.SubprocessError) as error:
        import sys
        print(f"WARNING: Model published, but ski overlay sync failed; previous overlay retained: {error}", file=sys.stderr)
    return catalogue
