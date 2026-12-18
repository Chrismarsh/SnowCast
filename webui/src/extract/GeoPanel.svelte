<script lang="ts">
  import Icon from '../components/Icon.svelte';
  import { geoBasename } from './geometSnippet';
  import { geoSize } from './geometDomain';
  import { geoFields, geoPresets, type GeoProduct } from './geometFields';
  import { geoRequest, rangeOptions } from './geometRequest';
  import { commonRuns, readTimes, running, schedule, type Availability } from './geometTimes';
  import { validRegion, type Result, type ScriptLanguage } from './selection';
  import Script from './Script.svelte';

  let { product, bounds, direct, language = $bindable() }: {
    product: GeoProduct; bounds: number[]; direct: boolean; language: ScriptLanguage;
  } = $props();
  const analysis = $derived(product === 'HRDPA');
  const fields = $derived(geoFields(product));
  const presets = $derived(geoPresets(product));
  let ids = $derived([fields[0].id]);
  const selected = $derived(fields.filter(f => ids.includes(f.id)));
  const preset = $derived(presets.find(p => p.ids.length === ids.length && p.ids.every(id => ids.includes(id))));
  let convert = $state(true);
  let query = $state('');
  const visible = $derived(fields.filter(f => (f.group + ' ' + f.title + ' ' + f.id + ' ' + f.name)
    .toLowerCase().includes(query.toLowerCase().trim())));
  const box = $derived(validRegion(bounds) ? geoSize(product, bounds) : null);
  let list: HTMLDivElement;

  function select(idsToUse: string[]) {
    ids = [...idsToUse];
    query = '';
    list.scrollTop = 0;
  }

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
</script>

<section>
  <div class="row">
    <h2><Icon name="layers" size={18}/>Variables</h2>
    <span>{ids.length} of {fields.length}</span>
    <button class="link" onclick={() => select(ids.length ? [] : fields.map(f => f.id))}>
      {ids.length ? 'Clear all' : 'Select all'}
    </button>
  </div>
  {#if presets.length}
    <select aria-label="Variable preset" class="picker" value={preset?.id ?? ''}
      onchange={e => select(presets.find(p => p.id === e.currentTarget.value)!.ids)}>
      <option disabled value="">Custom selection · Choose a preset</option>
      {#each presets as p}<option value={p.id}>{p.title}</option>{/each}
    </select>
    <input class="picker" type="search" aria-label="Filter variables" placeholder="Filter variables, e.g. wind or 40 m"
      bind:value={query} oninput={() => list.scrollTop = 0}/>
  {/if}
  <div class="variables hourly geofields" class:analysis bind:this={list}>
    {#each visible as f, i (f.id)}
      {#if !analysis && visible[i - 1]?.group !== f.group}<h3>{f.group}</h3>{/if}
      <label title={f.id}>
        <input type="checkbox" checked={ids.includes(f.id)}
          onchange={e => ids = e.currentTarget.checked ? [...ids, f.id] : ids.filter(id => id !== f.id)}/>
        {f.title}<span>{convert && f.processing === 'energy' ? 'W/m²' : f.unit}</span>
      </label>
    {:else}
      <p>No matches. <button class="link" onclick={() => query = ''}>Clear filter</button></p>
    {/each}
  </div>
  {#if selected.some(running)}
    <label class="conversion"><input type="checkbox" bind:checked={convert}/>Convert accumulations</label>
    <p>{convert ? 'Mean radiation (W/m²) and precipitation per interval (mm) within one run.' :
      'Keep cumulative radiation (J/m²) and precipitation (mm) from the run start.'}</p>
  {:else if analysis}
    <p>Totals end at the selected times. Preliminary and final values are separate. The two daily windows overlap.</p>
  {/if}
</section>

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
