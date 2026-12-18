<script lang="ts">
  import { onMount, tick } from 'svelte';
  import { fromExtent } from 'ol/geom/Polygon';
  import Icon from '../components/Icon.svelte';
  import ThemeControl from '../components/ThemeControl.svelte';
  import logo from '../assets/snowcast-snowflake.png';
  import type { ProjectCatalogue } from '../lib/projects';
  import RegionMap from './RegionMap.svelte';
  import GeoPanel from './GeoPanel.svelte';
  import { geoDefaultRegion, geoDomain } from './geometDomain';
  import type { GeoProduct } from './geometFields';
  import { exportsEnabled } from './netcdf';
  import Script from './Script.svelte';
  import Sidebar from './Sidebar.svelte';
  import { hrdpsDates, hrdpsVariables } from './hrdps';
  import { buildRequest, dateKey, dayMs, defaultRegion, hrdpsDomain, period, readCatalogues, validRegion, type ScriptLanguage } from './selection';

  const demo = import.meta.env.DEV && new URLSearchParams(location.search).has('demo');
  const site = new URL(demo ? '/demo-site/site.json' : '/snowcast/site.json', location.href);
  const root = demo ? new URL('.', site).href : 'https://snowcast.ca/v3/';
  const products: Record<GeoProduct, { area: string; summary: string }> = {
    HRDPS: { area: 'Continental', summary: '2.5 km · Regional forecasts' },
    GDPS: { area: 'Global', summary: '15 km · Global forecasts' },
    HRDPA: { area: 'Continental', summary: '2.5 km · Precipitation analysis' },
    CAPS: { area: 'Arctic', summary: '3 km · Arctic forecasts · Experimental' },
  };
  type Source = 'snowcast' | 'archive' | GeoProduct;
  const forecast = hrdpsDates(new Date());
  const controller = new AbortController();
  let help: HTMLDialogElement;
  let regionMap: RegionMap;
  let loading = $state(true);
  let direct = $state(false);
  let warnings: string[] = $state([]);
  let projects = $state.raw<ProjectCatalogue[]>([]);
  let project = $state('');
  let source = $state<Source>('snowcast');
  let language = $state<ScriptLanguage>('Python');
  const geomet = $derived(source === 'snowcast' || source === 'archive' ? null : source);
  const archive = $derived(source === 'archive');
  let ids = $state<string[]>([]);
  let start = $state('');
  let end = $state('');
  let moved = $state(false);
  let bounds = $state(defaultRegion(hrdpsDomain.getExtent()));
  const catalogue = $derived(source !== 'snowcast' ? undefined : projects.find(p => p.id === project)?.catalogue);
  const domain = $derived(geomet ? geoDomain(geomet) : catalogue ? fromExtent(catalogue.bounds) : hrdpsDomain);
  const variables = $derived(catalogue?.variables ?? hrdpsVariables);
  const dates = $derived(catalogue ? period(catalogue) : forecast);
  const result = $derived(buildRequest({ ids, bounds, start, end }, dates, catalogue));

  function recent(days?: number) {
    end = dates.max;
    start = days ? dateKey(Math.max(Date.parse(dates.min), Date.parse(end) - (days - 1) * dayMs)) : dates.min;
  }

  function showDownloads() {
    const section = document.querySelector<HTMLElement>('aside .netcdf, aside .script');
    section?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: 'start' });
  }

  async function reset(repositioned = false) {
    moved = repositioned;
    bounds = geomet ? geoDefaultRegion(geomet) : defaultRegion(domain.getExtent());
    await tick();
    regionMap.fitSelection();
  }

  function chooseSource(value: Source, id = project) {
    const switchingProject = project && project !== id;
    source = value;
    project = id;
    if (!geomet) {
      ids = variables.slice(0, archive ? 1 : 2).map(v => v.id);
      recent(archive ? 1 : 7);
    }
    // Keep a partially overlapping box so users can adjust it themselves.
    moved = false;
    if (switchingProject || !validRegion(bounds) || !domain.intersectsExtent(bounds)) {
      void reset(!!geomet);
    }
  }

  async function load() {
    loading = true;
    warnings = [];
    try {
      const data = await readCatalogues(site, root, controller.signal);
      projects = data.projects;
      warnings = data.warnings;
      // A previously unavailable catalogue can change the order of the list.
      if (!projects.some(p => p.id === project)) {
        if (source !== 'snowcast') project = projects[0].id;
        else chooseSource('snowcast', projects[0].id);
      }
    } catch (error) {
      warnings = [error instanceof Error ? error.message : 'Catalogue unavailable'];
    } finally {
      loading = false;
    }
  }

  onMount(() => {
    void load();
    void exportsEnabled(controller.signal).then(enabled => direct = enabled);
    return () => controller.abort();
  });
