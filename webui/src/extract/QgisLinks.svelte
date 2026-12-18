<script lang="ts">
  import type { Catalogue } from '../lib/types';
  import type { Dataset } from './catalogue';
  import { mapUrl, snapshots, snowcastStac } from './qgis';
  import { onDestroy } from 'svelte';

  let { dataset, source, catalogue, ids, start, end }: {
    dataset: Dataset; source: Dataset; catalogue?: Catalogue; ids: string[]; start: string; end: string;
  } = $props();
  let dialog: HTMLDialogElement;
  let controller: AbortController | undefined;
  let open = $state(false);
  let stac = $state<string>();
  let checking = $state(false);
  let copied = $state('');
  let failed = $state('');
  let timer: ReturnType<typeof setTimeout>;
  const related = $derived(source.id !== dataset.id);
  const layers = $derived.by(() => {
    if (!open || related || catalogue) return [];
    const selected = new Set(ids);
    return source.vars.filter(v => selected.has(v.id));
  });
  const series = $derived(open && catalogue ? snapshots(catalogue, ids, start, end) : []);
  let raster = $derived(series[0]?.times[0].href ?? '');
  let layer = $derived(layers[0]?.id ?? '');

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

<button class="link" aria-haspopup="dialog" onclick={show}>{related ? 'GeoMet in QGIS' : 'QGIS links'}</button>
<dialog bind:this={dialog} aria-label="QGIS connections" onclose={close}>
  <div class="row">
    <h2>Connect to QGIS</h2>
    <button class="link" onclick={() => dialog.close()}>Close</button>
  </div>
  {#if open}
    <p class="product">{source.key} · {source.name}</p>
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
    {:else if source.kind === 'OGC Features'}
      <section>
        <h3>WFS / OGC API – Features</h3>
        <p>Create a connection in the QGIS Browser. Set Version to <strong>OGC API – Features</strong>, then search for your collection.</p>
        {@render link('OGC API URL', 'https://api.weather.gc.ca/')}
        {#if layers.length}
          <label>Selected collection
            <select class="picker" bind:value={layer}>
              {#each layers as field}<option value={field.id}>{field.name}</option>{/each}
            </select>
          </label>
          {@render link('collection ID', layer, 'ID')}
        {/if}
      </section>
    {:else}
      <section>
        <h3>WMS/WMTS · {source.source}</h3>
        {#if related}
          <p>This connection opens the related GeoMet map service. Search for <strong>{source.key}</strong>. Fields and dates can differ from {dataset.source}.</p>
        {:else if layers.length}
          <label>Map layer
            <select class="picker" bind:value={layer}>
              {#each layers as field}<option value={field.id}>{field.name} · {field.id}</option>{/each}
              <option value="">All {source.source} layers</option>
            </select>
          </label>
        {/if}
        <p>In the QGIS Browser, right-click <strong>WMS/WMTS</strong>, create a connection and paste this URL. Choose the time in QGIS.</p>
        {@render link('WMS URL', mapUrl(source, layer))}
        <p>If QGIS cannot calculate the extent, choose <strong>EPSG:4326</strong>. WMS displays a styled map. Use the download options for numerical values.</p>
      </section>
    {/if}
    <div role="status" class="feedback">{copied ? 'Copied to clipboard' : ''}</div>
  {/if}
</dialog>

<style>
  dialog { width: min(92vw, 550px); }
  .product { margin-top: 4px; font-size: 13px; }
  section { margin-top: 18px; padding-top: 17px; border-top: 1px solid var(--border); }
  h3 { margin: 0; font-size: 15px; }
  p { font-size: 13px; margin-top: 9px; }
  strong { font-weight: 600; color: var(--ui-text-primary, #253537); }
  label { display: block; font-size: 12px; color: var(--muted); margin-top: 13px; }
  .picker { color: var(--ui-text-primary, #253537); margin-top: 5px; }
  .address { display: flex; gap: 8px; margin-top: 12px; }
  input { flex: 1; min-width: 0; color: inherit; background: var(--soft); padding: 0 10px;
    border-radius: 6px; border: 1px solid var(--border); font: 12px ui-monospace, monospace; }
  .primary { min-height: 39px; padding: 0 14px; min-width: 94px; font-size: 13px; font-weight: 650;
    color: white; background: var(--action); border-radius: 6px; }
  .feedback { position: absolute; width: 1px; height: 1px; overflow: hidden; }
</style>
