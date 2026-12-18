<script lang="ts">
  import { geoBasename } from './geometSnippet';
  import { geoSize } from './geometDomain';
  import { geoFields, type GeoProduct } from './geometFields';
  import { geoRequest, rangeOptions } from './geometRequest';
  import { commonRuns, readTimes, schedule, type Availability } from './geometTimes';
  import { validRegion, type Result, type ScriptLanguage } from './selection';
  import Script from './Script.svelte';

  let { product, bounds, ids, convert, direct, language = $bindable() }: {
    product: GeoProduct; ids: string[]; convert: boolean; bounds: number[]; direct: boolean; language: ScriptLanguage;
  } = $props();
  const analysis = $derived(product === 'HRDPA');
  const fields = $derived(geoFields(product));
  const selected = $derived(fields.filter(f => ids.includes(f.id)));
  const box = $derived(validRegion(bounds) ? geoSize(product, bounds) : null);

  // A source switch remounts this panel. Edits to bounds, times and output units
  // only regenerate the scripts, never refetch metadata or model grids.
  const cache = new Map<string, Availability>();
  let refresh = $state(0);
  let lookup = $state.raw<{ fields: typeof fields; info?: Availability[]; error?: string }>();
  const info = $derived(lookup?.fields === selected ? lookup.info : undefined);
  const error = $derived(lookup?.fields === selected ? lookup.error : undefined);
  $effect(() => {
    const current = selected, source = product;
    void refresh; // Re-run this lookup when retrying the same fields.
    lookup = undefined;
    if (!current.length) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const result = await readTimes(source, current, cache, controller.signal);
        if (!controller.signal.aborted) lookup = { fields: current, info: result };
      } catch (e) {
        if (!controller.signal.aborted) {
          controller.abort();
          lookup = { fields: current, error: e instanceof Error ? e.message : 'GeoMet unavailable.' };
        }
      }
    }, 150);
    return () => { clearTimeout(timer); controller.abort(); };
  });

  const runs = $derived(commonRuns(info ?? []));
  let preferredRun = $state('');
  const run = $derived(runs.includes(preferredRun) ? preferredRun : runs.at(-1) ?? null);
  const timeline = $derived(info && (analysis || run) ? schedule(selected, info, run) : []);
  const ranges = $derived(rangeOptions(timeline, run, convert));
  let custom = $state<{ run: string | null; start: string; end: string }>();
  const keepRange = $derived(custom?.run === run && ranges.times.includes(custom.start) && ranges.times.includes(custom.end));
  const start = $derived(keepRange ? custom!.start : ranges.start);
  const end = $derived(keepRange ? custom!.end : ranges.end);
  const result = $derived.by((): Result => {
    if (!selected.length) return { error: 'Select at least one variable.' };
    if (!info) return {};
    if (!analysis && !run) return { error: 'No shared forecast run. Refresh times or choose fewer variables.' };
    return geoRequest(product, bounds, timeline, run, start, end, convert);
  });
  const label = (iso: string) => iso.slice(0, 10) + ' ' + iso.slice(11, 16);
  export function qgis() {
    return { grid: result.grid, message: result.error || error };
  }
</script>

<section class="dates">
  <div class="row">
    <h2>{analysis ? 'Analysis times' : 'Forecast times'}</h2>
    <span>UTC · Inclusive</span>
    {#if info}<button class="link" onclick={() => { cache.clear(); refresh++; }}>Refresh</button>{/if}
  </div>
  {#if error}
    <p class="warning" role="alert">Unable to read GeoMet times for {error} <button class="link" onclick={() => refresh++}>Retry</button></p>
  {:else if selected.length && !info}
    <p role="status">Checking available times with GeoMet…</p>
  {:else if ranges.times.length}
    {#if !analysis}
      <label class="run">Forecast run
        <select class="picker" value={run} onchange={e => { preferredRun = e.currentTarget.value; custom = undefined; }}>
          {#each [...runs].reverse() as t, i}
            <option value={t}>{label(t)}{i === 0 ? ' · Latest shared run' : ''}</option>
          {/each}
        </select>
      </label>
    {/if}
    <div class="date-inputs">
      <label>Start time
        <select class="picker" value={start} onchange={e => custom = { run, start: e.currentTarget.value, end }}>
          {#each ranges.times as t}<option value={t}>{label(t)}</option>{/each}
        </select>
      </label>
      <label>End time
        <select class="picker" value={end} onchange={e => custom = { run, start, end: e.currentTarget.value }}>
          {#each ranges.times as t}<option value={t}>{label(t)}</option>{/each}
        </select>
      </label>
    </div>
    <div class="shortcuts">
      <button class="link" onclick={() => custom = undefined}>{analysis ? 'Latest day' : 'First 6 hours'}</button>
      {#if ranges.latest}
        {@const latest = ranges.latest}
        <button class="link" onclick={() => custom = { run, start: latest, end: latest }}>
          {latest === ranges.times.at(-1) ? 'Latest time' : 'Latest shared'}
        </button>
      {/if}
      <button class="link" onclick={() => custom = { run, start: ranges.times[0], end: ranges.times.at(-1)! }}>All times</button>
    </div>
    {#if box}<p>GeoMet subsets · {box[0]} × {box[1]} pixels · Nearest neighbour on a latitude/longitude grid.</p>{/if}
  {/if}
</section>

<Script {result} {direct} bind:language source={geoBasename(product)} format="WCS"/>
