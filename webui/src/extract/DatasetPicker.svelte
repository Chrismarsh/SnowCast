<script lang="ts">
  import { tick } from 'svelte';
  import type { Dataset } from './catalogue';
  import { allDatasets, allSources, searchDatasets } from './picker';
  import { resolutionOptions, spatialInfo, type DataType } from './spatial';

  let { datasets, dataset, sections, onchoose, onabout }: {
    datasets: Dataset[]; dataset: Dataset | undefined; sections: Record<string, string>;
    onchoose: (dataset: Dataset, filter: string) => void; onabout: () => void;
  } = $props();
  const id = $props.id();
  const sources = [allSources, 'GeoMet', 'HPFX', 'SnowCast', 'Datamart'];
  let catalogue: HTMLElement;
  let categories: HTMLDivElement;
  let search = $state<HTMLInputElement>()!;
  let list = $state<HTMLDivElement>()!;
  let filter = $state('');
  let source = $state(allSources);
  let dataType = $state<DataType | ''>('');
  let resolution = $state('');
  const resolutions = $derived(resolutionOptions(datasets));
  // Follow the initial SnowCast project as it loads, until the user chooses a category.
  let category = $state<string>();
  const results = $derived(searchDatasets(datasets, sections, source, filter, dataType, resolution));
  const requested = $derived(category ?? dataset?.cat ?? allDatasets);
  const active = $derived(results.counts[requested] ? requested : allDatasets);
  const rows = $derived(results.rows.filter(r => active === allDatasets || r.dataset.cat === active));

  // On narrow screens the category buttons form a horizontally scrolling strip.
  $effect(() => {
    const current = categories.querySelector<HTMLElement>(`[data-cat="${active}"]`);
    if (current && (current.offsetLeft < categories.scrollLeft ||
        current.offsetLeft + current.offsetWidth > categories.scrollLeft + categories.clientWidth)) {
      categories.scrollLeft = current.offsetLeft - (categories.clientWidth - current.offsetWidth) / 2;
    }
  });

  // Scroll just the results, leaving the document and any user-chosen filters alone.
  const selectedId = $derived(dataset?.id);
  $effect(() => {
    if (!selectedId) return;
    const selected = list.querySelector<HTMLElement>('.selected');
    if (selected && (selected.offsetTop < list.scrollTop ||
        selected.offsetTop + selected.offsetHeight > list.scrollTop + list.clientHeight)) {
      const heading = list.querySelector<HTMLElement>('.subtitle');
      list.scrollTop = selected.offsetTop - (heading?.offsetHeight ?? 0);
    }
  });

  function filterChanged() {
    category ??= allDatasets;
    list.scrollTop = 0;
  }

  async function showSelected() {
    filter = '';
    source = allSources;
    dataType = '';
    resolution = '';
    category = undefined;
    await tick();
    const selected = list.querySelector<HTMLButtonElement>('[data-dataset][aria-pressed=true]');
    (selected ?? search).focus();
  }

  function shortcuts(event: KeyboardEvent) {
    if (event.isComposing || event.target instanceof HTMLSelectElement || !catalogue.contains(event.target as Node)) return;
    if (event.key === 'Escape' && event.target !== search) {
      event.preventDefault();
      search.focus();
      return;
    }
    if (event.key === 'Enter' && event.target === search) {
      event.preventDefault();
      list.querySelector<HTMLButtonElement>('button[data-dataset]')?.click();
    }
    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') &&
        (event.target === search || list.contains(event.target as Node))) {
      event.preventDefault();
      const buttons = [...list.querySelectorAll<HTMLButtonElement>('button[data-dataset]')];
      const index = buttons.indexOf(event.target as HTMLButtonElement);
      (buttons[index + (event.key === 'ArrowDown' ? 1 : -1)] ?? search).focus();
    }
  }
</script>

<svelte:window onkeydown={shortcuts}/>

