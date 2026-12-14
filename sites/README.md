# Run and publish a SnowCast website

This is the end-to-end guide for a shared website containing Western Cordillera,
TVC and other independent model projects. Commands below run from the **SnowCast
checkout root** in the Python environment where the runner is installed. The
production examples use `sites/snowcast.json` and `/var/www/html/v3/`. Testing
uses `sites/snowcast-testing.json` and `/var/www/html/v3-testing/`. Match the
site config and UI upload destination as shown below.

- [What each command does](#what-each-command-does)
- [Production and testing](#production-and-testing)
- [First setup or migration](#first-setup-or-migration)
- [Daily model updates](#daily-model-updates)
- [Build and deploy the UI](#build-and-deploy-the-ui)
- [Local-only preview](#local-only-preview)
- [What to rerun after a change](#what-to-rerun-after-a-change)
- [Where configuration and data live](#where-configuration-and-data-live)
- [Observation datasets](#observation-datasets)
- [Ski runs and lifts](#ski-runs-and-lifts)
- [Troubleshooting](#troubleshooting)

## What each command does

| Command | Result | When to use it |
| --- | --- | --- |
| `snowcast download-data canswe` | Downloads and verifies the full pinned CanSWE source in the shared local cache | Once per cache/release, or to repair an invalid cache |
| `snowcast download-data realtime` | Refreshes the daily telemetry cache, including a same-day retry | Initial setup or manual retry; routine `run` refreshes at most once per UTC day |
| `snowcast site validate SITE_CONFIG` | Validates the site and observation configuration without publishing | Before configuration changes |
| `snowcast site configure SITE_CONFIG` | Applies project selection/order, display settings and observation configuration to local staging | First setup and configuration changes |
| `snowcast site configure SITE_CONFIG --upload` | Applies that configuration to both local staging and the configured webserver | First remote setup and configuration changes |
| `snowcast run PROJECT` | Prepares forcing/configuration, runs or resumes CHM, postprocesses successful new output, and refreshes real-time observations once per UTC day | Each model update, for each project |
| `snowcast postprocess PROJECT` | Processes existing CHM output | If postprocessing was skipped or needs to be repeated |
| `snowcast archive PROJECT [--destination ID]` | Copies original TIFF/ASCII products to the project’s configured storage backends | After postprocessing; separate from Web UI publication |
| `snowcast archive PROJECT --dry-run` | Shows changed-file counts without contacting destinations | Before the first archive or a configuration change |
| `snowcast publish SITE_CONFIG --project ID` | Builds local COGs/catalogue, prepares cached observation subsets, uploads the selected project's data and updates the website manifests | After that project's output is ready; uploads by default |
| `snowcast publish SITE_CONFIG --project ID --no-upload` | Prepares the same model and observation data in local staging | Local testing; no SSH/rsync or observation downloads |
| `snowcast site sync-ski SITE_CONFIG [--no-upload]` | Refreshes the ski overlay if due and publishes all selected, available regions | Initial ski setup, independent cron or retry; uploads by default |
| `npm --prefix webui run build` | Compiles the UI into `webui/dist/` | After UI code/dependency changes |
| `snowcast deploy-ui --dist webui/dist --site-dir DIRECTORY` | Installs an already-built UI into a **local or mounted** directory, preserving published data | Local installation; does not upload over SSH |
| `rsync … webui/dist/ USER@HOST:/var/www/html/v3/` | Uploads the compiled UI to the webserver | Initial UI installation and UI updates |

**`publish` does not run `site configure`, download observation sources, or build
or deploy the UI, or upload original archives.** `archive` handles original
TIFF/ASCII storage separately. `run` does not publish or archive. `site configure` does not run CHM or
create observation subsets. Building the UI does not install it on the server.

There is one project-data publishing command. The earlier `site publish`,
`publish PROJECT --site-dir ...`, and `site prepare-canswe` forms are retired.

## Production and testing

Use the unsuffixed site configuration for production and `-testing` for testing:

| Environment | Authored configuration | Example to copy | Local staging | Remote directory |
| --- | --- | --- | --- | --- |
| Production | `sites/snowcast.json` | `sites/snowcast.example.json` | `site-staging/` | `/var/www/html/v3/` |
| Testing | `sites/snowcast-testing.json` | `sites/snowcast-testing.example.json` | `site-staging-testing/` | `/var/www/html/v3-testing/` |

The filename is a convention: the `deploy` fields determine the remote target.
Keep separate staging directories when using both environments. Project paths,
observation cache and HPFX archive settings can be shared. Original archive
uploads are independent of the website environment.

If your existing `sites/snowcast.json` still targets testing, preserve it first
(skip the copy if you already have a testing configuration):

```bash
cp -n sites/snowcast.json sites/snowcast-testing.json
```

Then edit the two configurations to match the table. In `snowcast.json`, use
`"staging": "../site-staging"` and `deploy.directory` `/var/www/html/v3`.
In `snowcast-testing.json`, use `"staging": "../site-staging-testing"` and
`deploy.directory` `/var/www/html/v3-testing`. Keep your actual SSH host, project
selection and observation settings. If you already created a
`snowcast-production.json`, its settings belong in `snowcast.json` instead.

Follow the production setup/publish/UI steps below to promote the existing model
outputs. **Changing `deploy.host` or `deploy.directory` requires configuration of
the new remote destination with `--upload` before publishing.** A configured
`/v3-testing/` does not configure `/v3/`. For testing, explicitly select its
configuration:

```bash
snowcast site configure sites/snowcast-testing.json --upload
snowcast publish sites/snowcast-testing.json --project western-cordillera
snowcast publish sites/snowcast-testing.json --project tvc
```

Use `/var/www/html/v3-testing/` as the UI rsync destination for those commands.
The same compiled UI works in both directories because its URLs are relative.
Scheduled publication commands must select the matching configuration file.

## First setup or migration

This order also applies when moving from the old committed CanSWE ZIP to the
cached-source workflow. Keep existing project output and your authored settings.

### 1. Install the updated runner and select projects

```bash
python -m pip install -e .
```

Use the updated checkout containing the observation-registry changes. An editable
installation follows that checkout's Python code; rerun installation when package
metadata/dependencies change. A non-editable installation must be reinstalled to
pick up code and packaged registry updates.

For a new production site, copy `sites/snowcast.example.json` to
`sites/snowcast.json` and edit it. For testing, copy
`sites/snowcast-testing.example.json` to `sites/snowcast-testing.json`. Keep your
existing authored settings when updating an installation; pulling the examples
does not modify those settings.

```json
{
  "version": 1,
  "title": "SnowCast",
  "projects": ["../projects/western-cordillera", "../projects/tvc"],
  "staging": "../site-staging",
  "deploy": {
    "host": "USER@HOST",
    "directory": "/var/www/html/v3"
  }
}
```

Replace `USER@HOST` with your SSH destination/alias. Paths resolve relative to
the **site config file**, not your shell's working directory. Each project entry
is a project folder or its `snowcast.json`. IDs/names come from those manifests;
IDs must be unique. TVC is your own project and is not supplied by the example.
See the [project guide](../projects/README.md) to create/validate model projects.

`staging` must be outside every project's `work/` directory. Later projects in
the list draw above earlier ones where domains overlap. Without an override,
the shared overview uses the widest project scale. `overview_ranges` can set a
fixed shared overview scale; named projects retain their own scales. SWE scales
now adjust at publication using the highest daily 95th percentile of positive SWE
in each project's latest 21 model days, rounded up to 200 mm steps. The scale can rise
with accumulation and fall as older peaks leave the window during melt. See
[rolling SWE colour scales](../projects/README.md#rolling-swe-colour-scale)
for the minimum, fixed-mode opt-out, and upgrade behaviour. Remove an existing
`overview_ranges.swe` override if the shared overview should adjust too, then
configure the site with `--upload` before republishing.

Omitting `observations` uses the installed registry and default cache. Optional
registry/cache overrides are described [below](#observation-datasets). Set
`"observations": false` for a model-only site.

### 2. Populate the observation cache

```bash
snowcast download-data canswe
snowcast download-data realtime
```

The CanSWE command downloads and verifies the pinned release, or verifies/reuses a cached copy.
The real-time command reads the public station feeds and retains their latest valid
SWE and snow-depth reading separately for each UTC day.
It does not upload observations or alter the website. With custom registry/cache
settings, pass the matching `--registry` and `--cache` options to this command.

### 3. Configure local staging and the remote website

```bash
snowcast site validate sites/snowcast.json
snowcast site configure sites/snowcast.json --upload
```

**The command defaults differ:** `site configure` without `--upload` configures
only local staging, while `publish` uploads by default. For a website, use
`site configure ... --upload`; for local-only work, pair plain `site configure`
with `publish ... --no-upload`.

Configuration can precede the first model publication. Selected projects without
published catalogues are marked unavailable. This is an explicit step: `publish`
checks the installed configuration and fails if it is missing or has changed.

Repeat configuration after changing the selected projects, their order/names,
overview ranges or enabled observation settings. Configure before starting
publishers using the new settings. Old publishers cannot restore removed entries.
Removing a project hides it and retains its files; configuration does not delete
model products or observation histories.

Also repeat configuration after changing the staging directory, SSH host or
remote directory. Use `--upload` when setting up the remote website, even if the
same project selection was already configured at another destination.

### 4. Publish each project's output and observation contribution

If model output is not yet postprocessed, first complete `snowcast run PROJECT`
(or `snowcast postprocess PROJECT` for existing CHM output). Then:

```bash
snowcast publish sites/snowcast.json --project western-cordillera
snowcast publish sites/snowcast.json --project tvc
```

Publish **each existing project once** when migrating observations. Publishing TVC
only contributes TVC's stations; it does not prepare Western Cordillera's stations.
After both publish, their selections are merged and overlap is deduplicated.
An unpublished project does not block the others.

### 5. Build and deploy the updated UI once

Follow [Build and deploy the UI](#build-and-deploy-the-ui). The old UI requests the
legacy `observations/canswe/index.json`; the new publisher writes a public
`observations.json` pointing to versioned indexes. **Newly published observations
will not appear in the old UI.** Uploading only model/observation data is therefore
insufficient for this migration.

After deployment, reload the page and enable **Map layers → Observations → CanSWE
stations**. Station visibility defaults to off and is remembered by the browser.

## Daily model updates

Once configured, run and publish each project once per update:

```bash
snowcast run projects/western-cordillera &&
snowcast publish sites/snowcast.json --project western-cordillera

snowcast run projects/tvc &&
snowcast publish sites/snowcast.json --project tvc
```

For configured original archives, insert `snowcast archive PROJECT` between
`run` and `publish` for each project. For example:

```bash
snowcast run projects/tvc &&
snowcast archive projects/tvc &&
snowcast publish sites/snowcast.json --project tvc
```

Without archives, that is two `run` commands and two `publish` commands. `&&`
starts publication only when that project's run succeeds. If the outputs are
already postprocessed, use just `publish`. Routine data updates need no
`site configure`, CanSWE download or npm build while their settings/releases and
UI code remain unchanged.

`run` updates forcing metadata when the project uses an archive, prepares a fixed
forcing snapshot, runs/resumes CHM and postprocesses completed output. It indexes
existing met files; supplying the meteorological archive is a separate workflow.
Index-only forcing is externally maintained. A separate `met-update` invocation
is optional for archive-backed projects. `run --no-postprocess` skips postprocessing;
a run that is already up to date also skips new processing.

### Parallel projects and locks

The two `run … && publish …` pairs can run in separate shells or scheduled jobs,
subject to your cluster's resources. Keep each project's run and publish in order.

| Shared resource | Behaviour |
| --- | --- |
| Different project work directories | Model runs can proceed independently |
| The same project work directory | A second active writer fails with `PROJECT is already running`; it does not queue behind the first |
| The same forcing index, explicitly configured by two archive-backed projects | The second metadata writer waits for the first, then reads the updated index |
| CanSWE source cache | Concurrent downloaders wait and reuse the verified source |
| Observation conversion in one site's staging directory | Conversion is serialized; unchanged selections reuse the generated subset |
| Site registration and observation manifest | A lock merges independent project updates so one project does not erase another |

Two projects sharing only an archive do not automatically share an index. Set
both `forcing.archive` and the same explicit `forcing.index` to share incremental
indexing; see [forcing configuration](../projects/README.md#forcing-and-simulation-period).

## Build and deploy the UI

Build from the updated checkout, with its Python environment active. npm's
prebuild step uses the installed runner to refresh the original-download index;
it does not download or convert CanSWE. Node is needed on the build machine, not
the webserver. See the [UI guide](../webui/README.md#build-and-deploy) for prerequisites.

```bash
npm --prefix webui ci
npm --prefix webui run build
```

Then upload the **entire compiled application**, including HTML and hashed assets,
to the same host/directory as the site's `deploy` settings:

```bash
rsync -rt --protect-args \
  --exclude=data/ --exclude=observations/ --exclude=observations.json \
  --exclude=site.json --exclude=.site-config.json --exclude=domains.json \
  --exclude=ski.geojson.gz --exclude=.ski-build/ \
  --exclude=demo/ --exclude=demo-site/ \
  webui/dist/ USER@HOST:/var/www/html/v3/
```

This command deploys the UI to **production**. For testing, use the same
exclusions with destination `USER@HOST:/var/www/html/v3-testing/`, matching
`sites/snowcast-testing.json`. Replace `USER@HOST`; do not add `--delete` over a
site containing published data.
The exclusions protect generated model/observation manifests and assets, including
when an older checkout left stale observations in `webui/public/`. A hard refresh
loads newly deployed HTML/JavaScript; it cannot replace old files still on the
server. Open `https://www.snowcast.ca/v3/` after updating that installation.

For installation on a local/mounted website directory, use instead:

```bash
snowcast deploy-ui --dist webui/dist --site-dir site-staging
```

`deploy-ui` copies the existing build locally and preserves model data, site
configuration and observations. It does not invoke npm and does not read the
site's SSH deployment settings.

Apache must serve byte-range GETs for COGs. Use revalidation/no-cache headers for
HTML, `site.json`, `observations.json`, `ski.geojson.gz` and each model `catalog.json`. Immutable
hashed UI assets, COGs and observation indexes/histories may use long cache times.
The [COG hosting checks](../webui/README.md#hosting-on-an-ordinary-disk) still apply.

Original TIFF/ASCII uploads use `snowcast archive PROJECT`, configured independently
of `site.deploy`. `publish` reads successful archive receipts and uploads only
per-project download indexes alongside the map/observation backend data. See the
[archive guide](../projects/ARCHIVING.md) for HPFX, local and S3-compatible storage.
If a UI build reports that it retained a stale download-index snapshot, preserve
a newer server copy with `--exclude=download-index.json` on the UI rsync command.

## Local-only preview

Use a separate site config, for example `sites/snowcast.local.json`, with the same
projects and `"staging": "../site-preview"`. This keeps the preview apart from your
normal staging directory. It can omit `deploy` or retain it: `--no-upload` never
contacts that destination.

With the observation cache populated and project output postprocessed:

```bash
snowcast site configure sites/snowcast.local.json
snowcast publish sites/snowcast.local.json --project western-cordillera --no-upload
snowcast publish sites/snowcast.local.json --project tvc --no-upload
npm --prefix webui ci
npm --prefix webui run build
snowcast deploy-ui --dist webui/dist --site-dir site-preview
webui/node_modules/.bin/vite preview --outDir site-preview --host 127.0.0.1 --port 8080
```

Open `http://127.0.0.1:8080/` on the machine running the server (or forward the port
with SSH for a remote machine). Vite preview serves the already-built site with
byte-range support for COGs; it does not rebuild or publish anything.
`--no-upload` requires the same observation cache as remote publishing. Dependency
installation, explicit `download-data` and npm's download-index refresh may still
use the network; `--no-upload` controls publication, not all preparation commands.

To upload after local testing, configure the normal remote site with `--upload`
and run its `publish` commands without `--no-upload`. Copying the UI alone does
not transfer the preview's model or observation data.

## What to rerun after a change

| Change | Required steps |
| --- | --- |
| New model output, unchanged configuration | `run` then `publish` for that project |
| Existing postprocessed output, publication retry | `publish` for that project |
| Add a project | Add it to the site config; configure locally/remotely; run/postprocess and publish the new project |
| Change site selection/order, project name or overview ranges | Reconfigure; republish affected project data as needed |
| Change staging, `deploy.host` or `deploy.directory`, including promotion from testing to production | Configure the selected site file with `--upload`; publish each selected project to the new destination and deploy the UI there |
| Change observation radius, metadata, enabled datasets or converter version | Reconfigure; publish each selected project that should contribute observations |
| Change the pinned observation release/source | Download with the updated registry; reconfigure; publish each contributing project |
| Missing/corrupt observation cache | `download-data` with the matching registry/cache; retry the affected publication |
| Change frontend code or dependencies | npm build and UI deployment; keep model/observation data intact |
| Upgrade from the old CanSWE ZIP | Complete all steps in [First setup or migration](#first-setup-or-migration), including publication of every project and UI deployment |

A new dataset that uses the existing station format needs a registry entry and a
runner adapter. A new observation renderer also requires a UI update/build.

## Where configuration and data live

| Location | Role | Written by |
| --- | --- | --- |
| `projects/PROJECT/snowcast.json` and referenced CHM settings | Authored model/run configuration | Operator |
| `sites/snowcast.json` | Production site selection, staging and deployment destination | Operator |
| `sites/snowcast-testing.json` | Testing site selection and separate staging/deployment destination | Operator |
| `snowcast_runner/observations.json` or a configured custom registry | Authored dataset acquisition, conversion and display settings | Operator/developer |
| `PROJECT/work/archive/` | Completed archive receipts used for project download links | `archive`; read by `publish` |
| `~/.cache/snowcast/data/` by default | Full verified observation source shared by projects | `download-data` |
| `PROJECT/work/` | Jobs, forcing snapshots, checkpoints and postprocessed products | Project commands |
| `STAGING/data/PROJECT/` → `WEBSITE/data/PROJECT/` | Model COGs and `catalog.json` | `publish` |
| `STAGING/observations/` → `WEBSITE/observations/` | Subset station histories and immutable indexes | `publish` |
| `STAGING/observations.json` → `WEBSITE/observations.json` | Generated public dataset registry, containing only prepared datasets | `site configure` / `publish` |
| `STAGING/site.json` → `WEBSITE/site.json` | Generated selected-project manifest and availability | `site configure` / `publish` |
| `webui/dist/` → website HTML and `assets/` | Compiled frontend | npm build, then UI deployment |

The authored and public observation files share a name but have different jobs.
**Edit the authored registry, never the generated website manifests.** Local cache
paths, source-acquisition settings and SSH credentials are not included in the
public observation registry. Only registry/code/test fixtures belong in Git;
full sources and generated observation assets remain outside version control.
The old checkout-level `runs/` directory is unused by the current project runner.

Each project retains ten recent daily SWE/SD dates plus older weekly snapshots
back to September 1 of the latest model date's hydrological year; temperature
retains ten daily dates. COG orphan cleanup defaults to **zero grace hours** in
both local staging and on the web host: after a successful catalogue switch,
unreferenced COGs are removed immediately. Current catalogue assets and active
upload pins remain protected. Pages using an older catalogue may need a refresh.
Daily original archives remain daily. Old immutable observation assets are retained
for open pages; there is currently no automatic observation garbage collection.

COG source hashes use TIFF bytes only, so GDAL sidecar rewrites do not generate
another copy of unchanged model output. When disk space is tight, see
[reclaiming space from superseded COGs](../webui/README.md#reclaiming-space-from-superseded-cogs)
for a remote dry-run and manual cleanup before the next publication if space is
tight. `--grace-hours 0` is now the default; no extra cron flag is needed.
Upgrading from sidecar-based hashes rebuilds available source dates once;
superseded migration copies are cleaned automatically after publication. New
assets still need space during upload before the catalogue can switch. This is a
runner update: no CHM rerun, UI build or UI deployment is required.

## Observation datasets

The installed [registry](../snowcast_runner/observations.json) defines dataset IDs,
labels, descriptions, enabled status, pinned URLs/releases/checksums, adapters,
renderers, variables/units, attribution and station-selection radius.
CanSWE is a pinned historical archive. **Real time** is an accumulating daily
telemetry cache, refreshed by `snowcast run`. Both are published by `publish`.

### Real-time snow stations

The default registry includes the Centre for Hydrology's public SWE/snow-depth
telemetry as `realtime`. The authored station list is
[`snowcast_runner/realtime_stations.json`](../snowcast_runner/realtime_stations.json).
There are 19 located stations:

| Station | SWE | Snow depth |
|---|---|---|
| Upper Clearing, Fisera Ridge, Powerline, Bonsai, Fortress Ridge South | Enabled | Enabled |
| Helen Creek, Bow Hut, Burstall Pass, Centennial Ridge, Vista View, Hay Meadow, Canadian Ridge, Canadian Ridge North, Fortress Ledge, Fortress Ridge | — | Enabled |
| Peyto Moraine, Wolf Creek Alpine, Wolf Creek Buckbrush, Wolf Creek Forest | — | Withheld: units unconfirmed |

Athabasca Moraine and Cougar Creek are excluded until station coordinates can be
verified. Glacier ice-station channels are separate locations and are not assigned
to the moraine stations. Fortress Ridge South SWE uses its `FRS360` K-instrument
feed; the provider currently hides that chart on its page. Enabled does not mean
currently reporting: missing and stale feeds remain clearly labelled.

Peyto and Wolf Creek label depth as centimetres, but their numerical values may
be metres. Their `unit_confirmed: false` entries prevent fetching/publishing
ambiguous measurements. Do not change this flag based on numerical magnitude
alone. After provider confirmation, set `unit` to the actual source unit and
`unit_confirmed` to `true`. If a confirmed unit differs from the chart label,
set `label_unit` to the literal chart unit (for example `unit: "m"`,
`label_unit: "cm"`). Update the explanatory station note too. Units or UTC offsets
changing unexpectedly cause a channel error rather than a silent conversion.

Daily operation needs no additional cron command:

```bash
snowcast run projects/western-cordillera &&
snowcast publish sites/snowcast.json --project western-cordillera

snowcast run projects/tvc &&
snowcast publish sites/snowcast.json --project tvc
```

`run` attempts one refresh per UTC day, including runs where the model is already
up to date or `--no-postprocess` is used. Concurrent projects sharing a cache wait
for its lock and reuse the refresh. Feed errors are reported but do not fail the
model. Successful variables advance independently; unavailable variables retain
their previous readings. A failed daily attempt is also cached to avoid repeatedly
hitting an unavailable provider. `snowcast download-data realtime` explicitly
retries immediately, even on the same day. **`publish` only reads the cache**;
it does not fetch telemetry or refresh CanSWE.

Chart labels and their fixed UTC offsets supply observation times; HTTP file
modification times are never used. Values become mm SWE and m snow depth. Each
variable keeps its latest **valid** reading per UTC day, including valid zeros.
SWE and depth can have different sample times. NaN/missing values do not replace
a valid reading. Negative provisional readings are retained and flagged, not
clamped. No interpolation, daily averaging or automatic sensor correction occurs.
The current UTC day can be partial; the next refresh can complete it from the
provider's rolling window. The source normally exposes about seven days, so the
cache must be retained to build a longer history. A prolonged outage may leave
permanent gaps. A corrupt cache is saved as `daily-corrupt-<time>.json` before
rebuilding the available window; that cannot recover lost older observations.
`source.retention_days` defaults to 730; it limits the accumulated
daily cache, not the provider's available history.

All configured real-time stations are published, even outside the model domains.
An index carries the actual observation dates, last refresh, channel errors and
source links. Empty stations remain listed without invented zero values. Live
series have no historical climatology. Publication selects the newest complete
snapshot when projects publish at different times; an older upload cannot roll
back a newer snapshot. Measurement times are included in observation CSV exports.

In **Map layers → Observations**, choose **Real time** and enable its stations.
Choose a station to compare its daily measurements with SnowCast where model
coverage exists. In a **CanSWE** station panel, enable **Show real-time
observations**, then select a nearby station. Choices have readings for the current
variable and lie within the dataset's `selection.nearby_km` (100 km by default).
The chart adds the live station's latest available snow season to both seasonal
context and dated-observation views. It does not merge station identities or
change the CanSWE location used for model sampling. Distance, station name, actual
UTC timestamps and readings older than 48 hours are shown. As with CanSWE,
different snow seasons share a month/day axis; only the observation table's
same-date matches compare the same calendar day.

To enable this on an existing deployment, update the runner and UI, then:

```bash
python -m pip install -e .
snowcast download-data realtime
snowcast site configure sites/snowcast.json --upload
snowcast publish sites/snowcast.json --project western-cordillera
snowcast publish sites/snowcast.json --project tvc
npm --prefix webui ci
npm --prefix webui run build
```

Then [upload the UI build](#build-and-deploy-the-ui). Subsequent daily updates need
only `run` and `publish`. If using a custom observation registry, add the new
`realtime` entry from the installed registry before configuring. A registry with
only CanSWE will continue to publish only CanSWE.

### Cache and custom registry

Cache precedence is `--cache` for `download-data` / `observations.cache` for a site or project,
then `SNOWCAST_DATA_CACHE`, then `$XDG_CACHE_HOME/snowcast/data`, falling back to
`~/.cache/snowcast/data`. A site's cache setting does not automatically apply to
the standalone download command: use matching options or the shared environment
variable. Releases and checksums have separate cache locations.
For real-time data, a site's settings do not automatically apply to `run` either.
Set `SNOWCAST_DATA_CACHE` in the cron environment, or set matching
`observations.cache` in **both project manifests and the site config**. For a custom
registry, set `observations.registry` in both as well. Paths are relative to their
own config files. `"observations": false` in a project disables automatic refresh;
the same setting in a site disables publication of observations. A custom real-time
`source.stations` path is relative to its registry; `"builtin"` uses the packaged
station list. Copy the station list before making operator-owned edits.

To use operator-owned settings, copy the registry to `sites/observations.json`
and add this field to your site config:

```json
{
  "observations": {
    "registry": "./observations.json",
    "cache": "/shared/snowcast-data"
  }
}
```

The snippet shows fields to merge into the full site config. Populate that cache:

```bash
snowcast download-data canswe --registry sites/observations.json --cache /shared/snowcast-data
```

On a machine without Internet access, import an existing pinned NetCDF using
`--source /path/to/CanSWE-CanEEN_1928-2025_v8.nc` with the same options. Downloads
are streamed, checksum-verified and installed atomically. Interrupted or invalid
transfers cannot replace a valid source. Routine publication never changes the
pinned release or downloads a missing source implicitly.

### Subsetting and publication

CanSWE publication selects stations using the selected project's **published WGS84
catalogue bounds**, plus the configured nearby radius (CanSWE defaults to 100 km).
This is geographic bounding-rectangle selection, not exact mesh-mask clipping.
Stations outside every loaded model domain show **observations only**.

CanSWE conversion is reused while the source release, converter version, project bounds,
metadata and selection settings are unchanged; daily model timestamps do not
trigger regeneration. Each project has its own contribution. The website merges
and deduplicates contributions under a lock, excluding removed projects/datasets.
A domain with no stations is a valid empty contribution. Only prepared datasets
appear in the generated public registry; configured-but-unpublished projects do
not prevent other projects from publishing.

Histories are uploaded and verified before immutable indexes are written. The
public registry switches last. The UI reads that registry at runtime, then fetches
the selected dataset's station index and clicked histories. No observation ZIP,
npm rebuild or Git commit is involved in routine data updates.

Missing/corrupt sources and conversion failures can leave the model publication
complete but observations incomplete. The command reports the failure, gives the
matching download command for a cache problem, and exits nonzero. With unchanged
configuration, the previous valid observation contribution remains available;
other successfully prepared datasets can still publish. Retry after repairing the
problem. An interrupted upload leaves the last public observation manifest intact.

Adapters for additional snow-station datasets must emit `snow-stations-v1`:
source metadata, station locations with immutable history URLs, dated tuples
`[date, swe_mm, depth_m, agency_swe, agency_depth, qc_swe, qc_depth]`, and 24
half-month seasonal bins. Normalize units, missing values and flags to this common
contract. See [CanSWE processing](../webui/data/README.md) for its scientific rules.
Real-time datasets use `kind: "realtime"`, a public `source_url`, empty seasonal
bins, nullable first/last dates for stations without readings, and an optional
`observed_at` mapping from UTC date to per-variable ISO UTC timestamps.

## Troubleshooting

| Symptom | Check and remedy |
| --- | --- |
| `Site is not configured` after running configure | Check whether only local staging was configured or the destination changed. Use the [exact recovery commands below](#publication-says-site-is-not-configured). |
| `Site configuration changed` | Reconfigure with the same site file used by publication; include `--upload` for remote publication. Publishing does not configure automatically. |
| `no valid cached source` | Run the exact `download-data` command in the error. Check that download and publication use the same registry, cache path and OS user. |
| Model dates update but CanSWE still lacks TVC | Check the new observation index and deployed JavaScript as described below. Build and deploy the updated UI if it still requests the legacy index. |
| SWE adapts but snow depth still looks capped | Update the runner and republish each project; look for `Snow depth colour scale:`. Depth follows SWE's window/percentile in 0.5 m steps unless `display.snowdepth_scale` overrides them. Check the catalogue's `snowdepthavg.range` and any fixed `overview_ranges.snowdepthavg` in the site JSON. See [rolling snow scales](../projects/README.md#rolling-swe-and-snow-depth-colour-scales). No UI build is needed. |
| Stations from only one project appear | Publish each other project once. Configuration alone does not generate its observation contribution. |
| No observation dataset is listed | Inspect `observations.json` and publication errors. The dataset may be disabled, unprepared or missing its cached source. |
| Dataset is listed but no markers appear | Enable its station toggle in Map layers; check the selected dataset, search/filter and map extent. Nearby stations may lie outside the model footprint. |
| Local preview works but the remote site does not change | `--no-upload` writes only staging, and `deploy-ui` is local/mounted only. Use remote configuration/publication and the separate UI rsync. |
| `PROJECT is already running` | Wait for that project's active run/publish to finish, then retry. Different projects can proceed independently. |
| `Forcing index belongs to a different archive` during `run` | This concerns the meteorological forcing source, independently of website deployment and original-output archiving. Relocating the same data with an old-path symlink is supported by the updated runner; see [forcing configuration and relocation](../projects/README.md#forcing-and-simulation-period). For a genuine mismatch, compare the recorded/requested paths and use separate indexes for different archives. |
| CHM reaches a new date, but `completed` status and local TIFFs still show old dates | Compare the configured NetCDF with the checkpoint's `ugrid_outputs[].path`. A migrated checkpoint may still write to the legacy workflow. Follow [legacy-output recovery, including the checkpoint repair command](../projects/README.md#recovering-output-written-to-a-legacy-workspace). |
| `run` reports `up_to_date` but TIFFs need regeneration | That result skips postprocessing. Use `snowcast postprocess PROJECT`, check its recorded export dates, then publish. `recent_steps` selects existing NetCDF output timesteps. |
| Local TIFFs are current but the website or HPFX is old | Website COGs require `publish SITE_CONFIG --project ID`. HPFX originals require `archive PROJECT`; archive before publishing if the website's download listings also need updating. |
| Missing project path contains `work/chm/output/logs_.../projects/...` | Return to the repository root before using `projects/...`, or pass an absolute project path. The relative command has not reached the project. |

### Publication says site is not configured

For normal uploading publication, this traceback comes from the configuration
check executed on the webserver over SSH:

```text
File "<string>", line ...
ValueError: Site is not configured; run snowcast site configure first (with --upload for the host)
```

The configured remote directory has no `.site-config.json`. Running plain
`site configure` only prepared local staging. Another common cause is changing
the remote destination from `/var/www/html/v3-testing` to `/var/www/html/v3`
after configuration. Each destination needs its own configuration.

For production, run both commands using the same authored configuration:

```bash
snowcast site configure sites/snowcast.json --upload &&
snowcast publish sites/snowcast.json --project western-cordillera
```

The `&&` prevents publication if configuration fails. For testing, substitute
`sites/snowcast-testing.json` in both commands. If this still fails after a
successful `--upload`, compare the exact configuration file, `deploy.host` and
`deploy.directory` used by both commands, and inspect the configuration output
for SSH errors. Configuration at another host or directory does not satisfy
this check. Existing postprocessed model output can be republished directly.

### Trace missing TVC stations

1. Open the website's `observations.json`, for example
   <https://www.snowcast.ca/v3/observations.json>.
2. Find the CanSWE dataset and follow its `index` relative to the website root.
   The current format is `observations/canswe/index-<hash>.json`. Inspect its
   `domains`, `nearby_km` and station names. Do not use the old fixed `index.json`
   as evidence about the new publication.
3. With CanSWE v8, the TVC footprint used by this deployment and a 100 km radius,
   the nearby selection contains **Caribou Creek, Inuvik UA, Satah River and Sunny
   Lake**. They lie outside the model domain and have observations-only panels.
   A different domain or radius can change the selection.
4. In browser Developer Tools → Network, reload with caching disabled and enable
   the station layer. The updated UI requests `observations.json` followed by the
   versioned index. Requests only to `observations/canswe/index.json` identify the
   old UI. Rebuild and upload the complete `webui/dist/`, then reload.
5. If the versioned index has no TVC contribution, rerun TVC publication and read
   its exit status/output. If it contains only TVC, publish Western Cordillera too.

Old files may safely remain on the server for old pages. Deleting the legacy index
is not a migration step; the updated frontend must load the new manifest.

The viewer normally discovers models through `./site.json`. `?site=URL` selects
an alternate model manifest and `?catalog=URL` selects one catalogue explicitly;
the observation registry still comes from beside the deployed UI's `index.html`.
Only a missing default model `site.json` (HTTP 404) falls back to legacy
`data/catalog.json`. A malformed configured manifest reports an error.

## Ski runs and lifts

The **Ski runs & lifts** toggle in Map layers adds resort names, runs coloured by
regional difficulty and dashed purple lifts above model data, satellite imagery
and CaLDAS. It is off by default. Resort labels appear from about zoom 6; lines
from zoom 11 and trail names from zoom 14. Hover shows names and difficulty/lift
type; map clicks still sample SnowCast. Downhill, nordic and ski-touring trails,
snow parks and connections are included. This is geographic context, not live
trail/lift opening information. The UI retains the overlay through model dates
and Difference mode; share URLs preserve `ski=1` and `skiOpacity`.

Enable data publication in **sites/snowcast.json**, alongside `projects`,
`observations` and `deploy` (not inside a model project's JSON):

```json
"ski": {
  "refresh_days": 7,
  "buffer_km": 25
}
```

`"ski": true` uses these defaults. Omitted/false disables acquisition; after a
previously enabled site is published/synced with false, its public snapshot is
replaced with a disabled empty snapshot. `refresh_days` accepts 1–365 and
`buffer_km` accepts 0–200. An optional `cache` path is relative to the site JSON.
The default cache is `$SNOWCAST_DATA_CACHE/openskidata`, or
`~/.cache/snowcast/data/openskidata` (respecting `XDG_CACHE_HOME`). Production and
testing can share it; each site keeps its own clipping and public snapshot.

After pulling the feature branch, install the updated runner dependencies and
build/deploy the UI **once**, using the [UI deployment instructions](#build-and-deploy):

```bash
python -m pip install -e .
npm --prefix webui ci
npm --prefix webui run build
# Upload webui/dist/ with the protected rsync command above.

snowcast site sync-ski sites/snowcast.json
```

The site must already be configured and have at least one model catalogue in
local staging. If setting up a new site, run `site configure ... --upload` and
publish its model projects first. Changing only `ski` options does not require
another `site configure`. Use `--no-upload` for a local-only snapshot; upstream
ski data may still be downloaded when due, but no SSH/rsync runs.

If sync reports `Project  is not selected for this site` with a blank project
name, update the runner and retry `snowcast site sync-ski sites/snowcast.json`.
An earlier runner sent an empty project argument in the SSH site check. This is
a runner bug, not a missing project in your site JSON; the fix does not require
site reconfiguration or another UI build.

Your normal `snowcast publish` commands now check the enabled ski source after
successful model/observation publication. They download a new source at most once
per seven elapsed days by default. Thus existing daily cron publication supplies
the weekly refresh automatically; **the browser does not perform that refresh**.
To make ski updates independent of model runs, optionally add a weekly cron entry
with your usual Python/Spack environment activation:

```cron
# Example: Monday 04:30, after activating the environment used by snowcast.
30 4 * * 1 cd /path/to/SnowCast && snowcast site sync-ski sites/snowcast.json
```

`sync-ski` obeys the same freshness check; it does not force another download.
Refresh failures retain the last complete source and public overlay. Network
attempts are limited to once per 24 hours, including failures, to respect the
provider's download policy. A model publish reports an overlay failure as a
warning without invalidating the model output. An independent sync returns a
nonzero status if no usable source exists, conversion fails or upload fails.
SSH upload retries still happen with a fresh cache; they do not redownload data.

Only published, selected project bounding boxes plus the buffer participate.
Adding a project or changing bounds re-clips the cached source immediately, even
before the next weekly download. Source records are processed one at a time;
geometry is clipped to the union, reduced to two dimensions and rounded to six
decimal degrees. Non-operating features and non-ski trail uses are excluded.
A valid region with no features publishes an empty overlay with an explanatory
UI message. Unknown difficulty uses grey; Europe and Japan use their source
colour conventions. Runs may consist of multiple source segments.

The complete worldwide source exports remain compressed in the shared cache;
the December 2026 source used about **340 MB**. A refresh temporarily needs both
old and new source generations, then removes the old one. The public derivative
for Cordillera + TVC with a 25 km buffer was approximately **3.7 MB** compressed.
It is one atomically replaced `STAGING/ski.geojson.gz` file, with no growing weekly
archive. Keep `STAGING/.ski-build/` for reuse. Parallel publishers serialize the
site build/upload and shared source acquisition. The UI handles the gzip snapshot
with or without an Apache Content-Encoding rule; use revalidation cache headers.
The layer's **Reload ski overlay** button reloads this published file only.

Data comes from [OpenSkiData](https://www.openskidata.org/), the data behind
OpenSkiMap. We download its three GeoJSON exports; the browser never requests
OpenSkiMap vector tiles. Those hosted tiles are not permitted for direct reuse.
The map credits OpenSkiMap/OpenSkiData, OpenStreetMap contributors (ODbL),
Skimap.org, Who's On First and Mapterhorn. The clipped derivative is downloadable
from the layer controls under ODbL with its attribution and source IDs included.
