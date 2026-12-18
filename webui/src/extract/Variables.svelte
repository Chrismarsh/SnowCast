<script lang="ts">
  import { untrack } from 'svelte';
  import type { Dataset, Field, Preset } from './catalogue';
  import FieldInfo from './FieldInfo.svelte';
  import { matchesField, tokenize } from './picker';

  let { dataset, presets, filter, ids = $bindable(), convert = $bindable(), canConvert }: {
    dataset: Dataset; presets: Preset[]; filter: string; ids: string[]; convert: boolean; canConvert: boolean;
  } = $props();

  const pageSize = 70;
  const format = (n: number) => n.toLocaleString('en-CA');
  const noun = $derived(dataset.api ? 'collections' : dataset.family ? 'products' : 'variables');
  const land = $derived(dataset.vars.filter(v => v.land));
  const selected = $derived(new Set(ids));
  const preset = $derived(presets.find(p => p.ids.length === ids.length && p.ids.every(id => selected.has(id))));
  const convertible = $derived(canConvert && dataset.vars.some(f => selected.has(f.id) &&
    (f.processing === 'energy' || f.processing === 'amount')));

  // The picker passes only the field part of a search, e.g. "wind 40m".
  // Switching dataset or picker search remounts this component.
  type View = 'land' | 'all' | 'selected';
  let query = $state(untrack(() => filter));
  let view = $state<View>(untrack(() => !filter && land.length ? 'land' : 'all'));
  // Climate WCS publishes separate layers for each combination of field,
  // experiment and period. The checklist narrows the layer list only.
  const byExperiment = $derived.by(() => {
    const labels = new Map<string, string>();
    if (dataset.source === 'GeoMet Climate') {
      for (const field of dataset.vars) {
        const label = field.name.split(' · ', 2)[1];
        if (/^(Historical|SSP\d|RCP\d)/.test(label)) labels.set(field.id, label);
      }
    }
    return labels;
  });
  const experiments = $derived([...new Set(byExperiment.values())].sort());
  let visible = $state<string[]>(untrack(() => experiments));
  const filtered = $derived(view === 'all' && visible.length < experiments.length);
  const groups = $derived.by(() => {
    const terms = tokenize(query);
    const result = new Map<string, Field[]>();
    for (const field of view === 'land' ? land : dataset.vars) {
      if (view === 'selected' && !selected.has(field.id)) continue;
      if (filtered && !visible.includes(byExperiment.get(field.id) ?? '')) continue;
      if (terms.length && !matchesField(field, terms)) continue;
      if (!result.has(field.group)) result.set(field.group, []);
      result.get(field.group)!.push(field);
    }
    return [...result];
  });

  function initialGroups() {
    if (query.trim()) return groups.slice(0, 5).map(([name]) => name);
    const active = groups.filter(([, fields]) => fields.some(f => selected.has(f.id)));
    return (active.length ? active : groups.slice(0, 1)).map(([name]) => name);
  }

  let list: HTMLDivElement;
  let info: FieldInfo;
  let open = $state(untrack(initialGroups));
  let limits = $state<Record<string, number>>({});
  function show(next: View, search = '') {
    query = search;
    view = next;
    limits = {};
    open = initialGroups();
    list.scrollTop = 0;
  }

  function usePreset(id: string) {
    const option = presets.find(p => p.id === id);
    if (!option) return;
    ids = [...option.ids];
    show(land.length ? 'land' : 'all');
  }

  // A bulk action on a large catalogue should never silently add thousands
  // of hidden fields. Restrict it to rows in the expanded, loaded pages.
  const scope = $derived(view === 'land' ? land : dataset.vars);
  const all = $derived(view !== 'selected' && !query.trim() && !filtered && scope.length <= pageSize);
  const bulk = $derived(all ? scope : groups.flatMap(([name, fields]) =>
    open.includes(name) ? fields.slice(0, limits[name] ?? pageSize) : []));
  const clear = $derived(ids.length > 0 && !(all && ids.length < scope.length &&
    (dataset.provider === 'SnowCast' || dataset.provider === 'Datamart')));
</script>

