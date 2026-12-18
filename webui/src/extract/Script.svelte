<script lang="ts">
  import { onDestroy } from 'svelte';
  import Icon from '../components/Icon.svelte';
  import type { Result, ScriptLanguage } from './selection';
  import NetCDF from './NetCDF.svelte';

  let { result, source, format, direct, output, countText, language = $bindable() }: {
    result: Result; source: string; format: string; output?: string; countText?: string; direct: boolean; language: ScriptLanguage;
  } = $props();
  let copied = $state('');
  let failed = $state('');
  let timer: ReturnType<typeof setTimeout>;
  const python = $derived(language === 'Python');
  const code = $derived((python ? result.code : result.rCode) ?? '');
  const filename = $derived(source.toLowerCase() + '.nc');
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

{#key result.plan?.body}
  <NetCDF {result} {direct} {filename}/>
{/key}

{#if !result.error && code}
  <section class="script" tabindex="-1" aria-label="Data download scripts">
    <div class="rule">Download data with a script</div>
    <div class="row script-options">
      <div class="languages" role="group" aria-label="Script language">
        <button aria-pressed={python} onclick={() => language = 'Python'}>Python</button>
        <button aria-pressed={!python} onclick={() => language = 'R'}>R</button>
      </div>
      <div class="file-count" role="status">
        {#if countText}{countText}
        {:else if result.count !== undefined}{result.count.toLocaleString('en-CA')} {format} {noun}{result.count === 1 ? '' : 's'}{/if}
      </div>
    </div>
    {#each result.notes ?? [] as note}<p class="warning" role="status">{note}</p>{/each}
    <p class="script-help">Run <code>{python ? 'python' : 'Rscript'} {file}</code> on your computer to download the selected data as <strong>{output ?? filename}</strong>.</p>
    <div class="actions">
      <button class="primary" onclick={save}><Icon name="download" size={17}/> Download {language} script</button>
      <button class="secondary" onclick={copy}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h1"/></svg>
        {copied === code ? 'Copied' : 'Copy code'}
      </button>
    </div>
    {#if failed === code}<p role="status">Clipboard unavailable. Select the code to copy it, or download the script.</p>{/if}
    <details open>
      <summary>Show code</summary>
      {#key language}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex (allow keyboard scrolling in both directions) -->
        <pre tabindex="0" aria-label="Generated {language} code"><code>{#each parts as part, i}{#if i % 2}<span class={part[0] === '#' ? 'comment' : part[0] === '"' ? 'string' : /^\d/.test(part) ? 'number' : 'keyword'}>{part}</span>{:else}{part}{/if}{/each}</code></pre>
      {/key}
    </details>
  </section>
{/if}
