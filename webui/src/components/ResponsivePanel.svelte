<script lang="ts">
  import Icon from './Icon.svelte';

  export let mobile = false;
  export let open = false;
  export let title: string;
  export let onclose: () => void;
  let container: HTMLElement;

  // The same controls stay in the desktop layout or in a native modal sheet.
  // Native dialogs provide focus containment, Escape and inert map controls.
  $: if (container instanceof HTMLDialogElement) {
    if (open && !container.open) {
      container.showModal();
      // Reopening details for another point should reveal its value, even if
      // the previous visit ended at the CSV buttons below a long chart.
      container.querySelector<HTMLElement>('.sheet-content')?.scrollTo(0, 0);
    }
    else if (!open && container.open) container.close();
  }

  function backdrop(event: PointerEvent) {
    if (!mobile || event.target !== container) return;
    const r = container.getBoundingClientRect();
    if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) onclose();
  }
</script>

<svelte:element this={mobile ? 'dialog' : 'div'} bind:this={container} class="responsive-panel" role={mobile ? 'dialog' : undefined} aria-label={mobile ? title : undefined}
  onclose={() => { if (open) onclose(); }} onpointerdown={backdrop}>
  {#if mobile}<div class="sheet-heading"><h2>{title}</h2><button class="icon-button" aria-label={`Close ${title}`} onclick={onclose}><Icon name="close"/></button></div>{/if}
  <div class="sheet-content"><slot/></div>
</svelte:element>

<style>
  div.responsive-panel,.sheet-content{display:contents}
  dialog.responsive-panel{position:fixed;inset:auto 0 0;margin:0 auto;width:min(100%,560px);max-width:100%;max-height:80dvh;padding:0;border:1px solid var(--border);border-bottom:0;border-radius:18px 18px 0 0;background:var(--ui-surface,#fff);color:var(--ui-text-primary,#252f32);box-shadow:0 -8px 40px #0003;overflow:hidden}
  dialog.responsive-panel:global([open]){display:flex;flex-direction:column}
  dialog::backdrop{background:var(--ui-backdrop,#12303055)}
  .sheet-heading{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:10px 12px 10px 20px;border-bottom:1px solid var(--border);flex-shrink:0}
  .sheet-heading h2{font-size:17px}.sheet-heading button{width:44px;height:44px}
  dialog .sheet-content{display:block;overflow:auto;overscroll-behavior:contain;padding:16px 16px max(20px,env(safe-area-inset-bottom));min-height:0}
</style>
