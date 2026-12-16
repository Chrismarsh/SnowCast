<script lang="ts">
  import { untrack } from 'svelte';
  import type { Dataset } from './catalogue';
  import { hpfxDefaults, hpfxOptions, hpfxPlan, hpfxRequest, hpfxSubset } from './hpfx';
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
  const subset = $derived(hpfxSubset(dataset) && clip);
  const plan = $derived(hpfxPlan(dataset, ids, choice));
  const result = $derived(hpfxRequest(plan, subset ? bounds : undefined));
  const source = $derived('hpfx-' + dataset.key.toLowerCase().replace(/[^a-z0-9-]+/g, '-'));
  const countText = $derived(ids.length + (ids.length === 1 ? ' field' : ' fields'));
</script>

<section class="dates">
  <div class="row">
    <h2>HPFX archive</h2>
    {#if options.dated}<span>UTC · Inclusive</span>{/if}
    <button class="link" onclick={() => choice = hpfxDefaults(dataset)}>Reset</button>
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
  {#if hpfxSubset(dataset)}
    <label class="conversion"><input type="checkbox" bind:checked={clip}/>Clip to download area</label>
  {/if}
  {#if plan.error}<p class="warning" role="status">{plan.error}</p>{/if}
  {#if plan.note}<p>{plan.note}</p>{/if}
  {#if plan.listing}
    <p>HPFX transfers full files. {subset ? 'The script clips them locally to one NetCDF per file.' : 'The script keeps the original files.'}</p>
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

{#if plan.listing}
  <Script {result} {source} format={dataset.kind} {countText} direct={false} bind:language
    output={subset ? 'NetCDF subsets in a new hpfx- folder' : 'native files in a new hpfx- folder'}/>
{/if}

<style>
  details { margin-top: 0.8rem; overflow-wrap: anywhere; }
  summary { cursor: pointer; }
</style>
