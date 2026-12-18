<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { fromExtent } from 'ol/geom/Polygon';
  import ThemeControl from '../components/ThemeControl.svelte';
  import logo from '../assets/snowcast-snowflake.png';
  import type { ProjectCatalogue } from '../lib/projects';
  import RegionMap from './RegionMap.svelte';
  import GeoPanel from './GeoPanel.svelte';
  import WcsPanel from './WcsPanel.svelte';
  import ApiPanel from './ApiPanel.svelte';
  import HpfxPanel from './HpfxPanel.svelte';
  import DatasetPicker from './DatasetPicker.svelte';
  import QgisLinks from './QgisLinks.svelte';
  import { qgisSource, type SourcePanel } from './qgis';
  import Variables from './Variables.svelte';
  import { externalDatasets, landProduct, sections, snowcastDataset, type Dataset, type CoverageIndex } from './catalogue';
  import { matchesField, tokenize } from './picker';
  import { hpfxSubset } from './hpfx';
  import { geoDefaultRegion, geoDomain } from './geometDomain';
  import { geoFields, geoPresets } from './geometFields';
  import { exportsEnabled } from './netcdf';
  import Script from './Script.svelte';
  import Sidebar from './Sidebar.svelte';
  import { hrdpsDates } from './hrdps';
  import { buildRequest, dateKey, dayMs, defaultRegion, hrdpsDomain, period, readCatalogues, validRegion, type ScriptLanguage } from './selection';

  const demo = import.meta.env.DEV && new URLSearchParams(location.search).has('demo');
  const site = new URL(demo ? '/demo-site/site.json' : '/snowcast/site.json', location.href);
  const root = demo ? new URL('.', site).href : 'https://snowcast.ca/v3/';
  const world = fromExtent([-180, -85, 180, 85]);
  const controller = new AbortController();
  const forecast = hrdpsDates(new Date());
  let help: HTMLDialogElement;
  let about: HTMLDialogElement;
  let regionMap = $state<RegionMap>();
  let loading = $state(true);
  let direct = $state(false);
  let warnings = $state<string[]>([]);
  let projects = $state.raw<ProjectCatalogue[]>([]);
  let index = $state.raw<CoverageIndex>();
  let choice = $state('');
  let filter = $state('');
  let language = $state<ScriptLanguage>('Python');
  let ids = $state<string[]>([]);
  let convert = $state(true);
  let start = $state('');
  let end = $state('');
  let moved = $state(false);
  let bounds = $state(defaultRegion(hrdpsDomain.getExtent()));

  const external = $derived(externalDatasets(index));
  const datasets = $derived([...external, ...projects.map(snowcastDataset)]);
  const dataset = $derived(datasets.find(d => d.id === choice));
  let sourcePanel = $state<SourcePanel>();
  const qgis = $derived(dataset && qgisSource(dataset, datasets, ids));
  const alternate = $derived(datasets.find(d => d.row === dataset?.row && d.id !== choice));
  const catalogue = $derived(projects.find(p => 'snowcast:' + p.id === choice)?.catalogue);
  const archive = $derived(choice === 'archive');
  const product = $derived(landProduct(dataset));
  const presets = $derived(product ? geoPresets(product) : []);
  const supported = $derived(new Set(product ? geoFields(product).map(f => f.id) : []));
  const curated = $derived(product && ids.every(id => supported.has(id)));
  const region = $derived(dataset && (dataset.provider !== 'HPFX' || hpfxSubset(dataset, ids)));
  const domain = $derived(product ? geoDomain(product) : catalogue ? fromExtent(catalogue.bounds)
    : archive || dataset?.key === 'HRDPS' ? hrdpsDomain
    : dataset?.key.startsWith('CAPS') ? geoDomain('CAPS')
    : dataset?.bounds ? fromExtent(dataset.bounds) : world);
  const dates = $derived(catalogue ? period(catalogue) : forecast);

  function recent(days?: number) {
    end = dates.max;
    start = days ? dateKey(Math.max(Date.parse(dates.min), Date.parse(end) - (days - 1) * dayMs)) : dates.min;
  }

  function showDownloads() {
    const section = document.querySelector<HTMLElement>('aside .netcdf, aside .script') ?? document.querySelector('aside');
    section?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: 'start' });
  }

  async function reset(repositioned = false) {
    moved = repositioned;
    // Centre the river grid on cells in the St. Lawrence, not the full
    // rectangular envelope that also contains land.
    bounds = dataset?.key === 'OHPS' ? [-73.55, 45.5, -73.51, 45.53]
      : domain === geoDomain('CAPS') ? geoDefaultRegion('CAPS') : defaultRegion(domain.getExtent());
    await tick();
    regionMap?.fitSelection();
  }

  function choose(next: Dataset, query = '') {
    filter = query;
    if (choice === next.id) return;
    choice = next.id;
    convert = true;
    const terms = tokenize(filter);
    const match = filter && next.vars.find(v => matchesField(v, terms));
    ids = match ? [match.id] : next.vars.slice(0, catalogue ? 2 : 1).map(v => v.id);
    if (catalogue || archive) recent(archive ? 1 : 7);
    moved = false;
    if (region && (catalogue || !validRegion(bounds) || !domain.intersectsExtent(bounds))) {
      void reset(!catalogue && domain !== world);
    }
  }

  async function load() {
    loading = true;
    warnings = [];
    try {
      const data = await readCatalogues(site, root, controller.signal);
      projects = data.projects;
      warnings = data.warnings;
      if (!dataset) choose(snowcastDataset(projects[0]));
    } catch (error) {
      warnings = [error instanceof Error ? error.message : 'Catalogue unavailable'];
      if (!dataset) choose(external[0]);
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
    void exportsEnabled(controller.signal).then(enabled => direct = enabled);
    const file = import.meta.env.DEV ? './public/coverage.json' : './coverage.json';
    void fetch(new URL(file, location.href), { cache: 'no-cache', signal: controller.signal })
      .then(r => r.ok ? r.json() : undefined)
      .then(value => { if (typeof value?.checked === 'string' && value.weather && Array.isArray(value.archive)) index = value; })
      .catch(() => { /* The picker also works without a current date index. */ });
    return () => controller.abort();
  });
