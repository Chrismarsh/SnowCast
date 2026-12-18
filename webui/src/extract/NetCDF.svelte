<script lang="ts">
  import { onDestroy, tick } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import { fetchFile, JobUnavailable, requestJob, type Job } from './netcdf';
  import type { Result } from './selection';

  let { result, direct, filename }: { result: Result; direct: boolean; filename: string } = $props();
  const reasonId = $props.id();
  const plan = $derived(result.plan);
  const reason = $derived.by(() => {
    if (result.error) return result.error;
    if (!plan) return result.code
      ? 'Direct NetCDF download is unavailable for this selection. Use Python or R below.'
      : 'Direct NetCDF download is unavailable for this selection.';
    if (plan.reason) return plan.reason + ' Reduce the selection or use Python or R below.';
    if (!direct) return 'The NetCDF service is unavailable. Use Python or R below.';
  });
  let job = $state<Job>();
  let busy = $state(false);
  let error = $state('');
  let href = $state('');
  let link = $state<HTMLAnchorElement>();
  let timer: ReturnType<typeof setTimeout>;
  const controller = new AbortController();

  // A new selection remounts this component. Stop polling and never trigger a
  // download for a box, variable or time range that the user has since changed.
  onDestroy(() => {
    controller.abort();
    clearTimeout(timer);
    if (href) URL.revokeObjectURL(href);
  });

  async function submitOrPoll() {
    if (!plan || reason) return;
    busy = true;
    error = '';
    try {
      // Retry interrupted polls and transfers against the existing job.
      const current = await requestJob(controller.signal, plan.body, job?.id);
      if (controller.signal.aborted) return;
      job = current;
      if (job.state !== 'ready') {
        timer = setTimeout(submitOrPoll, 1500);
        return;
      }
      const file = await fetchFile(current.id, controller.signal);
      if (controller.signal.aborted) return;
      href = URL.createObjectURL(file);
      busy = false;
      await tick();
      if (controller.signal.aborted) return;
      link?.click();
      timer = setTimeout(() => {
        URL.revokeObjectURL(href);
        href = '';
        job = undefined;
      }, 15 * 60_000);
    } catch (e) {
      if (controller.signal.aborted) return;
      busy = false;
      if (e instanceof JobUnavailable) job = undefined;
      error = e instanceof Error ? e.message : 'Download service unavailable.';
    }
  }
</script>

<section class="netcdf" aria-label="Direct download" tabindex="-1">
  <h2>Your download</h2>
  {#if plan}
    <p class="estimate">
      {plan.variables} {plan.variables === 1 ? 'variable' : 'variables'} ·
      {plan.times} {plan.times === 1 ? 'time step' : 'time steps'}
      {#if plan.size}
        {@const size = plan.bytes / 1024 ** 2}
        <br/>{plan.size[0]} × {plan.size[1]} cells · {size < 0.1 ? '<0.1' : size.toFixed(1)} MiB uncompressed
      {/if}
    </p>
  {/if}
  {#if busy}
    <div role="status">
      <div class="row">
        <h2>{job?.state === 'ready' ? 'Transferring NetCDF' : 'Preparing NetCDF'}</h2>
        {#if job?.state === 'queued'}
          <span>Queued{job.position ? ' · Position ' + job.position : ''}</span>
        {:else if job?.state === 'running'}
          <span>{job.done} of {job.total}</span>
        {:else if !job}
          <span>Submitting…</span>
        {/if}
      </div>
      <progress aria-label="Export progress" max={job?.total || 1}
        value={job?.state === 'running' ? job.done : undefined}></progress>
      <p>Keep this selection open to download automatically.</p>
    </div>
  {:else if href}
    <a class="primary" {href} download={filename} bind:this={link}>
      <Icon name="download" size={17}/> Download NetCDF again
    </a>
    <p role="status">Your file is ready. This link lasts 15 minutes.</p>
  {:else}
    <button class="primary" disabled={!!reason} aria-describedby={reason ? reasonId : undefined} onclick={submitOrPoll}>
      <Icon name="download" size={17}/> {job ? 'Retry download' : 'Download NetCDF'}
    </button>
    {#if error}
      <p class="warning" role="alert">{error}</p>
    {:else if reason}
      <p id={reasonId} role="status" class:warning={!!result.error}>{reason}</p>
    {/if}
  {/if}
</section>

<style>
  .estimate { margin: 9px 0 14px; font-size: 13px; }
  h2 + .primary { margin-top: 14px; }
  .primary { width: 100%; min-height: 44px; border-radius: 7px; font-size: 14px; font-weight: 650; }
  button:disabled {
    opacity: 1; color: var(--muted); background: var(--soft); border: 1px solid var(--border); cursor: not-allowed;
  }
  .warning { margin-top: 9px; }
  progress { width: 100%; height: 8px; margin-top: 10px; accent-color: var(--teal); }
</style>