</script>

<header>
  <a class="brand" href="https://snowcast.ca/v3/"><img class="brand-icon" src={logo} alt=""/>SnowCast</a>
  <h1>Data access</h1>
  <nav>
    <a href="https://snowcast.ca/v3/" target="_blank" rel="noreferrer">SnowCast map <Icon name="external" size={15}/></a>
    <button onclick={() => help.showModal()} aria-label="How to use"><Icon name="info" size={17}/><span>How to use</span></button>
    <ThemeControl/>
  </nav>
</header>

<main>
  <RegionMap bind:this={regionMap} {bounds} {domain} onchange={b => { bounds = b; moved = false; }} reset={() => reset()}>
    <div class="surface project">
      <Icon name="pin" size={18}/>
      {#if geomet}
        {products[geomet].area} {geomet}
      {:else if archive}
        Continental HRDPS
      {:else if projects.length}
        <select aria-label="SnowCast project" value={project} onchange={e => chooseSource('snowcast', e.currentTarget.value)}>
          {#each projects as p}<option value={p.id}>{p.name}</option>{/each}
        </select>
        <Icon name="chevron" size={16}/>
      {:else}
        {loading ? 'Loading projects…' : 'No projects'}
      {/if}
    </div>
  </RegionMap>

  <Sidebar>
    <section class="source">
      <div class="row">
        <h2>Data source</h2>
        {#if catalogue?.sample_data}<span class="warning">Synthetic data</span>{/if}
        {#if geomet || archive || catalogue}
          <button class="link" onclick={showDownloads}>
            Downloads <Icon name="chevron" size={14}/>
          </button>
        {/if}
      </div>
      <select aria-label="Data source" class="picker" value={source}
        onchange={e => chooseSource(e.currentTarget.value as Source)}>
        <option value="snowcast">SnowCast · Model outputs</option>
        <optgroup label="ECCC GeoMet · Regional subsets">
          <option value="HRDPS">HRDPS · Continental forecast</option>
          <option value="GDPS">GDPS · Global forecast</option>
          <option value="HRDPA">HRDPA · Precipitation analysis</option>
          <option value="CAPS">CAPS · Arctic forecast</option>
        </optgroup>
        <optgroup label="ECCC Datamart · Full GRIB2 files">
          <option value="archive">HRDPS · Recent archive</option>
        </optgroup>
      </select>
      {#if geomet}
        <p><a href="https://eccc-msc.github.io/open-data/msc-geomet/wcs_en/" target="_blank" rel="noreferrer">MSC GeoMet <Icon name="external" size={12}/></a> · {products[geomet].summary}</p>
        {#if moved}<p class="warning" role="status">Previous box outside this grid. The map now shows the default region.</p>{/if}
      {:else if archive}
        <p><a href="https://eccc-msc.github.io/open-data/msc-data/nwp_hrdps/readme_hrdps-datamart_en/" target="_blank" rel="noreferrer">ECCC Datamart <Icon name="external" size={12}/></a> · 2.5 km · Hourly forecasts</p>
      {:else if loading}
        <p role="status">Reading SnowCast catalogues…</p>
      {:else}
        {#if catalogue}<p>CHM · Daily and weekly snapshots · Cloud Optimized GeoTIFF</p>{/if}
        {#if warnings.length}
          <p class="warning" role="alert">{warnings.join(' · ')} <button class="link" onclick={load}>Retry</button></p>
        {/if}
      {/if}
    </section>

    {#if geomet}
      {#key geomet}
        <GeoPanel product={geomet} {bounds} {direct} bind:language/>
      {/key}
    {:else if archive || catalogue}
      <section>
        <div class="row">
          <h2><Icon name="layers" size={18}/>Variables</h2>
          {#if archive}<span>{ids.length} of {variables.length} selected</span>{/if}
          <button class="link" onclick={() => ids = ids.length === variables.length ? [] : variables.map(v => v.id)}>
            {ids.length === variables.length ? 'Clear all' : 'Select all'}
          </button>
        </div>
        <div class="variables" class:hourly={archive}>
          {#each variables as variable (variable.id)}
            <label>
              <input type="checkbox" value={variable.id} bind:group={ids}/>
              {variable.title}<span>{variable.unit}</span>
            </label>
          {/each}
        </div>
      </section>

      <section class="dates">
        <div class="row">
          <h2>
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-width="1.8" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/></svg>
            Date range
          </h2>
          <span>UTC · Inclusive</span>
        </div>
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
          <p>Forecast hours 1–6 from each run. Both scripts download full GRIB2 files before clipping to your region.
            {#if direct}For a direct download, choose the HRDPS continental forecast.{/if}</p>
        {/if}
      </section>

      <Script {result} {direct} bind:language source={archive ? 'HRDPS' : 'SnowCast'} format={archive ? 'GRIB2' : 'COG'}/>
    {/if}
  </Sidebar>
</main>

<dialog bind:this={help} aria-label="How to use">
  <div class="row"><h2>How to use</h2><button aria-label="Close help" onclick={() => help.close()}><Icon name="close"/></button></div>
  <ol>
    <li>Choose a source and, for SnowCast, a project on the map. The dashed outline marks the approximate grid. For GeoMet, keep the whole box inside it. Some cells inside may have no data.</li>
    <li>Drag the box or resize it by an edge or corner. Use <b>Draw region</b> for a new box, or enter WGS84 coordinates in decimal degrees. Use negative longitudes west of Greenwich.</li>
    <li>Select variables and inclusive UTC dates. Older SnowCast snow snapshots can be weekly. Temperature covers recent days only.</li>
    <li>For GeoMet, choose individual fields or a preset. LSM selects seven forcing variables. CHM adds wind direction. Both keep temperature and humidity at 2 m. Set your model’s wind height to match the preset.</li>
    <li>Pick a forecast run and valid times in UTC. HRDPA has analysis times only. Refresh times if the run has expired.</li>
    <li>On desktop, drag the sidebar edge to resize it. Double-click to restore the default width.</li>
    {#if direct}
      <li>Use <b>Download NetCDF</b> for up to 25 MiB of uncompressed data and 60 GeoMet requests. Keep your selection open until the download starts.</li>
    {/if}
    <li>For any size, choose <b>Python</b> or <b>R</b> under <b>Download data with a script</b>. Copy or save the script, install the packages listed at the top, then run it on your computer. It downloads your selection and writes a NetCDF file in your working directory. An existing file of that name may be overwritten.</li>
  </ol>
  <p>SnowCast reads only overlapping raster tiles. GeoMet downloads geographic NetCDF subsets. The HRDPS archive downloads full GRIB2 files and clips on the native grid. Run your script promptly as data expire. <a href="https://eccc-msc.github.io/open-data/licence/readme_en/" target="_blank" rel="noreferrer">ECCC data licence</a></p>
</dialog>
