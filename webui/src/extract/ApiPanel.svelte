<script lang="ts">
  import { untrack } from 'svelte';
  import type { Dataset } from './catalogue';
  import { dateKey, dayMs, type ScriptLanguage } from './selection';
  import { collection, coverages, features, hasDate, readCoverage, type Coverage, type Download } from './ogc';
  import { apiScripts } from './ogcScripts';
  import Script from './Script.svelte';

  let { dataset, ids, bounds, language = $bindable() }: {
    dataset: Dataset; ids: string[]; bounds: number[]; language: ScriptLanguage;
  } = $props();
  const paged = $derived(dataset.kind === 'OGC Features');
  const timed = $derived(ids.filter(hasDate));
  const today = Date.now();
  const year = new Date(today).getUTCFullYear();
  // Historical normals, AHCCD and HYDAT predate the current observation window.
  const initial = $derived(dataset.key === 'AHCCD' ? '2019-12-31' : timed[0] === 'climate-normals' ? '2010-12-31'
    : timed[0]?.startsWith('hydrometric-') && timed[0] !== 'hydrometric-realtime'
      ? (year - 2) + '-12-31' : dateKey(today));
  let start = $derived(dateKey(Date.parse(initial) - 6 * dayMs));
  let end = $derived(initial);

  let grids = $state<Record<string, Coverage>>({});
  let failed = $state<Record<string, boolean>>({});
  let refresh = $state(0);
  $effect(() => {
    if (paged) return;
    void refresh;
    const queue = ids.filter(id => !untrack(() => grids[id]));
    const controller = new AbortController();
    const { signal } = controller;
    async function worker() {
      while (queue.length && !signal.aborted) {
        const id = queue.shift()!;
        failed[id] = false;
        try {
          const meta = await readCoverage(id, signal);
          if (!signal.aborted) grids[id] = meta;
        } catch {
          if (!signal.aborted) failed[id] = true;
        }
      }
    }
    const timer = setTimeout(() => { void worker(); void worker(); }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  });

  const files = $derived(ids.map((id): { downloads?: Download[]; error?: string } => {
    try {
      if (paged) return { downloads: [features(id, bounds, start, end)] };
      return grids[id] ? { downloads: coverages(id, bounds, grids[id]) } : {};
    } catch (e) {
      return { error: e instanceof Error ? e.message : 'Invalid subset.' };
    }
  }));
  const downloads = $derived(files.every(item => item.downloads?.length)
    ? files.flatMap(item => item.downloads ?? []) : []);
  export function qgis() {
    const message = !ids.length ? 'Select a collection.' : ids.some(id => failed[id])
      ? 'Refresh the collection metadata and try again.' : files.find(item => item.error)?.error;
    return { downloads, message };
  }
</script>

<section class="dates">
  <div class="row"><h2>{paged && timed.length ? 'Observation or issue dates' : 'GeoMet collections'}</h2></div>
  {#if !ids.length}
    <p role="status">Select a collection to download data.</p>
  {:else if paged}
    {#if timed.length}
      <div class="date-inputs">
        <label>Start date<input type="date" bind:value={start}/></label>
        <label>End date<input type="date" bind:value={end}/></label>
      </div>
      <p>Dates include both days in UTC. {timed.length < ids.length ? 'Undated collections use only the region.' : ''}</p>
    {/if}
    <p>Preview up to 1,000 features per collection in the region. The scripts download all pages.</p>
  {:else}
    <p>Each file contains one field in your region. Use the advertised time format. For coarse grids, include several cells in the box.</p>
    {#if dataset.key === 'RDPA'}
      <p>Choose 00, 06, 12 or 18 UTC for 6 h totals. For 24 h totals choose 12 UTC, or 06 UTC from 6 November 2018.</p>
    {:else if dataset.key === 'CanSIPS'}
      <p>Choose an initialization month per product. The hindcast downloads as CoverageJSON.</p>
    {/if}
  {/if}
  {#each ids as id, i (id)}
    {@const c = grids[id]}
    {@const item = files[i]}
    <div class="collection">
      <a href={collection(id) + '?f=html'} target="_blank" rel="noreferrer">{id}</a>
      {#if !paged}
        {#if c}
          <label>Field
            <select class="picker" bind:value={c.property}>
              {#each Object.entries(c.properties) as [key, info]}
                <option value={key}>{info.title || key}{info.title ? ' · ' + key : ''}</option>
              {/each}
            </select>
          </label>
          {#if c.run}
            <label>Run month · {c.run.min} to {c.run.max}
              <input class="picker" type="month" min={c.run.min} max={c.run.max} bind:value={c.run.month}/>
            </label>
          {:else if c.period}
            <p>{c.period.min} – {c.period.max}</p>
            <div class="date-inputs">
              <label>Start<input type="text" bind:value={c.period.from} autocomplete="off"/></label>
              <label>End<input type="text" bind:value={c.period.to} autocomplete="off"/></label>
            </div>
          {/if}
          {#each Object.entries(c.axes) as [axis, options]}
            <label>{axis}
              <select class="picker" bind:value={c.values[axis]}>
                {#each options as option}<option value={option}>{option}</option>{/each}
              </select>
            </label>
          {/each}
          {#if c.experiments}
            {@const experiments = c.experiments}
            <fieldset>
              <legend>Experiments for {c.property}</legend>
              {#each experiments.options as option}
                <label class="conversion">
                  <input type="checkbox" value={option} checked={experiments.selected.includes(option)}
                    onchange={e => experiments.selected = e.currentTarget.checked
                      ? [...experiments.selected, option] : experiments.selected.filter(value => value !== option)}/>
                  {option}
                </label>
              {/each}
            </fieldset>
          {/if}
        {:else if failed[id]}
          <p class="warning" role="alert">Unable to read GeoMet fields. <button class="link" onclick={() => refresh++}>Retry</button></p>
        {:else}
          <p role="status">Reading fields and dates…</p>
        {/if}
      {/if}
      {#if item.error}
        <p class="warning" role="status">{item.error}</p>
      {:else}
        {#each item.downloads ?? [] as file}
          <a class="link" href={file.url} target="_blank" rel="noreferrer">
            {paged ? 'Preview GeoJSON' : 'Download ' + file.format + ' from GeoMet'}
            {#if file.experiment} · {c.property} · {file.experiment}{/if}
          </a>
        {/each}
      {/if}
    </div>
  {/each}
</section>

<Script result={downloads.length ? apiScripts(downloads, paged) : {}} source="geomet_api" format="GeoMet API"
  countText={paged ? ids.length + (ids.length === 1 ? ' collection' : ' collections')
    : downloads.length + (downloads.length === 1 ? ' file' : ' files')}
  output={paged ? 'GeoJSON pages in a new folder' : 'regional files in a new folder'}
  direct={false} bind:language/>

<style>
  .collection { display: grid; gap: 8px; margin-top: 14px; font-size: 13px; min-width: 0; grid-template-columns: minmax(0,1fr); }
  .collection a { overflow-wrap: anywhere; justify-self: start; }
  .collection .date-inputs, .collection p { margin: 0; }
  .collection label { color: var(--muted); font-size: 12px; }
  .collection .picker { margin-top: 4px; }
  fieldset { margin: 0; padding: 0; border: 0; min-width: 0; display: flex; flex-wrap: wrap; gap: 0 16px; }
  legend { font-weight: 600; padding: 0; overflow-wrap: anywhere; }
  .collection .conversion { color: inherit; font-size: 13px; margin: 0; min-height: 34px; cursor: pointer; }
</style>
