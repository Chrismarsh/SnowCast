<script lang="ts">
  import { onDestroy } from 'svelte';
  import type { ObservationDataset } from '../lib/observations';
  import { loadStation, nearbyStations, parseIndex, type SnowStation, type SnowVariable, type StationData, type StationIndex } from '../lib/stations';
  export let dataset: ObservationDataset;
  export let origin: SnowStation;
  export let variable: SnowVariable;
  export let comparison: { station: SnowStation; data: StationData; distance: number } | null = null;
  let enabled = false;
  let index: StationIndex | null = null;
  let loading = false;
  let error = '';
  let selected = '';
  let loaded = '';
  let controller: AbortController | undefined;
  $: candidates = index ? nearbyStations(index.stations, origin, variable, index.nearby_km ?? 100) : [];
  $: if (!candidates.some(c => c.station.id === selected)) selected = candidates[0]?.station.id || '';
  $: chosen = candidates.find(c => c.station.id === selected);
  $: if (enabled && !index && !loading && !error) readIndex();
  $: if (enabled && chosen && chosen.station.id !== loaded) read(chosen);
  $: if (!enabled || !chosen) { comparison = null; loaded = ''; }

  async function readIndex() {
    controller?.abort(); controller = new AbortController();
    const pending = controller;
    loading = true; error = '';
    try {
      const response = await fetch(dataset.index, { signal: AbortSignal.any([pending.signal, AbortSignal.timeout(20000)]) });
      if (!response.ok) throw new Error(`Real-time station index returned HTTP ${response.status}`);
      const result = parseIndex(await response.json());
      if (!pending.signal.aborted) index = result;
    } catch (e) { if (!pending.signal.aborted) error = e instanceof Error ? e.message : 'Could not load real-time stations'; }
    finally { if (!pending.signal.aborted) loading = false; }
  }
  async function read(next: { station: SnowStation; distance: number }) {
    controller?.abort(); controller = new AbortController();
    const pending = controller;
    loaded = next.station.id; loading = true; comparison = null; error = '';
    try {
      const data = await loadStation(next.station, pending.signal, dataset.index);
      if (!pending.signal.aborted && enabled) comparison = { ...next, data };
    } catch (e) { if (!pending.signal.aborted) error = e instanceof Error ? e.message : 'Could not load real-time observations'; }
    finally { if (!pending.signal.aborted) loading = false; }
  }
  function toggle(value: boolean) {
    enabled = value;
    if (!value) { controller?.abort(); loading = false; loaded = ''; error = ''; comparison = null; }
  }
  onDestroy(() => controller?.abort());
</script>

<div class="realtime-comparison">
  <label class="realtime-toggle"><input type="checkbox" checked={enabled} onchange={e => toggle(e.currentTarget.checked)}/>Show real-time observations</label>
  {#if enabled}
    {#if candidates.length}<label class="realtime-select">Real-time station<select aria-label="Real-time comparison station" bind:value={selected}>{#each candidates as candidate}<option value={candidate.station.id}>{candidate.station.name} · {candidate.distance.toFixed(1)} km</option>{/each}</select></label>{/if}
    {#if error}<p role="status">{error} <button class="text-button" onclick={() => { error = ''; if (chosen) read(chosen); else readIndex(); }}>Retry real-time observations</button></p>
    {:else if loading}<p role="status">Loading real-time observations…</p>
    {:else if index && !candidates.length}<p>No real-time {variable === 'swe' ? 'SWE' : 'snow depth'} readings within {index.nearby_km ?? 100} km.</p>{/if}
    {#if comparison}<p>{comparison.station.name} is {comparison.distance.toFixed(1)} km from {origin.name}. SnowCast values remain at {origin.name}. Real-time points show the latest available snow season.</p>{/if}
  {/if}
</div>

<style>
  .realtime-comparison{border:1px solid var(--ui-border);border-radius:6px;padding:10px;margin:14px 0;font-size:11px}.realtime-toggle{display:flex;align-items:center;gap:8px;cursor:pointer}.realtime-toggle input{accent-color:#a46ae0}.realtime-select{display:flex;flex-direction:column;gap:5px;margin-top:10px;font-size:10px}.realtime-select select{width:100%;max-width:100%;font-size:11px;padding:7px}.realtime-comparison p{font-size:10px;line-height:1.65;color:var(--ui-text-muted);margin:9px 0 0}
</style>
