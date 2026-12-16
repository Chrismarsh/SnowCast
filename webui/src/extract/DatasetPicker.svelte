<script lang="ts">
  import { tick } from 'svelte';
  import type { Dataset } from './catalogue';
  import { allDatasets, allSources, searchDatasets } from './picker';

  let { datasets, dataset, sections, onchoose, onabout }: {
    datasets: Dataset[]; dataset: Dataset | undefined; sections: Record<string, string>;
    onchoose: (dataset: Dataset, filter: string) => void; onabout: () => void;
  } = $props();
  const id = $props.id();
  const sources = [allSources, 'GeoMet', 'HPFX', 'SnowCast', 'Datamart'];
  let anchor: HTMLDivElement;
  let trigger: HTMLButtonElement;
  let menu = $state<HTMLDivElement>()!;
  let search = $state<HTMLInputElement>()!;
  let list = $state<HTMLDivElement>()!;
  let open = $state(false);
  let filter = $state('');
  let source = $state(allSources);
  let category = $state(allDatasets);
  const results = $derived(searchDatasets(datasets, sections, source, filter));
  const active = $derived(results.counts[category] ? category : allDatasets);
  const rows = $derived(results.rows.filter(r => active === allDatasets || r.dataset.cat === active));

  async function show() {
    filter = '';
    source = allSources;
    category = dataset?.cat ?? allDatasets;
    open = true;
    await tick();
    if (!open) return;
    search.focus({ preventScroll: true });
    menu.querySelector('[data-cat][aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const selected = list.querySelector<HTMLElement>('.selected');
    if (selected) list.scrollTop = selected.offsetTop - 70;
    if (getComputedStyle(menu).position !== 'fixed' && menu.getBoundingClientRect().bottom > innerHeight) {
      trigger.scrollIntoView({ block: 'start' });
    }
  }

  function close() {
    open = false;
    trigger.focus({ preventScroll: true });
  }

  function outside(event: Event) {
    if (open && !event.composedPath().includes(anchor)) open = false;
  }

  function shortcuts(event: KeyboardEvent) {
    if (event.isComposing || !anchor.contains(event.target as Node)) return;
    if (!open) {
      if (event.key === 'ArrowDown') { event.preventDefault(); void show(); }
      return;
    }
    if (event.key === 'Escape') { event.preventDefault(); close(); return; }
    const buttons = [...list.querySelectorAll<HTMLButtonElement>('button[data-dataset]')];
    if (event.key === 'Enter' && event.target === search) {
      event.preventDefault();
      buttons[0]?.click();
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const index = buttons.indexOf(event.target as HTMLButtonElement);
      (buttons[index + (event.key === 'ArrowDown' ? 1 : -1)] ?? search).focus();
    }
  }
</script>

<svelte:window onkeydown={shortcuts} onpointerdown={outside} onfocusin={outside}/>

<div class="title">
  <h2>Choose a dataset</h2>
  <button class="link" onclick={onabout}>About the sources</button>
</div>
<div class="anchor" bind:this={anchor}>
  <button class="trigger" bind:this={trigger} aria-label="Data source" aria-haspopup="dialog"
    aria-describedby={dataset && id + '-key ' + id + '-name ' + id + '-source'}
    aria-controls={open ? id : undefined} aria-expanded={open} onclick={() => open ? close() : show()}>
    {#if dataset}
      <b id={id + '-key'}>{dataset.key}</b><span class="name" id={id + '-name'}>{dataset.name}</span>
      <span class="meta" id={id + '-source'}>{dataset.res}<strong>{dataset.source}</strong></span>
    {:else}
      Choose a dataset
    {/if}
    <span class="chevron"></span>
  </button>

  {#if open}
    <div {id} class="catalogue" bind:this={menu} role="dialog" aria-label="Choose a dataset">
      <div class="filters">
        <input type="search" bind:this={search} aria-label="Search datasets, variables or IDs"
          placeholder="Search datasets, variables or IDs" value={filter} oninput={event => {
            filter = event.currentTarget.value;
            category = filter.trim() ? allDatasets : dataset?.cat ?? allDatasets;
            list.scrollTop = 0;
          }}/>
        <div class="providers" role="group" aria-label="Filter by source">
          {#each sources as s}
            <button data-source={s} aria-pressed={source === s}
              onclick={() => { source = s; list.scrollTop = 0; }}>{s}</button>
          {/each}
        </div>
      </div>
      <div class="browse">
        <div class="categories" role="group" aria-label="Category">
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
            <span>Dataset</span><span>Grid</span><span>Temporal coverage</span><span>Source</span>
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
                <span class="grid">{d.res || '—'}</span>
                <div class="options">
                  {#each row.choices as option, i (option.dataset.id)}
                    {@const item = option.dataset}
                    {@const coverage = item.coverage}
                    {@const lead = coverage.lead ? ' · up to ' + coverage.lead + ' ahead' : ''}
                    <button data-dataset={item.id} aria-pressed={item.id === dataset?.id}
                      class:rowDefault={selected ? item.id === dataset?.id : i === 0}
                      aria-label={[item.key, item.name, item.source, item.res, coverage.short + lead].filter(Boolean).join(' · ')}
                      title={coverage.detail} onclick={() => { close(); onchoose(item, option.filter); }}>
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
                <button class="link" onclick={show}>Clear search and filters</button>
              </div>
            {/each}
          </div>
        </div>
      </div>
      <div class="foot">
        <span>Dates vary by field. + shows the maximum forecast lead. HPFX spans 0–40 m.</span>
        <button class="link" onclick={close}>Close</button>
      </div>
    </div>
  {/if}
</div>

<style>
  .title, .filters, .heading, .foot, .period {
    display: flex; align-items: center; justify-content: space-between; gap: 10px;
  }
  h2 { font-size: 27px; letter-spacing: -.9px; }
  .link { color: var(--teal); font-size: 13.5px; font-weight: 700; letter-spacing: -.12px; white-space: nowrap; }
  .anchor { position: relative; margin-top: 19px; }
  .anchor * { min-width: 0; }
  .anchor button:hover { filter: none; }
  .trigger:hover { border-color: var(--teal); }
  .trigger {
    width: 100%; height: 57px; justify-content: start; padding: 0 18px; text-align: left; gap: 16px;
    border: 1px solid var(--ui-border-strong, #b6cbd0); border-radius: 7px; background: var(--panel);
    font-size: 16px; font-weight: 500;
  }
  .trigger[aria-expanded=true], .trigger:focus-visible, input:focus {
    outline: 0; border-color: var(--teal); box-shadow: 0 0 0 2.5px color-mix(in srgb, var(--teal) 11%, transparent);
  }
  .trigger b { font: 800 18px Manrope, sans-serif; letter-spacing: -.4px; flex-shrink: 0; }
  .name {
    padding-left: 16px; border-left: 1px solid var(--border); white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis;
  }
  .meta { flex-shrink: 0; margin-left: auto; color: var(--muted); font-size: 14.5px; white-space: nowrap; }
  .meta strong { margin-left: 14px; color: var(--teal); }
  .chevron {
    width: 9px; height: 9px; border: solid currentColor; border-width: 0 1.8px 1.8px 0;
    transform: rotate(45deg); margin: -4px 2px 0 4px; flex-shrink: 0;
  }
  [aria-expanded=true] .chevron { transform: rotate(-135deg); margin-top: 4px; }
  .catalogue {
    --secondary: var(--ui-text-secondary, #4d636a);
    position: absolute; z-index: 6; top: calc(100% + 8px); left: 0;
    width: max(100%, min(820px, 91vw)); container-type: inline-size;
    background: var(--panel); border: 1px solid var(--ui-border, #c4d4d7); border-radius: 10px;
    box-shadow: 0 10px 34px var(--ui-shadow, #16383b20), 0 2px 6px #1b434811;
    overflow: hidden; display: flex; flex-direction: column; max-height: calc(100dvh - 94px);
  }
  .filters { padding: 17px 20px; border-bottom: 1px solid var(--border); gap: 20px; flex: none; }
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
    height: clamp(340px, calc(100dvh - 416px), 565px);
  }
  .categories, .list {
    overflow: auto; overscroll-behavior: contain; scrollbar-width: thin;
    scrollbar-color: var(--ui-border-strong, #b2c6c8) transparent;
  }
  .categories {
    display: flex; flex-direction: column; gap: 2px; padding: 18px 11px 10px;
    border-right: 1px solid var(--border); background: var(--ui-surface-soft, #f6f9f9);
  }
  .caption { font-size: 11.5px; font-weight: 700; text-transform: uppercase; color: var(--muted); letter-spacing: 1px; }
  .categories .caption { padding-left: 12px; margin-bottom: 8px; }
  .categories button {
    flex: none; justify-content: space-between; height: 34px; border-radius: 5px; padding: 0 12px;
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
  .heading { margin: 17px 22px 13px; }
  .heading strong { font: 800 17px Manrope, sans-serif; letter-spacing: -.3px; }
  .heading span { font-size: 13px; color: var(--muted); white-space: nowrap; flex-shrink: 0; }
  .columns, .result {
    --service: 94px; --spacing: 12px;
    display: grid; grid-template-columns: minmax(0,1fr) 75px 204px var(--service);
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
  .foot { padding: 6px 21px; border-top: 1px solid var(--border); font-size: 13px; color: var(--muted); min-height: 47px; flex: none; }

  @container (max-width: 880px) {
    .browse { grid-template-columns: 204px minmax(0,1fr); }
    .providers button { padding: 0 9px; }
    .columns, .result { --service: 84px; --spacing: 9px; grid-template-columns: minmax(0,1fr) 66px 187px var(--service); }
    .result { font-size: 13px; }
    .label b { font-size: 14px; }
    .service, .lead { font-size: 12px; }
  }
  @container (max-width: 798px) {
    .filters { flex-wrap: wrap; gap: 8px; padding: 12px; }
    input { flex-basis: 100%; }
    .browse { display: flex; flex-direction: column; flex: 1; }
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
    .columns, .result { --service: 80px; --spacing: 7px; grid-template-columns: minmax(0,1fr) 62px 174px var(--service); }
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
    .columns, .result { --service: 74px; }
    .lead, .providers button { font-size: 11px; }
    .result { font-size: 11.5px; }
  }
  @media (max-width: 760px) {
    .title { flex-wrap: wrap; gap: 6px; }
    h2 { font-size: 21px; }
    .link { font-size: 12.5px; }
    .anchor { margin-top: 14px; }
    .trigger { height: auto; min-height: 63px; flex-wrap: wrap; gap: 4px 9px; padding: 10px 36px 10px 13px; position: relative; }
    .trigger b { font-size: 16px; }
    .name { border: 0; padding-left: 0; font-size: 13px; white-space: normal; }
    .meta { font-size: 12px; flex-basis: 100%; }
    .chevron { position: absolute; right: 15px; bottom: 26px; }
  }
  @media (max-width: 880px), (max-height: 540px) {
    .catalogue { position: fixed; inset: 8px; width: auto; max-height: none; }
    .browse { flex: 1; }
    :global(body):has(.catalogue) { overflow: hidden; }
  }
  @media (max-height: 450px) {
    .filters { padding: 4px 8px; gap: 4px; }
    .foot { min-height: 30px; }
    .heading { margin-block: 3px; }
  }
</style>
