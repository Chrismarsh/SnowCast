<script lang="ts">
  import type { Catalogue } from '../lib/types';
  import Icon from '../components/Icon.svelte';
  import type { Dataset } from './catalogue';
  import { geotiff, mapUrl, snapshots, snowcastStac, type Connection, type SourcePanel } from './qgis';
  import QgisArchive from './QgisArchive.svelte';
  import type { Download } from './ogc';
  import { onDestroy } from 'svelte';

  let { dataset, source, catalogue, ids, start, end, sourcePanel }: {
    dataset: Dataset; source: Connection; sourcePanel?: SourcePanel; catalogue?: Catalogue; ids: string[]; start: string; end: string;
  } = $props();
  let dialog: HTMLDialogElement;
  let controller: AbortController | undefined;
  let open = $state(false);
  let stac = $state<string>();
  let checking = $state(false);
  let copied = $state('');
  let failed = $state('');
  let timer: ReturnType<typeof setTimeout>;
  const archive = $derived(source.archive || dataset.provider === 'Datamart');
  const related = $derived(dataset.provider === 'HPFX' || dataset.provider === 'Datamart' || dataset.kind === 'OGC Coverages');
  const options = $derived(open ? sourcePanel?.qgis() : undefined);
  const grid = $derived(options?.grid);
  const layers = $derived(source.map?.layers ?? []);
  const features = $derived(source.features ?? []);
  let feature = $derived(features[0]?.id ?? '');
  const downloads = $derived(options?.downloads ?? []);
  let selected = $derived(downloads[0]?.url ?? '');
  const regionalFile = $derived(downloads.find(f => f.url === selected));
  const preview = $derived(downloads.find(f => f.name === feature));
  const series = $derived(open && catalogue ? snapshots(catalogue, ids, start, end) : []);
  let raster = $derived(series[0]?.times[0].href ?? '');
  let layer = $derived(layers[0]?.id ?? '');

  const sample = $derived(grid?.series.find(s => s.field.id === layer));
  const times = $derived(sample?.times ?? []);
  let time = $derived(times.at(-1) ?? '');
  const tile = $derived(grid && geotiff(grid, layer, time));

  async function show() {
    open = true;
    copied = failed = '';
    dialog.showModal();
    if (!catalogue) return;
    const request = controller = new AbortController();
    checking = true;
    const url = await snowcastStac(catalogue, request.signal);
    if (!request.signal.aborted) {
      stac = url;
      checking = false;
    }
  }

  function close() {
    controller?.abort();
    clearTimeout(timer);
    open = false;
  }
  onDestroy(close);

  async function copy(value: string, selector: HTMLInputElement) {
    copied = failed = '';
    clearTimeout(timer);
    try {
      await navigator.clipboard.writeText(value);
      copied = value;
      timer = setTimeout(() => copied = '', 2000);
    } catch {
      failed = value;
      selector.focus();
      selector.select();
    }
  }
</script>