<section bind:this={catalogue} aria-labelledby={id}>
  <div class="title">
    <h2 {id}>Choose a dataset</h2>
    <a class="skip" href="#selection">Skip to selection</a>
    <button class="link" onclick={onabout}>About the sources</button>
  </div>
  <div class="catalogue">
    <div class="filters">
      <input type="search" bind:this={search} aria-label="Search datasets, variables or IDs"
        placeholder="Search datasets, variables or IDs" value={filter} oninput={event => {
          filter = event.currentTarget.value;
          category = filter.trim() ? allDatasets : undefined;
          list.scrollTop = 0;
        }}/>
      <div class="providers" role="group" aria-label="Filter by source">
        {#each sources as s}
          <button data-source={s} aria-pressed={source === s}
            onclick={() => { source = s; filterChanged(); }}>{s}</button>
        {/each}
      </div>
    </div>
    <div class="facets">
      <label>Data type
        <select value={dataType} onchange={event => {
          dataType = event.currentTarget.value as DataType | '';
          if (dataType === 'Point') resolution = '';
          filterChanged();
        }}>
          <option value="">All types</option>
          <option>Point</option>
          <option>Spatial</option>
        </select>
      </label>
      <label>Spatial resolution
        <select value={resolution} disabled={dataType === 'Point'} onchange={event => {
          resolution = event.currentTarget.value;
          filterChanged();
        }}>
          <option value="">{dataType === 'Point' ? 'No grid' : 'All resolutions'}</option>
          {#each resolutions as size (size)}
            <option value={size}>{size}</option>
          {/each}
        </select>
      </label>
      <span>Point includes stations and locations. Spatial includes grids, maps and areas.</span>
    </div>
    <div class="browse">
      <div class="categories" bind:this={categories} role="group" aria-label="Category">
        <div class="caption">Category</div>
        {#each [allDatasets, ...Object.keys(sections)] as cat (cat)}
          {#if cat === allDatasets || results.counts[cat]}
            <button data-cat={cat} aria-pressed={active === cat}
              onclick={() => { category = cat; list.scrollTop = 0; }}>
              {cat}<span>{results.counts[cat]}</span>
            </button>
          {/if}
        {/each}
      </div>
      <div class="results">
        <div class="heading">
          <strong>{sections[active] ?? (filter.trim() ? 'Search results' : allDatasets)}</strong>
          <span role="status">{rows.length} {rows.length === 1 ? 'dataset' : 'datasets'}</span>
        </div>
        <div class="columns caption">
          <span>Dataset</span><span>Grid / type</span><span>Temporal coverage</span><span>Source</span>
        </div>
        <div class="list" bind:this={list}>
          {#each rows as row, index (row.dataset.row)}
            {@const d = row.dataset}
            {@const selected = row.choices.some(c => c.dataset.id === dataset?.id)}
            {#if active === allDatasets && rows[index - 1]?.dataset.cat !== d.cat}
              <div class="subtitle">{d.cat}</div>
            {/if}
            <div class="result" class:selected>
              <div class="label"><b>{d.key}</b> {d.name}</div>
              <span class="grid">{spatialInfo(d).grid}</span>
              <div class="options">
                {#each row.choices as option, i (option.dataset.id)}
                  {@const item = option.dataset}
                  {@const coverage = item.coverage}
                  {@const lead = coverage.lead ? ' · up to ' + coverage.lead + ' ahead' : ''}
                  <button data-dataset={item.id} aria-pressed={item.id === dataset?.id}
                    class:rowDefault={selected ? item.id === dataset?.id : i === 0}
                    aria-label={[item.key, item.name, item.source, spatialInfo(item).grid, coverage.short + lead].join(' · ')}
                    title={coverage.detail} onclick={() => onchoose(item, option.filter)}>
                    <span class="period"><span>{coverage.short}</span>
                      {#if coverage.lead}<span class="lead">+{coverage.lead}</span>{/if}
                    </span>
                    <span class="service">{item.tag}</span>
                  </button>
                {/each}
              </div>
            </div>
          {:else}
            <div class="empty">No datasets match your search.
              <button class="link" onclick={showSelected}>Clear search and filters</button>
            </div>
          {/each}
        </div>
      </div>
    </div>
    <div class="foot">
      <span>Dates vary by field. + shows the maximum forecast lead. HPFX spans 0–40 m.</span>
      {#if dataset}<button class="link" onclick={showSelected}>Show selected</button>{/if}
    </div>
  </div>
</section>

<div class="selection" id="selection" tabindex="-1" aria-label="Data source" role="status">
  {#if dataset}
    <b>{dataset.key}</b><span class="name">{dataset.name}</span>
    <span class="meta">{spatialInfo(dataset).grid}<strong>{dataset.source}</strong></span>
  {/if}
</div>

<style>
  .title, .filters, .heading, .foot, .period {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
  }
  h2 { font-size: 27px; letter-spacing: -.9px; }
  .link { color: var(--teal); font-size: 13.5px; font-weight: 700; letter-spacing: -.12px; white-space: nowrap; }
  .skip:not(:focus) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .selection {
    display: flex; align-items: baseline; flex-wrap: wrap; gap: 4px 15px;
    margin-top: 18px; font-size: 15px; overflow-wrap: anywhere;
  }
  .selection b { font: 800 18px Manrope, sans-serif; letter-spacing: -.4px; }
  .meta { margin-left: auto; color: var(--muted); font-size: 14px; }
  .meta strong { margin-left: 14px; color: var(--teal); }
  .catalogue * { min-width: 0; }
  .catalogue button:hover { filter: none; }
  input:focus {
    outline: 0; border-color: var(--teal); box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--teal) 11%, transparent);
  }
  .catalogue {
    --secondary: var(--ui-text-secondary, #4d636a);
    container-type: inline-size; margin-top: 15px;
    background: var(--panel); border: 1px solid var(--ui-border, #c4d4d7); border-radius: 10px;
    overflow: hidden;
  }
  .filters { padding: 12px 16px 10px; gap: 20px; flex: none; }
  .facets, .facets label { display: flex; align-items: center; gap: 8px; }
  .facets {
    gap: 20px; padding: 0 16px 10px; color: var(--secondary); font-size: 13px;
    border-bottom: 1px solid var(--border);
  }
  .facets label { font-weight: 600; white-space: nowrap; }
  .facets span { margin-left: auto; font-size: 12px; color: var(--muted); text-wrap: balance; }
  .facets select {
    padding: 0 7px; height: 34px; border-radius: 6px; font-weight: 500;
    background: var(--panel); border: 1px solid var(--ui-border-strong, #c7d5d9);
  }
  .facets select:disabled { color: var(--muted); background: var(--soft); cursor: default; }
  input {
    flex: 1; height: 42px; background: var(--panel); border: 1px solid var(--ui-border-strong, #c7d5d9);
    border-radius: 6px; padding: 0 14px; font-size: 14.5px; font-weight: 450;
  }
  input::placeholder { color: var(--muted); }
  .providers {
    display: flex; gap: 2px; background: var(--soft); border: 1px solid var(--border);
    border-radius: 7px; padding: 3px; flex-shrink: 0;
  }
  .providers button {
    color: var(--secondary); padding: 0 13px; height: 34px; font-weight: 600; white-space: nowrap;
    font-size: 14px; letter-spacing: -.1px; border-radius: 5px;
  }
  .providers [aria-pressed=true] { background: var(--panel); box-shadow: 0 1px 4px #0c373a2b; font-weight: 700; }
  .providers button:hover, .providers [aria-pressed=true] { color: var(--teal); }
  .browse {
    display: grid; grid-template-columns: 225px minmax(0, 1fr); min-height: 0;
    height: clamp(285px, 35dvh, 435px);
  }
  .categories, .list {
    overflow: auto; scrollbar-width: thin;
    scrollbar-color: var(--ui-border-strong, #b2c6c8) transparent;
  }
  .categories {
    position: relative; display: flex; flex-direction: column; gap: 2px; padding: 12px 9px 8px;
    border-right: 1px solid var(--border); background: var(--ui-surface-soft, #f6f9f9);
  }
  .caption { font-size: 11.5px; font-weight: 700; text-transform: uppercase; color: var(--muted); letter-spacing: 1px; }
  .categories .caption { padding-left: 12px; margin-bottom: 8px; }
  .categories button {
    flex: none; justify-content: space-between; height: 31px; border-radius: 5px; padding: 0 12px;
    color: var(--ui-text-secondary, #344e54); font-size: 14px; font-weight: 500; white-space: nowrap;
  }
  .categories span { font-size: 12.5px; color: var(--muted); font-variant-numeric: tabular-nums; }
  .categories button:first-of-type { margin-bottom: 7px; position: relative; }
  .categories button:first-of-type::after {
    content: ''; position: absolute; bottom: -5px; left: 10px; right: 10px; height: 1px; background: var(--border);
  }
  .categories button:hover { background: var(--ui-surface-raised, #e8f1f2); }
  .categories [aria-pressed=true] { background: var(--ui-selected, #dcefed); color: var(--teal); font-weight: 700; }
  .categories [aria-pressed=true] span { color: inherit; }
  .results { display: flex; flex-direction: column; min-height: 0; }
  .heading { margin: 12px 22px 9px; }
  .heading strong { font: 800 17px Manrope, sans-serif; letter-spacing: -.3px; }
  .heading span { font-size: 13px; color: var(--muted); white-space: nowrap; flex-shrink: 0; }
  .columns, .result {
    --service: 94px; --spacing: 12px;
    display: grid; grid-template-columns: minmax(0,1fr) 87px 204px var(--service);
    gap: var(--spacing); align-items: center;
  }
  .columns { padding: 4px 22px 9px; border-bottom: 1px solid var(--border); }
  .columns span:last-child { text-align: center; }
  .list { flex: 1; position: relative; padding: 0 10px 3px; }
  .subtitle {
    position: sticky; z-index: 2; top: 0; margin: 0 -10px; padding: 7px 22px;
    font-size: 12px; font-weight: 700; background: var(--soft); color: var(--secondary);
  }
  .result {
    position: relative; padding: 0 12px; border-bottom: 1px solid var(--ui-border, #e6eced);
    font-size: 13.5px; font-weight: 450; line-height: 1.3; color: var(--secondary); overflow-wrap: anywhere;
  }
  .result:hover { background: var(--soft); }
  .result.selected {
    background: var(--ui-selected, #eff9f8); border-radius: 6px;
    box-shadow: inset 3px 0 var(--teal); border-color: transparent;
  }
  .label { padding: 9px 0; }
  .label b { display: block; font-size: 15px; letter-spacing: -.18px; color: var(--ui-text-primary, #1b353d); margin-bottom: 2px; }
  .selected b { color: var(--teal); }
  .grid { font-size: 13px; }
  .options { grid-column: 3 / -1; display: grid; gap: 3px; padding: 7px 0; }
  .options button {
    display: grid; grid-template-columns: minmax(0,1fr) var(--service); gap: var(--spacing);
    min-height: 31px; text-align: left; border-radius: 5px; scroll-margin: 40px;
  }
  /* Clicking elsewhere in the row selects its current source or its first one. */
  .rowDefault::before { content: ''; position: absolute; inset: 0; }
  .options button:not(.rowDefault) { position: relative; z-index: 1; }
  .period { gap: 4px; color: var(--ui-text-secondary, #314e56); font-variant-numeric: tabular-nums; }
  .lead { font-size: 12.5px; color: var(--ui-text-secondary, #236267); font-weight: 600; white-space: nowrap; flex-shrink: 0; }
  .service {
    display: grid; place-items: center; height: 30px; font-size: 13px; font-weight: 600; white-space: nowrap;
    border: 1px solid var(--ui-border-strong, #cbd9dc); color: var(--ui-text-secondary, #34555b);
    background: var(--panel); border-radius: 5px;
  }
  button:is(:hover,:focus-visible) .service { border-color: var(--teal); color: var(--teal); }
  button:is(:hover,:focus-visible) .period { color: var(--teal); }
  .options [aria-pressed=true] .service { background: var(--action); border-color: var(--action); color: white; }
  .empty { display: grid; gap: 10px; text-align: center; padding: 38px 0; }
  .foot { padding: 6px 21px; border-top: 1px solid var(--border); font-size: 13px; color: var(--muted); min-height: 39px; flex: none; }
  .foot .link { flex-shrink: 0; min-height: 28px; }

  @container (max-width: 880px) {
    .browse { grid-template-columns: 204px minmax(0,1fr); }
    .providers button { padding: 0 9px; }
    .columns, .result { --service: 84px; --spacing: 9px; grid-template-columns: minmax(0,1fr) 81px 187px var(--service); }
    .result { font-size: 13px; }
    .label b { font-size: 14px; }
    .service, .lead { font-size: 12px; }
  }
  @container (max-width: 798px) {
    .filters { flex-wrap: wrap; gap: 8px; padding: 12px; }
    .facets { gap: 12px; padding: 0 12px 10px; }
    .facets span { display: none; }
    input { flex-basis: 100%; }
    .browse { display: flex; flex-direction: column; height: clamp(315px, 41dvh, 435px); }
    .categories { flex-direction: row; flex: none; padding: 6px 8px; gap: 5px; background: var(--panel); border: 0; }
    .categories .caption, .categories button:first-of-type::after { display: none; }
    .categories button { gap: 6px; padding: 0 9px; height: 32px; font-size: 13px; }
    .categories button:not([aria-pressed=true]) { background: var(--soft); }
    .categories button:first-of-type { margin-bottom: 0; }
    .results { flex: 1; }
    .heading { margin: 9px 13px; }
    .heading strong { font-size: 14px; }
    .heading span, .foot { font-size: 11px; }
    .foot { padding: 6px 12px; }
    .caption { font-size: 10px; letter-spacing: .6px; }
    .columns, .result { --service: 80px; --spacing: 7px; grid-template-columns: minmax(0,1fr) 76px 174px var(--service); }
    .columns { padding: 5px 13px; }
    .result { padding: 0 6px; font-size: 12px; }
    .grid { font-size: 12px; }
    .list { padding: 0 7px; }
    .subtitle { margin: 0 -7px; padding: 7px 13px; }
    .lead { font-size: 11.5px; }
  }
  @container (min-width: 630px) and (max-width: 798px) {
    .filters { flex-wrap: nowrap; }
    input { flex-basis: auto; padding: 0 9px; font-size: 13px; }
    .providers button { font-size: 12px; padding: 0 6px; }
  }
  @container (max-width: 550px) {
    .facets { display: grid; grid-template-columns: 2fr 3fr; gap: 8px; font-size: 12px; }
    .facets label { display: grid; gap: 4px; }
    .facets select { padding: 0 3px; }
    .providers { width: 100%; gap: 0; display: grid; grid-template-columns: 1.27fr .91fr .76fr 1.12fr 1.13fr; }
    .providers button { padding: 0 2px; font-size: 12px; }
    .columns, .result { grid-template-columns: minmax(0,1fr) var(--service); gap: 0 10px; }
    .columns span:nth-child(-n+2) { display: none; }
    .columns span:nth-child(3)::before { content: 'Dataset / '; }
    .label { padding: 8px 0 3px; }
    .label b { display: inline; margin-right: 6px; }
    .grid { text-align: center; }
    .options { grid-column: 1 / -1; gap: 2px; padding: 2px 0 6px; }
    .options button { min-height: 32px; }
    .service { height: 28px; font-size: 11.5px; }
  }
  @container (max-width: 350px) {
    .filters { padding: 8px; }
    .facets { padding: 0 8px 6px; }
    .providers { grid-template-columns: 1.38fr .99fr .76fr 1.2fr 1.2fr; }
    .columns, .result { --service: 74px; }
    .lead, .providers button { font-size: 11px; }
    .result { font-size: 11.5px; }
  }
  @media (max-width: 760px) {
    .title { flex-wrap: wrap; gap: 6px; }
    h2 { font-size: 21px; }
    .link { font-size: 12.5px; }
    .selection { font-size: 13px; gap: 4px 9px; }
    .selection b { font-size: 16px; }
    .meta { font-size: 12px; }
  }
</style>
