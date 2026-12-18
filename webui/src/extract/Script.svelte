<script lang="ts">
  import { onDestroy } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import type { Result, ScriptLanguage } from './selection';
  import NetCDF from './NetCDF.svelte';

  let { result, source, format, direct, language = $bindable() }: {
    result: Result; source: string; format: 'COG' | 'GRIB2' | 'WCS'; direct: boolean; language: ScriptLanguage;
  } = $props();
  let viewer: HTMLDialogElement;
  let expanded = $state(false);
  let copied = $state('');
  let failed = $state('');
  let timer: ReturnType<typeof setTimeout>;
  const python = $derived(language === 'Python');
  const code = $derived((python ? result.code : result.rCode) ?? '');
  const output = $derived(source.toLowerCase() + '.nc');
  const file = $derived(source.toLowerCase() + (python ? '.py' : '.R'));
  const noun = $derived(format === 'WCS' ? 'request' : 'file');

  // Only highlight the preview. Both actions use the exact script text.
  const parts = $derived(code.split(/(#[^\n]*|"(?:\\.|[^"\\])*"|\b(?:from|import|as|with|for|in|if|else|not|raise|True|False|None|function|library|TRUE|FALSE|NULL|return|on\.exit|next)\b|\b\d+(?:\.\d+)?\b)/g));

  async function copy() {
    const current = code;
    try {
      await navigator.clipboard.writeText(current);
      copied = current;
      failed = '';
      clearTimeout(timer);
      timer = setTimeout(() => copied = '', 2000);
    } catch {
      failed = current;
    }
  }
  onDestroy(() => clearTimeout(timer));

  function save() {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([code], { type: python ? 'text/x-python;charset=utf-8' : 'text/plain;charset=utf-8' }));
    a.download = file;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
</script>

{#snippet preview()}
  <div class="row script-options">
    <div class="languages" role="group" aria-label="Script language">
      <button aria-pressed={python} onclick={() => language = 'Python'}>Python</button>
      <button aria-pressed={!python} onclick={() => language = 'R'}>R</button>
    </div>
    <span class="file-count" role="status">{result.count?.toLocaleString('en-CA')} {format} {noun}{result.count === 1 ? '' : 's'}</span>
  </div>
  <p class="script-help">Run <code>{python ? 'python' : 'Rscript'} {file}</code> on your computer to download the selected data as <strong>{output}</strong>.</p>
  <div class="actions">
    <button class="primary" onclick={save}><Icon name="download" size={17}/> Download {language} script</button>
    <button class="secondary" onclick={copy}>
      <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h1"/></svg>
      {copied === code ? 'Copied' : 'Copy code'}
    </button>
  </div>
  {#if failed === code}<p role="status">Clipboard unavailable. Select the code to copy it, or download the script.</p>{/if}
  {#key language}
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (allow keyboard scrolling in both directions) -->
    <pre tabindex="0" aria-label="Generated {language} code"><code>{#each parts as part, i}{#if i % 2}<span class={part[0] === '#' ? 'comment' : part[0] === '"' ? 'string' : /^\d/.test(part) ? 'number' : 'keyword'}>{part}</span>{:else}{part}{/if}{/each}</code></pre>
  {/key}
{/snippet}

{#if direct && result.plan}
  {#key result.plan.body}
    <NetCDF plan={result.plan} filename={output}/>
  {/key}
{/if}

<section class="script" tabindex="-1" aria-label="Data download scripts">
  <div class="row">
    <h2>
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 6-5 6 5 6m12-12 5 6-5 6M15 3l-6 18"/></svg>
      Download data with a script
    </h2>
    {#if code}
      <button class="expand" aria-label="Expand code" title="Expand code" onclick={() => { expanded = true; viewer.showModal(); }}>
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 3h6v6m0-6-7 7M9 21H3v-6m0 6 7-7"/></svg>
      </button>
    {/if}
  </div>
  {#if result.error}
    <p class="warning" role="status">{result.error}</p>
  {:else if code}
    {#each result.notes ?? [] as note}<p class="warning" role="status">{note}</p>{/each}
    {@render preview()}
  {/if}
</section>

<dialog bind:this={viewer} onclose={() => expanded = false} aria-label="{language} download script">
  <div class="viewer">
    <div class="row">
      <h2>{file}</h2>
      <button aria-label="Close preview" onclick={() => viewer.close()}><Icon name="close"/></button>
    </div>
    {#if code && expanded}{@render preview()}{/if}
  </div>
</dialog>