</script>

<header>
  <a class="brand" href="https://snowcast.ca/v3/"><img class="brand-icon" src={logo} alt=""/>SnowCast</a>
  <h1>Data access</h1>
  <nav>
    <a href="https://snowcast.ca/v3/" target="_blank" rel="noreferrer">Explore SnowCast map</a>
    <button onclick={() => help.showModal()}>How to use</button>
    <ThemeControl/>
  </nav>
</header>

<main>
  <article>
    <section class="source">
      <DatasetPicker {datasets} {dataset} {sections} onchoose={choose} onabout={() => about.showModal()}/>
      {#if dataset}
        {@const timing = dataset.coverage}
        <p class="dataset-description">
          {dataset.description}
          <a href={dataset.documentation} target="_blank" rel="noreferrer">Documentation</a>
        </p>
        <div class="source-details">
          {#key choice}
            <details>
              <summary>{timing.lead ? 'Forecast runs' : 'Temporal coverage'} · {timing.short}{timing.lead ? ' · Up to ' + timing.lead + ' ahead' : ''}</summary>
              <p>{timing.detail}</p>
            </details>
          {/key}
          {#if alternate}
            {@const other = alternate}
            <button class="link" onclick={() => choose(other)}>Switch to {other.source}</button>
          {/if}
          <button class="link" onclick={showDownloads}>Downloads</button>
        </div>
      {/if}
      {#if loading}<p role="status">Reading SnowCast catalogues…</p>{/if}
      {#if warnings.length}
        <p class="warning" role="alert">SnowCast · {warnings.join(' · ')} <button class="link" onclick={load}>Retry</button></p>
      {/if}
      {#if catalogue?.sample_data}<p class="warning">Synthetic data</p>{/if}
      {#if moved}<p class="warning" role="status">Previous box outside this grid. The map now shows the default region.</p>{/if}
    </section>
    {#if dataset}
      {#key choice + '/' + filter}
        <Variables {dataset} {presets} {filter} bind:ids bind:convert canConvert={!!curated}/>
      {/key}
    {/if}
  </article>

  <Sidebar>
    {#if dataset && qgis}
      {#key choice}
        <QgisLinks {dataset} source={qgis} {catalogue} {ids} {start} {end} {sourcePanel}/>
      {/key}
    {/if}
    {#if region}
      <RegionMap bind:this={regionMap} {bounds} {domain} onchange={b => { bounds = b; moved = false; }} reset={() => reset()}/>
    {/if}
    {#if dataset}
      {#key choice}
        {#if catalogue || archive}
          <section class="dates">
            <div class="row"><h2>Date range</h2><span>UTC · Inclusive</span></div>
            <div class="date-inputs">
              <label>Start date<input type="date" bind:value={start} min={dates.min} max={dates.max}/></label>
              <label>End date<input type="date" bind:value={end} min={dates.min} max={dates.max}/></label>
            </div>
            <div class="shortcuts">
              <button class="link" onclick={() => recent(1)}>Latest day</button>
              <button class="link" onclick={() => recent(7)}>Last 7 days</button>
              <button class="link" onclick={() => recent()}>All dates</button>
            </div>
            {#if archive}
              <p>Hours 1–6 from each run. Both scripts download full GRIB2 files before clipping to your region.</p>
            {/if}
          </section>
          <Script result={buildRequest({ ids, bounds, start, end }, dates, catalogue)}
            {direct} bind:language source={archive ? 'HRDPS' : 'SnowCast'} format={archive ? 'GRIB2' : 'COG'}/>
        {:else if product && curated}
          <GeoPanel {product} {bounds} {ids} {convert} {direct} bind:language bind:this={sourcePanel}/>
        {:else if dataset.provider === 'HPFX'}
          <HpfxPanel {dataset} {ids} {bounds} bind:language bind:this={sourcePanel}/>
        {:else if dataset.api}
          <ApiPanel {dataset} {ids} {bounds} bind:language bind:this={sourcePanel}/>
        {:else}
          <WcsPanel {dataset} {ids} {bounds} bind:language bind:this={sourcePanel}/>
        {/if}
      {/key}
    {/if}
  </Sidebar>
</main>

<dialog bind:this={about} aria-label="About the sources">
  <div class="row"><h2>About the sources</h2><button class="link" onclick={() => about.close()}>Close</button></div>
  <p>Some datasets are available from several sources. Each source has its own date range and download options.</p>
  <dl class="source-guide">
    <dt><a href="https://snowcast.ca/v3/about.html" target="_blank" rel="noreferrer">SnowCast</a></dt>
    <dd>Explore experimental snow simulations from the Canadian Hydrological Model. The scripts read your region directly from Cloud Optimized GeoTIFFs.</dd>
    <dt><a href="https://eccc-msc.github.io/open-data/msc-geomet/readme_en/" target="_blank" rel="noreferrer">GeoMet Weather and Climate</a></dt>
    <dd>Environment and Climate Change Canada (ECCC) serves weather and climate grids through its Web Coverage Service (WCS). Request just the part of a grid that covers your region.</dd>
    <dt><a href="https://api.weather.gc.ca/collections" target="_blank" rel="noreferrer">GeoMet API</a></dt>
    <dd>Query individual ECCC collections. These include station observations, geographic features such as forecast zones, and gridded climate data.</dd>
    <dt><a href="https://hpfx.collab.science.gc.ca/" target="_blank" rel="noreferrer">HPFX archive</a></dt>
    <dd>Browse archived ECCC files, including station reports and model fields from the surface through 40 m. Scripts download whole files and clip supported grids locally.</dd>
    <dt><a href="https://eccc-msc.github.io/open-data/msc-data/nwp_hrdps/readme_hrdps-datamart_en/" target="_blank" rel="noreferrer">MSC Datamart</a></dt>
    <dd>Build an hourly series from recent HRDPS forecasts. The scripts download native GRIB2 files for the first six forecast hours of each run.</dd>
  </dl>
  <p>Forecast dates refer to run times in UTC. The plus sign gives the maximum lead. Dates span all fields in a group and may include gaps. HPFX folder dates do not guarantee that every model, variable or cycle exists.</p>
  {#if index?.checked}<p>Coverage index checked {index.checked.slice(0, 10)} UTC. Older indexes use general availability labels.</p>{/if}
  <p><a href="https://eccc-msc.github.io/open-data/licence/readme_en/">ECCC data licence</a></p>
</dialog>

<dialog bind:this={help} aria-label="How to use">
  <div class="row"><h2>How to use</h2><button class="link" aria-label="Close help" onclick={() => help.close()}>Close</button></div>
  <ol>
    <li>Filter by source, category, data type or spatial resolution. Search by model, variable, height or ID. Choose a source beside its coverage dates. The list stays open above the variables.</li>
    <li>Use Info beside a variable to check its meaning, units and source identifier. Select variables or a land modelling preset. CHM adds wind direction to the seven LSM forcing fields. Set your model’s wind height to match.</li>
    <li>Where regional selection is available, expand the map, drag the box or draw a new one. You can enter WGS84 coordinates below the map. Use negative longitudes west of Greenwich. The map sets download bounds only.</li>
    <li>Choose the inclusive UTC dates or forecast run and times. Some products have different dates by field or station. On desktop, drag the divider to resize the sidebar. Double-click to reset.</li>
    <li>For climate projections, check the experiments you need. HPFX shows the selected fields for each experiment and skips unavailable combinations.</li>
    <li>Choose View in QGIS at the top of the download sidebar to copy a connection link. Regional GeoMet links use the map box. SnowCast, HPFX and Datamart links open original files. View GeoMet in QGIS identifies a related service with its own dates and fields.</li>
    <li>Download NetCDF supports small SnowCast and selected GeoMet requests up to 25 MiB of uncompressed data and 60 GeoMet requests. When the button is disabled, the message below explains why.</li>
    <li>Switch between Python and R to preview, copy or save the code. Install the packages listed at the top and run it locally. Other products offer links to the provider's files. Check output paths before running a script, as existing files may be overwritten.</li>
  </ol>
</dialog>