<section class="fields" aria-label={dataset.key + ' ' + noun}>
  <div class="heading">
    <h2>{dataset.key} {noun}</h2>
    <div class="counter">
      <span role="status">{format(ids.length)} of {format(dataset.vars.length)} selected</span>
      <button class="link" disabled={!clear && !bulk.length} onclick={() => ids = clear ? [] : bulk.map(f => f.id)}>
        {clear ? 'Clear all' : all ? 'Select all' : 'Select visible'}
      </button>
    </div>
  </div>

  <div class="views" role="group" aria-label="Variable views">
    {#if land.length}
      <button aria-pressed={view === 'land'} onclick={() => show('land')}>Land modelling <span>{format(land.length)}</span></button>
    {/if}
    <button aria-pressed={view === 'all'} onclick={() => show('all')}>All {noun} <span>{format(dataset.vars.length)}</span></button>
    <button aria-pressed={view === 'selected'} onclick={() => show('selected')}>Selected <span>{format(ids.length)}</span></button>
  </div>

  <div class="toolbar" class:presets={presets.length > 0}>
    <input type="search" aria-label={'Filter ' + noun}
      placeholder={'Search ' + noun + (dataset.api || dataset.family ? ' or IDs' : ', heights or IDs')}
      value={query} oninput={e => show(view === 'selected' ? 'selected' : 'all', e.currentTarget.value)}/>
    {#if presets.length}
      <label class="preset">
        <span>Preset</span>
        <select aria-label="Variable preset" value={preset?.id ?? ''} onchange={e => usePreset(e.currentTarget.value)}>
          <option value="" disabled>Custom selection</option>
          {#each presets as p}<option value={p.id}>{p.title}</option>{/each}
        </select>
      </label>
    {/if}
  </div>

  {#if experiments.length && view === 'all'}
    <fieldset>
      <legend>Filter variables by experiment</legend>
      {#each experiments as value}
        <label><input type="checkbox" {value} checked={visible.includes(value)}
          onchange={e => {
            visible = e.currentTarget.checked ? [...visible, value] : visible.filter(v => v !== value);
            show('all', query);
          }}/>{value}</label>
      {/each}
      {#if filtered}
        <button class="link" onclick={() => { visible = experiments; show('all', query); }}>Show all experiments</button>
        {#if ids.some(id => !visible.includes(byExperiment.get(id) ?? ''))}
          <p class="note">Hidden selections are still included. Open Selected to review them.</p>
        {/if}
      {/if}
    </fieldset>
  {/if}
  <div class="groups" bind:this={list}>
    {#each groups as [name, fields] (name)}
      {@const expanded = open.includes(name)}
      {@const count = fields.filter(f => selected.has(f.id)).length}
      {@const limit = limits[name] ?? pageSize}
      <div class:expanded>
        <button class="group" aria-expanded={expanded}
          onclick={() => open = expanded ? open.filter(n => n !== name) : [...open, name]}>
          {name}
          <span>{count ? format(count) + ' / ' : ''}{format(fields.length)}</span>
        </button>
        {#if expanded}
          <div class="options">
            {#each fields.slice(0, limit) as field (field.id)}
              {@const coverage = dataset.coverage.fields?.[field.id]}
              <div class="field">
                <label title={coverage ? field.id + ' · ' + coverage : field.id}>
                  <input type="checkbox" value={field.id} checked={selected.has(field.id)} title={coverage}
                    onchange={e => ids = e.currentTarget.checked ? [...ids, field.id] : ids.filter(id => id !== field.id)}/>
                  <span>{field.name}
                    {#if (dataset.api || query.trim() || field.duplicate) && field.name !== field.id}
                      <small>{field.id}</small>
                    {/if}
                  </span>
                  {#if field.unit}
                    <span class="unit">{canConvert && convert && field.processing === 'energy' ? 'W/m²' : field.unit}</span>
                  {/if}
                </label>
                <button class="info" aria-haspopup="dialog" onclick={() => info.show(field)}>
                  Info<span class="visually-hidden"> about {field.name}{field.duplicate ? ' · ' + field.id : ''}</span>
                </button>
              </div>
            {/each}
          </div>
          {#if fields.length > limit}
            <button class="more link" onclick={() => limits[name] = limit + pageSize}>
              Show {Math.min(pageSize, fields.length - limit)} more
            </button>
          {/if}
        {/if}
      </div>
    {:else}
      <div class="empty">
        <p role="status">{view === 'selected' && !query ? 'No ' + noun + ' selected.' : 'No matches in this view.'}</p>
        <button class="link" onclick={() => { visible = experiments; show('all'); }}>Show all {noun}</button>
      </div>
    {/each}
  </div>

  {#if convertible}
    <div class="convert">
      <label><input type="checkbox" bind:checked={convert}/>Convert accumulations</label>
      <span>{convert ? 'Precipitation per interval and mean radiation flux' : 'Keep cumulative precipitation and radiation totals'}</span>
    </div>
  {/if}
  {#if dataset.note}<p class="note">{dataset.note}</p>{/if}
</section>

<FieldInfo bind:this={info} {dataset} convert={canConvert && convert}/>

<style>
  .fields { container-type: inline-size; border-top: 1px solid var(--border); padding-top: 22px; }
  fieldset { display: flex; flex-wrap: wrap; align-items: center; min-width: 0; gap: 4px 16px; border: 0; padding: 0; margin: 0 0 14px; font-size: 13px; }
  legend { padding: 0; font-weight: 650; }
  fieldset label { display: flex; align-items: center; gap: 6px; min-height: 32px; cursor: pointer; }
  fieldset input { width: 16px; height: 16px; margin: 0; accent-color: var(--teal); }
  fieldset .note { margin: 0; flex-basis: 100%; }
  .heading, .counter, .views, .preset, .options label, .convert, .convert label { display: flex; align-items: center; }
  .heading { justify-content: space-between; flex-wrap: wrap; gap: 8px; }
  h2 { font-size: 23px; letter-spacing: -.75px; overflow-wrap: anywhere; }
  .counter { color: var(--muted); font-size: 14px; font-weight: 500; gap: 18px; }
  .counter button { border-left: 1px solid var(--border); padding-left: 18px; }
  .link { font-size: 13.5px; font-weight: 700; }
  .views { margin-top: 10px; gap: 30px; overflow: auto; border-bottom: 1px solid var(--border); }
  .views button { color: var(--muted); font-size: 14px; font-weight: 600; height: 46px;
    padding: 0 1px; border-bottom: 3px solid transparent; white-space: nowrap; }
  .views span { padding: 2px 6px; border-radius: 5px; font-size: 12px; background: var(--soft); }
  .views button[aria-pressed=true] { color: var(--teal); font-weight: 700; border-color: var(--teal); }
  .views button[aria-pressed=true] span, .group:hover { background: var(--ui-selected, #e4f3f2); }
  .toolbar { display: grid; gap: 14px; margin: 19px 0; }
  .presets { grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr); }
  input::placeholder { color: var(--muted); opacity: 1; }
  input[type=search], .preset {
    background: var(--panel); min-width: 0; padding: 0 12px; border-radius: 6px;
    border: 1px solid var(--ui-border-strong, #c7d5d9); height: 43px; font-size: 14.5px; font-weight: 500;
  }
  .preset span { color: var(--muted); padding-right: 12px; border-right: 1px solid var(--border); margin-right: 13px; }
  select { flex: 1; min-width: 0; height: 100%; background: var(--panel); font-weight: 600; border: 0; text-overflow: ellipsis; }
  .groups, .options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .groups { gap: 11px 15px; align-items: start; overflow: auto; scrollbar-width: thin; max-height: max(452px, 100dvh - 564px); }
  .expanded, .empty { grid-column: 1 / -1; }
  .group, .views button, select { outline-offset: -3px; }
  .group { width: 100%; justify-content: start; gap: 15px; border-radius: 6px; padding: 8px 14px; background: var(--soft);
    font-size: 14.5px; font-weight: 700; min-height: 44px; text-align: left; overflow-wrap: anywhere; }
  .group::before { content: ''; width: 7px; height: 7px; flex-shrink: 0; color: var(--muted);
    border-right: 1.6px solid; border-bottom: 1.6px solid; transform: rotate(-45deg); }
  .expanded .group::before { transform: rotate(45deg); margin-bottom: 3px; }
  .group span { margin-left: auto; font-weight: 500; font-size: 13px; color: var(--muted); white-space: nowrap; }
  .expanded .group span { color: var(--teal); font-weight: 650; }
  .options { padding: 6px 10px 3px 15px; column-gap: 32px; }
  .field { display: flex; align-items: center; gap: 9px; }
  .field label { flex: 1; min-width: 0; }
  .info { color: var(--teal); font-size: 12.5px; font-weight: 600; min-width: 40px; min-height: 36px; border-radius: 5px; }
  .info:hover, .info:focus-visible { background: var(--soft); text-decoration: underline; }
  .visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
  .options label, .convert label { cursor: pointer; gap: 11px; }
  .options label { min-height: 44px; font-size: 14.7px; line-height: 1.32; font-weight: 450; overflow-wrap: anywhere; padding: 7px 0; }
  .options label:hover { color: var(--teal); }
  .options input { width: 17px; height: 17px; flex-shrink: 0; margin: 0; accent-color: var(--teal); cursor: pointer; }
  .unit, .convert, small { color: var(--muted); font-size: 13.5px; }
  .unit { margin-left: auto; max-width: 25%; }
  small { display: block; padding-top: 2px; font-size: 11px; }
  .empty { text-align: center; padding: 36px 12px; }
  .empty p { font-size: 15px; }
  .more, .empty button { display: block; margin: 10px auto 15px; }
  .convert { margin-top: 26px; gap: 11px; flex-wrap: wrap; }
  .convert label { color: var(--ui-text-primary, #172f36); font-weight: 650; font-size: 14.5px; }
  .convert input { appearance: none; margin: 0; border-radius: 20px; width: 34px; height: 20px;
    cursor: pointer; padding: 3px; background: var(--muted); }
  .convert input:checked { background: var(--action); }
  .convert input::before { content: ''; display: block; background: white; width: 14px; height: 14px; border-radius: 50%; }
  .convert input:checked::before { margin-left: auto; }
  .note { font-size: 13px; margin-top: 18px; }
  @container (max-width: 700px) {
    .info { min-width: 44px; min-height: 44px; }
    .groups, .options, .toolbar { grid-template-columns: minmax(0,1fr); }
    .options { padding: 4px 8px; }
    .toolbar { gap: 9px; margin: 15px 0; }
    .counter { gap: 10px; font-size: 12px; }
    .counter button { padding-left: 10px; }
    .link, .views button { font-size: 12.5px; }
    .views { gap: 18px; }
    h2 { font-size: 19px; }
  }
  @container (max-width: 390px) {
    .views { justify-content: space-between; gap: 6px; }
    .views button { flex-direction: column; gap: 3px; font-size: 11.5px; min-height: 52px; }
    .preset { padding: 0 7px; font-size: 13px; }
    .preset span { padding-right: 7px; margin-right: 6px; }
  }
</style>
