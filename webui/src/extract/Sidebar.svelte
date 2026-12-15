<script lang="ts">
  import type { Snippet } from 'svelte';

  let { children }: { children: Snippet } = $props();
  const key = 'snowcast-extract-sidebar-width';
  const minimum = 360;
  let viewport = $state(window.innerWidth);
  let preferred = $state<number | null>(readWidth());
  let drag = $state<{ id: number; x: number; width: number } | null>(null);

  // Keep at least 400 px for map controls. A narrower window temporarily
  // limits the panel without replacing the user's saved width.
  const maximum = $derived(Math.max(minimum, viewport - 400));
  const defaultWidth = $derived(viewport <= 970 ? 370 : Math.min(490, Math.max(400, Math.round(viewport * .32))));
  const width = $derived(clamp(preferred ?? defaultWidth));

  function clamp(value: number) {
    return Math.max(minimum, Math.min(maximum, Math.round(value)));
  }

  function readWidth() {
    try {
      const value = Number(localStorage.getItem(key));
      return Number.isInteger(value) && value >= minimum ? value : null;
    } catch { return null; }
  }

  function save(value: number | null) {
    preferred = value === null ? null : clamp(value);
    try {
      if (preferred === null) localStorage.removeItem(key);
      else localStorage.setItem(key, String(preferred));
    } catch { /* Resizing also works when storage is disabled. */ }
  }

  function start(event: PointerEvent & { currentTarget: HTMLDivElement }) {
    if (!event.isPrimary || event.button !== 0 || drag) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, width };
  }

  function move(event: PointerEvent) {
    if (drag?.id === event.pointerId) preferred = clamp(drag.width + drag.x - event.clientX);
  }

  function finish(event: PointerEvent) {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    save(preferred);
  }

  function keydown(event: KeyboardEvent) {
    switch (event.key) {
      case 'ArrowLeft': save(width + 16); break;
      case 'ArrowRight': save(width - 16); break;
      case 'Home': save(minimum); break;
      case 'End': save(maximum); break;
      case 'Enter': save(null); break;
      default: return;
    }
    event.preventDefault();
  }
</script>

<svelte:window bind:innerWidth={viewport}/>

<!-- A focusable ARIA separator is a keyboard-operated window splitter. -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
<div class="divider" class:dragging={drag !== null} role="separator" tabindex="0"
  aria-label="Resize sidebar" aria-orientation="vertical" aria-controls="settings"
  aria-valuemin={minimum} aria-valuemax={maximum} aria-valuenow={width} aria-valuetext={width + ' pixels'}
  title="Drag or use arrow keys to resize. Double-click or press Enter to reset."
  onpointerdown={start} onpointermove={move} onlostpointercapture={finish}
  onkeydown={keydown} ondblclick={() => save(null)}
></div>
<aside id="settings" aria-label="Download settings" style:--sidebar-width={width + 'px'}>
  {@render children()}
</aside>