{#snippet link(label: string, value: string, noun = 'URL')}
  <div class="address">
    <input type="text" aria-label={label} readonly {value} onfocus={e => e.currentTarget.select()}/>
    <button class="primary" aria-label={'Copy ' + label} onclick={e => copy(value, e.currentTarget.previousElementSibling as HTMLInputElement)}>
      {copied === value ? 'Copied' : 'Copy ' + noun}
    </button>
  </div>
  {#if failed === value}<p role="status">Select and copy the {noun} manually.</p>{/if}
{/snippet}

{#snippet renderFile(file: Download)}
  {@const vector = file.format === 'GeoJSON' || file.format === 'Shapefile'}
  {#if file.format === 'GML'}
    <p>Paste this path into <strong>Vector → File</strong>. It swaps the latitude and longitude to place the stations correctly. Assign <strong>EPSG:4326</strong> to the layer.</p>
    {@render link('summary vector path', '/vsicurl/' + file.url + '|option:SWAP_COORDINATES=YES', 'path')}
  {:else if file.format === 'NetCDF'}
    <p>Paste this URI into <strong>Raster → File</strong>. Select a variable or band if prompted. This requires a NetCDF build with HTTP byte-range support.</p>
    {@render link('NetCDF URI', 'NETCDF:' + file.url + '#mode=bytes', 'URI')}
    {#if dataset.key === 'CanDCS-U6'}<p>If QGIS asks for the CRS, choose EPSG:4326.</p>{/if}
    <p>If access is slow or fails, <a href={file.url} rel="noreferrer" target="_blank">download the NetCDF file</a> and open it locally. Some files are several GB.</p>
  {:else}
    <p>In <strong>Data Source Manager → {vector ? 'Vector' : 'Raster'} → Protocol</strong>, choose <strong>HTTP/HTTPS/FTP</strong> and paste the URL into URI.</p>
    <p>This opens the original {file.format} file. It may transfer in full. Use the scripts to clip to the map box.</p>
    {@render link('archive file URL', file.url)}
  {/if}
{/snippet}

{#snippet regional(url: string, format: string)}
  <p>In <strong>Raster → File</strong>, paste the URL into the dataset field. Click <strong>Add</strong> and choose <strong>No</strong> if QGIS offers streaming.</p>
  {@render link('regional raster URL', url)}
  <p>QGIS may fetch this subset more than once. If it times out, <a href={url} target="_blank" rel="noreferrer">save the {format} locally</a>.</p>
  {#if dataset.source === 'GeoMet Climate' || (dataset.api && format === 'NetCDF')}
    <p>For longitude/latitude grids without a CRS, choose <strong>EPSG:4326</strong>.</p>
  {/if}
{/snippet}

<div class="qgis-action">
  <button aria-haspopup="dialog" onclick={show}>
    <Icon name="layers" size={18}/>
    {related && !archive && !dataset.api ? 'View GeoMet in QGIS' : 'View in QGIS'}
  </button>
</div>
<dialog bind:this={dialog} aria-label="QGIS connections" onclose={close}>
  <div class="row">
    <h2>Connect to QGIS</h2>
    <button class="link" onclick={() => dialog.close()}>Close</button>
  </div>
  {#if open}
    <p class="product">{dataset.key} · {dataset.name}</p>
    {#if catalogue}
      {#if checking}
        <p role="status">Checking the SnowCast STAC catalogue…</p>
      {:else if stac}
        <section>
          <h3>STAC · Browse all SnowCast layers</h3>
          <p>In the QGIS Browser, right-click <strong>STAC</strong> and choose <strong>New STAC Connection</strong>. Paste this URL, then expand a project’s variable to choose a date.</p>
          {@render link('STAC URL', stac)}
        </section>
      {/if}
      <section>
        <h3>Raster · One snapshot</h3>
        {#if series.length}
          <label>Selected variable and time (UTC)
            <select class="picker" bind:value={raster}>
              {#each series as group}
                <optgroup label={group.title + ' (' + group.unit + ')'}>
                  {#each group.times as asset}
                    <option value={asset.href}>{group.title} · {asset.datetime.slice(0, 16).replace('T', ' ')}</option>
                  {/each}
                </optgroup>
              {/each}
            </select>
          </label>
          <p>Open <strong>Data Source Manager → Raster → Protocol</strong>. Choose <strong>HTTP/HTTPS/FTP</strong> and paste the URL into URI.</p>
          {@render link('raster URL', raster)}
          <p>QGIS reads tiles on demand across the full grid. The map box applies to downloads only. This URL expires when the snapshot leaves the archive.</p>
        {:else}
          <p>Select a variable and a date range with published snapshots for a raster URL.</p>
        {/if}
      </section>
    {:else if archive}
      <section>
        <QgisArchive {dataset} {ids} {start} {end} listing={options?.listing} message={options?.message} {renderFile}/>
      </section>
    {:else if dataset.kind === 'OGC Coverages'}
      <section>
        <h3>Raster · GeoMet API subset</h3>
        {#if downloads.length}
          <label>Selected file
            <select class="picker" bind:value={selected}>
              {#each downloads as file}<option value={file.url}>{file.name}</option>{/each}
            </select>
          </label>
          {#if regionalFile?.format === 'CoverageJSON'}
            <p>This hindcast uses CoverageJSON. Use a download script for this selection.</p>
          {:else if regionalFile}
            {@render regional(regionalFile.url, regionalFile.format === 'GTiff' ? 'GeoTIFF' : regionalFile.format)}
          {/if}
        {:else}
          <p role="status">{options?.message ?? 'Reading fields and dates…'}</p>
        {/if}
      </section>
    {/if}
    {#if source.features}
      <section>
        <h3>WFS / OGC API – Features</h3>
        {#if related}
          <p>This related GeoMet service has its own coverage dates and fields.{dataset.key === 'SWOB partners' ? ' It supplies station locations only.' : ''}</p>
        {/if}
        <p>Create a connection in the QGIS Browser. Set Version to <strong>OGC API – Features</strong>, then search for your collection.</p>
        {@render link('OGC API URL', 'https://api.weather.gc.ca/')}
        {#if features.length}
          <label>{related ? 'Related collection' : 'Selected collection'}
            <select class="picker" bind:value={feature}>
              {#each features as field}<option value={field.id}>{field.name}</option>{/each}
            </select>
          </label>
          {@render link('collection ID', feature, 'ID')}
        {/if}
      </section>
      {#if preview}
        <section>
          <h3>Vector · Regional preview</h3>
          <p>Paste this path into <strong>Vector → File</strong> for up to 1,000 features from the selected region and dates. Use the connection above for the full collection.</p>
          {@render link('GeoJSON preview path', '/vsicurl_streaming/' + preview.url, 'path')}
        </section>
      {/if}
    {/if}
    {#if source.map}
      {@const map = source.map}
      {@const url = mapUrl(map.url, layer)}
      <section>
        <h3>WMS/WMTS · {map.title}</h3>
        {#if related}
          <p>This connection opens the related GeoMet map service. Fields and dates can differ from {dataset.source}.{#if map.search} Search for <strong>{map.search}</strong>.{/if}</p>
        {/if}
        {#if layers.length}
          <label>Map layer
            <select class="picker" bind:value={layer}>
              {#each layers as field}<option value={field.id}>{field.name} · {field.id}</option>{/each}
              <option value="">All {map.title} layers</option>
            </select>
          </label>
        {/if}
        <p>Create a <strong>WMS/WMTS</strong> connection for a styled map. Choose the time in QGIS. If QGIS cannot calculate the extent, choose <strong>EPSG:4326</strong>.</p>
        {@render link('WMS URL', url)}
        {#if dataset.key === 'HRDPA watersheds' && layer}
          <p>For polygons, use the same URL in <strong>WFS 2.0.0</strong> and select <strong>ec-msc:{layer}</strong>.</p>
        {/if}
      </section>
      {#if dataset.kind === 'WCS' && layer}
        <section>
          <h3>Raster · Regional GeoTIFF</h3>
          {#if tile && grid}
            {#if grid.bands?.[layer] !== 0}
              <label>Valid time (UTC)
                <select class="picker" bind:value={time}>
                  {#each times as stamp}
                    <option value={stamp}>{grid.bands ? stamp.slice(0, grid.bands[layer]) : stamp.slice(0, 16).replace('T', ' ')}</option>
                  {/each}
                </select>
              </label>
            {/if}
            <p>One grid inside your map box · {grid.size[0]} × {grid.size[1]} pixels.{grid.run ? ' Run ' + grid.run.slice(0, 16).replace('T', ' ') + ' UTC.' : ''}</p>
            {#if sample?.field.processing === 'amount' || sample?.field.processing === 'energy'}
              <p>This grid contains the accumulation since the start of the run. For interval values, use the download options with conversion enabled.</p>
            {/if}
            {@render regional(tile, 'GeoTIFF')}
          {:else}
            <p role="status">{options?.message ?? (grid?.offset ? 'Use a download script to correct this grid’s longitudes.'
              : grid ? 'Choose a smaller area for one GeoTIFF.' : 'Checking available times with GeoMet…')}</p>
          {/if}
        </section>
      {/if}
    {/if}
    <div role="status" class="feedback">{copied ? 'Copied to clipboard' : ''}</div>
  {/if}
</dialog>

<style>
  .qgis-action { padding-block: 10px; background: inherit; }
  .qgis-action button {
    width: 100%; min-height: 44px; border-radius: 7px; font-weight: 650;
    color: var(--teal); background: var(--panel); border: 1px solid currentColor;
  }
  .qgis-action button:hover { background: color-mix(in srgb, var(--teal) 8%, var(--panel)); }
  @media (min-height: 540px) {
    .qgis-action { position: sticky; top: 0; z-index: 2; }
  }
  dialog { width: min(92vw, 550px); max-height: 90dvh; overflow-wrap: anywhere; }
  .product { margin-top: 4px; font-size: 13px; }
  section { margin-top: 18px; padding-top: 17px; border-top: 1px solid var(--border); }
  dialog :global(h3) { margin: 0; font-size: 15px; }
  dialog :global(p) { font-size: 13px; margin-top: 9px; }
  strong { font-weight: 600; color: var(--ui-text-primary, #253537); }
  dialog :global(label) { display: block; font-size: 12px; color: var(--muted); margin-top: 13px; }
  dialog :global(.picker) { color: var(--ui-text-primary, #253537); margin-top: 5px; }
  .address { display: flex; gap: 8px; margin-top: 12px; }
  input { flex: 1; min-width: 0; color: inherit; background: var(--soft); padding: 0 10px;
    border-radius: 6px; border: 1px solid var(--border); font: 12px ui-monospace, monospace; }
  .primary { min-height: 39px; padding: 0 14px; min-width: 94px; font-size: 13px; font-weight: 650;
    color: white; background: var(--action); border-radius: 6px; }
  .feedback { position: absolute; width: 1px; height: 1px; overflow: hidden; }
</style>
