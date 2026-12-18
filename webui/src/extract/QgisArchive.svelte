<script lang="ts">
  import type { Snippet } from 'svelte';
  import type { Dataset } from './catalogue';
  import type { Listing } from './hpfx';
  import { hrdpsDates } from './hrdps';
  import type { Download } from './ogc';
  import { archiveFiles, archiveNames, datamartFile } from './qgisFiles';

  let { dataset, ids, start, end, listing, message, renderFile }: {
    dataset: Dataset; ids: string[]; start: string; end: string; listing?: Listing; message?: string;
    renderFile: Snippet<[Download]>;
  } = $props();

  const dates = hrdpsDates(new Date());
  const fields = $derived(dataset.vars.filter(v => ids.includes(v.id)));
  let field = $derived(fields[0]?.id);
  let day = $derived(end);
  let hour = $state(23);
  const datamart = $derived(dataset.provider === 'Datamart' && day >= start && day <= end
    && day >= dates.min && day <= dates.max && datamartFile(field, day, hour));

  let folder = $state(0);
  let lead = $derived(listing?.leads[0] ?? '');
  const directory = $derived(listing && listing.folders[folder] + (lead ? lead + '/' : ''));
  let refresh = $state(0);
  let response = $state.raw<{ directory: string; names?: string[]; error?: string }>();
  const current = $derived(response?.directory === directory ? response : undefined);
  const matches = $derived(listing && directory && current?.names
    ? archiveFiles(listing, folder, directory, current.names) : []);
  let query = $state('');
  const files = $derived(matches.filter(file => file.name.toLowerCase().includes(query.trim().toLowerCase())));
  let selected = $derived(files[0]?.url ?? '');
  const file = $derived(files.find(item => item.url === selected));

  $effect(() => {
    const path = directory;
    void refresh;
    if (!path) return;
    const controller = new AbortController();
    response = undefined;
    query = '';
    const timer = setTimeout(async () => {
      try {
        const names = await archiveNames(path, controller.signal);
        if (!controller.signal.aborted) response = { directory: path, names };
      } catch (e) {
        if (!controller.signal.aborted) response = { directory: path, error: e instanceof Error && e.name === 'Error'
          ? e.message : 'Unable to read the HPFX listing. Open the directory or try again.' };
      }
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  });
</script>

{#if dataset.provider === 'Datamart'}
  <h3>Datamart · Hourly HRDPS grid</h3>
  {#if fields.length && start && start <= end && start >= dates.min && end <= dates.max}
    <label>Variable
      <select class="picker" bind:value={field}>
        {#each fields as f}<option value={f.id}>{f.name}</option>{/each}
      </select>
    </label>
    <div class="date-inputs">
      <label>Valid date<input type="date" min={start} max={end} bind:value={day}/></label>
      <label>Hour (UTC)
        <select class="picker" bind:value={hour}>
          {#each Array(24) as _, i}<option value={i}>{String(i).padStart(2, '0')}:00</option>{/each}
        </select>
      </label>
    </div>
    {#if datamart}
      {@render renderFile(datamart)}
    {:else}
      <p>Choose a date inside the selected range.</p>
    {/if}
  {:else}
    <p>Select a field and valid dates within the Datamart archive.</p>
  {/if}
{:else}
  <h3>HPFX · Archived file</h3>
  {#if message}
    <p>{message}</p>
  {:else if listing && directory}
    {#if listing.folders.length > 1}
      <label>Archive directory
        <select class="picker" bind:value={folder}>
          {#each listing.folders as path, i}
            <option value={i}>{new URL(path).pathname.slice(1).replace('WXO-DD/', '')}</option>
          {/each}
        </select>
      </label>
    {/if}
    {#if listing.leads.length > 1}
      <label>Forecast lead
        <select class="picker" bind:value={lead}>
          {#each listing.leads as step}<option value={step}>+{Number(step)} h</option>{/each}
        </select>
      </label>
    {/if}
    {#if !current}
      <p role="status">Checking available files…</p>
    {:else if matches.length}
      {#if matches.length > 10}
        <label>Filter filenames
          <input type="search" class="picker" placeholder="Variable, date or percentile" bind:value={query}/>
        </label>
      {/if}
      {#if files.length > 1}
        <label>Matching file ({files.length})
          <select class="picker" bind:value={selected}>
            {#each files as item}<option value={item.url}>{item.name}</option>{/each}
          </select>
        </label>
      {/if}
      {#if file}
        <p class="filename">{file.name}</p>
        {@render renderFile(file)}
      {:else}
        <p role="status">No filenames match this filter.</p>
      {/if}
    {:else}
      <p role="status">{current.error ?? 'No matching files in this directory. Try another field or time.'}
        <button class="link" onclick={() => refresh++}>Retry</button>
      </p>
    {/if}
    <p><a href={directory} target="_blank" rel="noreferrer">Open HPFX directory</a></p>
  {/if}
{/if}

<style>
  .filename { font-family: ui-monospace, monospace; overflow-wrap: anywhere; }
</style>
