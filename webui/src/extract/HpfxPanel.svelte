<script lang="ts">
  import { untrack } from 'svelte';
  import type { Dataset } from './catalogue';
  import { experimentFields, hpfxClipKind, hpfxDefaults, hpfxOptions, hpfxPlan, hpfxRequest } from './hpfx';
  import { dateKey, type ScriptLanguage } from './selection';
  import Script from './Script.svelte';

  let { dataset, ids, bounds, language = $bindable() }: {
    dataset: Dataset; ids: string[]; bounds: number[]; language: ScriptLanguage;
  } = $props();

  const options = $derived(hpfxOptions(dataset));
  const today = dateKey(Date.now());
  // The parent keys the panel by dataset. Field and map edits preserve dates.
  let choice = $state(untrack(() => hpfxDefaults(dataset)));
  let clip = $state(true);
  const kind = $derived(hpfxClipKind(dataset, ids));
  const subset = $derived(!!kind && clip);
  const format = $derived(kind === 'XML' || kind === 'CSV' ? kind
    : kind === 'Shapefile' || kind?.startsWith('GeoJSON') ? 'GeoJSON' : 'NetCDF');
  const plan = $derived(hpfxPlan(dataset, ids, choice));
  const result = $derived(hpfxRequest(plan, subset ? bounds : undefined));
  const source = $derived('hpfx-' + dataset.key.toLowerCase().replace(/[^a-z0-9-]+/g, '-'));
  const experiments = $derived(options.experiments.map(value => ({
    value, label: value === 'historical' ? 'Historical' : value.replace(/^ssp(\d)(\d)(\d)$/, 'SSP$1-$2.$3'),
    ...experimentFields(dataset, ids, value, choice.period),
  })));
  const active = $derived(experiments.filter(e => choice.experiments.includes(e.value) && e.included.length));
  const count = $derived(experiments.length ? new Set(active.flatMap(e => e.included.map(v => v.id))).size : ids.length);
  const countText = $derived(count + (count === 1 ? ' field' : ' fields') +
    (active.length ? ' · ' + active.length + (active.length === 1 ? ' experiment' : ' experiments') : ''));
  export function qgis() {
    return { listing: plan.listing, message: plan.error };
  }
</script>

<section class="dates">
  <div class="row">
    <h2>HPFX archive</h2>
    {#if options.dated}<span>UTC · Inclusive</span>{/if}
    <button class="link" onclick={() => { choice = hpfxDefaults(dataset); clip = true; }}>Reset</button>
  </div>
  {#if options.dated}
    <div class="date-inputs">
      <label>{options.model ? 'First run date' : 'First archive date'}
        <input type="date" bind:value={choice.start} max={today}/>
      </label>
      <label>{options.model ? 'Last run date' : 'Last archive date'}
        <input type="date" bind:value={choice.end} min={choice.start} max={today}/>
      </label>
    </div>
  {:else if options.seasonal}
    <label class="run">Archive month<input type="month" bind:value={choice.start} max={today.slice(0, 7)}/></label>
  {/if}
  {#if options.cycles.length}
    <label class="run">Run hour
      <select class="picker" bind:value={choice.hour}>
        {#each options.cycles as hour}<option value={hour}>{hour} UTC</option>{/each}
      </select>
    </label>
  {/if}
  {#if options.leads.length}
    <div class="date-inputs">
      <label>First lead
        <select class="picker" value={choice.first} onchange={e => {
          choice.first = e.currentTarget.value;
          if (choice.first > choice.last) choice.last = choice.first;
        }}>
          {#each options.leads as hour}<option value={hour}>+{Number(hour)} h</option>{/each}
        </select>
      </label>
      <label>Last lead
        <select class="picker" value={choice.last} onchange={e => {
          choice.last = e.currentTarget.value;
          if (choice.last < choice.first) choice.first = choice.last;
        }}>
          {#each options.leads as hour}<option value={hour}>+{Number(hour)} h</option>{/each}
        </select>
      </label>
    </div>
  {/if}
  {#if options.options.length}
    <label class="run">{options.label}
      <select class="picker" bind:value={choice.option}>
        {#each options.options as value}<option {value}>{value}</option>{/each}
      </select>
    </label>
  {/if}
  {#if options.periods.length}
    <label class="run">Reporting period
      <select class="picker" bind:value={choice.period}>
        {#each options.periods as value}<option {value}>{value}</option>{/each}
      </select>
    </label>
  {/if}
  {#if experiments.length}
    <fieldset>
      <legend>Experiments</legend>
      {#each experiments as e (e.value)}
        {@const checked = choice.experiments.includes(e.value)}
        <div class="experiment">
          <label class="conversion">
            <input type="checkbox" value={e.value} bind:group={choice.experiments}
              aria-describedby={'fields-' + e.value}/>
            {e.label}
          </label>
          <div id={'fields-' + e.value}>
            {#if checked && e.included.length}
              <p>{e.included.map(v => v.name).join(', ')}</p>
            {/if}
            {#if e.missing.length}
              <p class:warning={checked}>Unavailable here · {e.missing.map(v => v.name).join(', ')}</p>
            {/if}
          </div>
        </div>
      {/each}
    </fieldset>
  {/if}
  {#if kind}
    <label class="conversion"><input type="checkbox" bind:checked={clip}/>Clip to download area</label>
    {#if subset && options.path.includes('/watersheds/')}
      <p>The box selects each watershed by its published reference point.</p>
    {/if}
  {:else if plan.listing}
    <p>Local map subsetting is unavailable for these files.{dataset.key === 'AQHI' ? ' Select forecasts alone to filter by location.' : ''}</p>
  {/if}
  {#if plan.note}<p>{plan.note}</p>{/if}
  {#if plan.listing}
    {#if kind === 'CSV'}
      <p>{subset ? 'The script downloads station files inside your area. It reports and skips stations missing from the daily location list.'
        : 'The script downloads all stations in the selected province or territory.'}</p>
    {:else}
      <p>HPFX transfers full files. {subset ? 'The script keeps only your selected area in local ' + format + ' files.' : 'The script keeps the original files.'}</p>
    {/if}
  {/if}
  {#if plan.links.length === 1}
    <p><a href={plan.links[0]} target="_blank" rel="noreferrer">Open HPFX directory</a></p>
  {:else}
    <details>
      <summary>Open HPFX directories ({plan.links.length})</summary>
      {#each plan.links as href}
        <p><a {href} target="_blank" rel="noreferrer">{new URL(href).pathname}</a></p>
      {/each}
    </details>
  {/if}
</section>

<Script {result} {source} format={dataset.kind} {countText} direct={false} bind:language
  output={subset ? format + ' subsets in a new hpfx- folder' : 'native files in a new hpfx- folder'}/>

<style>
  fieldset { min-width: 0; margin: 14px 0 0; padding: 0; border: 0; }
  legend { padding: 0; font-size: 13px; font-weight: 650; }
  .experiment label { margin: 0; min-height: 34px; cursor: pointer; font-weight: 600; }
  .experiment p { margin: 0 0 5px 26px; font-size: 12px; overflow-wrap: anywhere; }
  details { margin-top: 0.8rem; overflow-wrap: anywhere; }
  summary { cursor: pointer; }
</style>
