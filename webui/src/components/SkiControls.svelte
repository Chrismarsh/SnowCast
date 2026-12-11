<script lang="ts">
  import type { SkiStatus } from '../lib/ski';
  import { timeLabel } from '../lib/data';
  export let enabled: boolean;
  export let opacity: number;
  export let status: SkiStatus;
  export let download: string;
  export let onchange: (enabled: boolean, opacity: number) => void;
  export let onrefresh: () => void;
</script>
<section class="ski-controls" aria-label="Ski runs and lifts settings">
  <label class="toggle"><input type="checkbox" checked={enabled} onchange={e => onchange(e.currentTarget.checked, opacity)}/><strong>Ski runs &amp; lifts</strong></label>
  <p>Resorts, ski trails and lifts from OpenSkiMap.</p>
  {#if enabled}
    {#if status.loading}<p role="status">Loading ski overlay…</p>{/if}
    {#if status.error}<p role="alert">{status.error} {status.retained ? 'Showing the previous data.' : ''}</p>{/if}
    {#if status.sourceUpdated}<p>Source: {timeLabel(status.sourceUpdated)}. Refreshed with site publication.</p>{/if}
    {#if status.count === 0}<p>No mapped ski features in the published project regions.</p>{/if}
    <label class="opacity" for="ski-opacity"><span>Ski overlay opacity</span><span>{Math.round(opacity * 100)}%</span></label>
    <input id="ski-opacity" type="range" min="0" max="1" step="0.05" value={opacity} oninput={e => onchange(enabled, Number(e.currentTarget.value))}/>
    {#if opacity === 0}<p>Ski overlay hidden at 0% opacity.</p>{/if}
    <p>Zoom in for runs and lifts; names appear at closer zooms. Run colours follow regional difficulty conventions. Lifts use dashed purple lines.</p>
    <div class="key" aria-label="Ski overlay legend"><span><i style="background:#16883a"></i>Novice / easy</span><span><i style="background:#2068cd"></i>Intermediate*</span><span><i style="background:#202126"></i>Advanced / expert</span><span><i style="background:#e47715"></i>Freeride / extreme</span><span><i class="lift"></i>Lift</span></div>
    <p>*North American colours shown. Europe uses blue for easy and red for intermediate runs; Japan uses red for intermediate runs. Unrated runs are grey. Map clicks still sample SnowCast. This layer does not report live trail or lift openings.</p>
    <button class="text-button" onclick={onrefresh}>Reload ski overlay</button>
    <p><a href="https://www.openskidata.org/" target="_blank" rel="noreferrer">OpenSkiData sources and attribution ↗</a>{#if status.updated} · <a href={download} download>Download displayed data (ODbL)</a>{/if}</p>
  {/if}
</section>
<style>
  .ski-controls{border-top:1px solid var(--border);margin-top:15px;padding-top:14px}
  .toggle{display:flex;align-items:center;gap:8px;font-size:12px;margin:0}.toggle input{accent-color:var(--teal);margin:0}
  .opacity{display:flex;justify-content:space-between;font-size:10px;color:var(--ui-text-secondary,#526b69);margin:12px 0 5px}input[type=range]{width:100%;margin:8px 0}
  p{font-size:11px;line-height:1.5;color:var(--ui-text-muted,#647278);margin:8px 0 0}p[role=alert]{color:var(--ui-error-text,#a45735)}.text-button{font-size:11px;margin-top:12px}
  .key{display:flex;flex-wrap:wrap;gap:7px 12px;font-size:10px;margin-top:10px}.key span{display:flex;gap:5px;align-items:center}.key i{display:inline-block;width:15px;height:3px}.key i.lift{height:0;border-top:3px dashed #ae248d}
</style>
