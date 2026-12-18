<script lang="ts">
  import { landProduct, type Dataset, type Field } from './catalogue';
  import { geoBasename } from './geometSnippet';
  import { validRegion, type Result, type ScriptLanguage } from './selection';
  import { fetchLayers, wcsLimit, wcsRequest, wcsSize, wcsTimeline, type WcsLayer } from './wcs';
  import Script from './Script.svelte';

  let { dataset, ids, bounds, language = $bindable() }: {
    dataset: Dataset; ids: string[]; bounds: number[]; language: ScriptLanguage;
  } = $props();

  const product = $derived(landProduct(dataset));
  const climate = $derived(dataset.source === 'GeoMet Climate');
  const selected = $derived.by(() => {
    const keys = new Set(ids);
    return dataset.vars.filter(f => keys.has(f.id));
  });
  const cache = new Map<string, WcsLayer>();
  let refresh = $state(0);
  let lookup = $state.raw<{ fields: Field[]; info?: WcsLayer[]; error?: string }>();
  const info = $derived(lookup?.fields === selected ? lookup.info : undefined);
  const error = $derived(lookup?.fields === selected ? lookup.error : undefined);
  $effect(() => {
    const fields = selected, isClimate = climate;
    void refresh;
    if (!fields.length || fields.length > wcsLimit) return;
    const controller = new AbortController();
    lookup = undefined;
    const timer = setTimeout(async () => {
      try {
        const layers = await fetchLayers(fields, isClimate, cache, controller.signal);
        if (!controller.signal.aborted) lookup = { fields, info: layers };
      } catch (e) {
        if (!controller.signal.aborted) {
          controller.abort();
          lookup = { fields, error: e instanceof Error ? e.message : 'GeoMet unavailable.' };
        }
      }
    }, 180);
    return () => { clearTimeout(timer); controller.abort(); };
  });

  let preferredRun = $state('');
  const timeline = $derived(info && wcsTimeline(selected, info, preferredRun));
  const times = $derived(timeline?.times ?? []);
  const useDates = $derived(times.length > 500);
  const first = $derived(times[0] ?? '');
  const last = $derived(times.at(-1) ?? '');
  const initial = $derived.by(() => {
    if (!timeline || !times.length) return '';
    if (timeline.run) return first;
    // Start with the most recent available date for all selected fields.
    return timeline.series.map(v => v.times.at(-1)!).sort()[0];
  });
  let start = $derived(initial);
  let end = $derived.by(() => {
    if (!timeline?.run || info?.some(i => i.monthly)) return last;
    const firstSamples = timeline.series.map(s => Date.parse(s.times[0]));
    const target = Math.max(...firstSamples, Date.parse(timeline.run) + 6 * 3600000);
    return times.find(t => Date.parse(t) >= target) ?? last;
  });
  const size = $derived(validRegion(bounds) && wcsSize(dataset.res, bounds, product));
  const result = $derived.by((): Result => {
    if (!selected.length) return { error: 'Select at least one field.' };
    if (selected.length > wcsLimit) return { error: `Check up to ${wcsLimit} fields at once. Each needs a separate GeoMet lookup.` };
    if (!info || !timeline) return {};
    const min = useDates && start ? start.slice(0, 10) + 'T00:00:00Z' : start;
    const max = useDates && end ? end.slice(0, 10) + 'T23:59:59Z' : end;
    return wcsRequest(dataset, bounds, info, timeline.series, timeline.run, min, max, product);
  });
  const label = (iso: string) => climate ? iso.slice(0, info?.some(i => i.monthly) ? 7 : 4) : iso.slice(0, 16).replace('T', ' ');
  export function qgis() {
    return { grid: result.grid, message: result.error || error };
  }
</script>

<section class="dates">
  <div class="row">
    <h2>{timeline?.forecast ? 'Model times' : 'Time range'}</h2>
    <span>UTC · Inclusive</span>
    {#if info}<button class="link" onclick={() => { cache.clear(); refresh++; }}>Refresh</button>{/if}
  </div>
  {#if error}
    <p class="warning" role="alert">Unable to read GeoMet times for {error} <button class="link" onclick={() => refresh++}>Retry</button></p>
  {:else if selected.length && selected.length <= wcsLimit && !info}
    <p role="status">Checking available times with GeoMet…</p>
  {:else if timeline && times.length && (!timeline.forecast || timeline.run)}
    {#if timeline.run}
      <label class="run">Model run
        <select class="picker" value={timeline.run} onchange={e => preferredRun = e.currentTarget.value}>
          {#each [...timeline.runs].reverse() as t}
            <option value={t}>{label(t)}</option>
          {/each}
        </select>
      </label>
    {/if}
    <div class="date-inputs">
      {#if useDates}
        <label>Start date
          <input type="date" value={start.slice(0, 10)} min={first.slice(0, 10)} max={last.slice(0, 10)}
            onchange={e => start = e.currentTarget.value}/>
        </label>
        <label>End date
          <input type="date" value={end.slice(0, 10)} min={first.slice(0, 10)} max={last.slice(0, 10)}
            onchange={e => end = e.currentTarget.value}/>
        </label>
      {:else}
        <label>Start time
          <select class="picker" bind:value={start}>
            {#each times as t}<option value={t}>{label(t)}</option>{/each}
          </select>
        </label>
        <label>End time
          <select class="picker" bind:value={end}>
            {#each times as t}<option value={t}>{label(t)}</option>{/each}
          </select>
        </label>
      {/if}
    </div>
    <div class="shortcuts">
      <button class="link" onclick={() => { start = last; end = last; }}>{useDates ? 'Latest day' : 'Latest time'}</button>
      <button class="link" onclick={() => { start = first; end = last; }}>All times</button>
    </div>
    {#if size}
      <p>{size[0]} × {size[1]} pixels · Nearest neighbour on a latitude/longitude grid. Raw values without accumulation conversion. Check the grid footprint for missing cells.</p>
    {/if}
  {/if}
</section>

<Script {result} direct={false} bind:language source={geoBasename({ key: dataset.key })} format="WCS"/>
