<script lang="ts">
  import { tick } from 'svelte';
  import type { Dataset, Field } from './catalogue';
  import { fieldMeaning } from './fieldGuide';
  import { collection } from './ogc';

  let { dataset, convert }: { dataset: Dataset; convert: boolean } = $props();
  const title = $props.id();
  let dialog: HTMLDialogElement;
  let current = $state.raw<Field>();

  // One dialog for the whole list. Reading metadata never changes the download
  // selection or starts a request to a data service.
  export async function show(field: Field) {
    current = field;
    await tick();
    dialog.showModal();
  }

  function coverageLink(field: Field) {
    const url = new URL(dataset.url);
    url.searchParams.set('REQUEST', 'DescribeCoverage');
    url.searchParams.set('COVERAGEID', field.id);
    return url.href;
  }
</script>

<dialog bind:this={dialog} aria-labelledby={title} onclose={() => current = undefined}>
  {#if current}
    {@const field = current}
    {@const meaning = fieldMeaning(dataset, field)}
    {@const dates = dataset.coverage.fields?.[field.id]}
    <div class="row">
      <span>{dataset.source}{dataset.kind ? ' · ' + dataset.kind : ''}</span>
      <button class="link" onclick={() => dialog.close()}>Close</button>
    </div>
    <h2 id={title}>{field.name}</h2>
    <p>{meaning ?? dataset.note ?? dataset.description}</p>
    {#if field.processing === 'energy'}
      <p>{convert
        ? 'The source accumulates energy in J/m² from the start of the forecast. The download converts each interval to a mean flux in W/m².'
        : 'The download keeps the energy accumulated since the start of the forecast.'}</p>
    {:else if field.processing === 'amount'}
      <p>{convert
        ? 'SnowCast subtracts successive forecast totals to give the amount in each time interval.'
        : 'The download keeps the total accumulated since the start of the forecast.'}</p>
    {/if}
    <dl>
      <dt>Dataset</dt><dd>{dataset.key} · {dataset.name}</dd>
      {#if field.level && !dataset.family}<dt>Level</dt><dd>{field.level}</dd>{/if}
      {#if field.unit}
        <dt>Download units</dt><dd>{convert && field.processing === 'energy' ? 'W/m²' : field.unit}</dd>
      {/if}
      {#if dates}<dt>Coverage</dt><dd>{dates}</dd>{/if}
      <dt>{dataset.api ? 'Collection ID' : 'Source ID'}</dt><dd><code>{field.id}</code></dd>
      {#if field.shortName}<dt>NetCDF name</dt><dd><code>{field.shortName}</code></dd>{/if}
    </dl>
    <footer>
      <a href={dataset.documentation} target="_blank" rel="noreferrer">Dataset documentation</a>
      {#if dataset.api}
        <a href={collection(field.id) + '?f=html'} target="_blank" rel="noreferrer">Collection details</a>
      {:else if dataset.kind === 'WCS'}
        <a href={coverageLink(field)} target="_blank" rel="noreferrer">Grid metadata (XML)</a>
      {:else if dataset.provider === 'Datamart'}
        <a href={dataset.url} target="_blank" rel="noreferrer">GRIB2 documentation</a>
      {:else if dataset.provider === 'HPFX'}
        <a href={dataset.url} target="_blank" rel="noreferrer">Archive folder</a>
      {/if}
    </footer>
  {/if}
</dialog>

<style>
  dialog { overflow-wrap: anywhere; }
  .row { color: var(--muted); }
  .row span { font-size: 13px; font-weight: 600; }
  .link, a { font-size: 13px; min-height: 32px; }
  h2 { display: block; margin-top: 8px; font-size: 21px; letter-spacing: -.45px; }
  p { color: var(--ui-text-secondary, #43595f); margin-top: 10px; }
  dl { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 10px 18px; margin: 18px 0 12px;
    padding: 16px 0; border-block: 1px solid var(--border); font-size: 13px; line-height: 1.5; }
  dt { color: var(--muted); }
  dd { margin: 0; font-weight: 550; }
  code { font: 12px/1.5 ui-monospace, monospace; user-select: all; }
  footer { display: flex; flex-wrap: wrap; gap: 0 22px; }
  a:hover { text-decoration: underline; }
  @media (max-width: 420px) {
    .link, a { min-height: 40px; }
    dl { column-gap: 12px; }
    h2 { font-size: 18px; }
  }
</style>
