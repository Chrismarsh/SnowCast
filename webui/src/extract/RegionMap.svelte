<script lang="ts">
  import { onMount } from 'svelte';
  import Map from 'ol/Map';
  import type MapBrowserEvent from 'ol/MapBrowserEvent';
  import View from 'ol/View';
  import Feature from 'ol/Feature';
  import type Polygon from 'ol/geom/Polygon';
  import MultiPoint from 'ol/geom/MultiPoint';
  import Extent from 'ol/interaction/Extent';
  import { defaults } from 'ol/interaction/defaults';
  import { Attribution, ScaleLine } from 'ol/control';
  import { Circle, Fill, Stroke, Style } from 'ol/style';
  import VectorLayer from 'ol/layer/Vector';
  import TileLayer from 'ol/layer/Tile';
  import VectorSource from 'ol/source/Vector';
  import XYZ from 'ol/source/XYZ';
  import { getArea } from 'ol/sphere';
  import { transformExtent } from 'ol/proj';
  import { fromExtent } from 'ol/geom/Polygon';
  import { basemaps } from '../lib/basemaps';
  import { resolvedTheme } from '../lib/theme';
  import Icon from '../components/Icon.svelte';
  import { validRegion } from './selection';

  let { bounds, domain, onchange, reset, children }: {
    bounds: number[]; domain: Polygon; onchange: (value: number[]) => void;
    reset: () => void; children: import('svelte').Snippet;
  } = $props();

  let canvas: HTMLDivElement;
  let map: Map;
  let drawing = $state(false);
  const view = new View({ center: [0, 0], zoom: 4, minZoom: 2, maxZoom: 17, enableRotation: false });
  const projected = (box: number[]) => transformExtent(box, 'EPSG:4326', 'EPSG:3857');
  const footprint = new Feature<Polygon>();
  const base = new TileLayer();
  const labels = new TileLayer();
  const teal = '#08777a';
  const white = new Fill({ color: '#fff' });
  const edge = new Stroke({ color: teal, width: 2.5 });
  const knob = new Circle({ radius: 5, fill: white, stroke: edge });
  // Only commit a finished drag. setExtent() also fires during every pointer
  // movement, coordinate edit and programmatic reset.
  class Region extends Extent {
    protected override handleUpEvent(event: MapBrowserEvent) {
      const handled = super.handleUpEvent(event);
      const box = this.getExtent();
      if (box) {
        const geographic = transformExtent(box, 'EPSG:3857', 'EPSG:4326').map(n => +n.toFixed(5));
        if (validRegion(geographic)) {
          drawing = false;
          onchange(geographic);
        } else {
          this.setExtent(!drawing && validRegion(bounds) ? projected(bounds) : null);
        }
      }
      return handled;
    }
  }
  const region = new Region({
    drag: true, createCondition: () => drawing, pixelTolerance: 10,
    boxStyle: [
      new Style({ stroke: new Stroke({ color: '#ffffffdb', width: 5 }) }),
      new Style({ fill: new Fill({ color: 'rgba(8, 139, 143, .17)' }), stroke: edge }),
      new Style({
        image: knob,
        geometry: f => {
          const ring = (f.getGeometry() as Polygon | undefined)?.getCoordinates()[0];
          return ring ? new MultiPoint(ring.slice(0, 4)) : undefined;
        },
      }),
    ],
    pointerStyle: new Style({ image: new Circle({ radius: 5, fill: new Fill({ color: teal }), stroke: new Stroke({ color: '#fff', width: 2 }) }) }),
  });
  const area = $derived(validRegion(bounds)
    ? getArea(fromExtent(bounds), { projection: 'EPSG:4326' }) / 1e6 : 0);
  const areaLabel = $derived(area.toLocaleString('en-CA', { maximumFractionDigits: area < 10 ? 3 : 0 }));

  $effect(() => {
    const dark = $resolvedTheme === 'dark';
    const tiles = dark ? basemaps.dark : basemaps.terrain;
    base.setSource(new XYZ({ ...tiles, wrapX: false }));
    labels.setSource(dark ? new XYZ({ url: basemaps.dark.labelsUrl, maxZoom: 17, wrapX: false }) : null);
  });
  $effect(() => {
    drawing = false;
    footprint.setGeometry(domain.clone().transform('EPSG:4326', 'EPSG:3857'));
  });
  $effect(() => {
    region.setExtent(!drawing && validRegion(bounds) ? projected(bounds) : null);
  });

  function fit(box: number[], overview = false) {
    if (!validRegion(box)) return;
    const [width, height] = map.getSize()!;
    const margin = overview ? .12 : .27;
    const x = Math.round(width * margin), y = Math.round((height - 140) * margin);
    view.fit(projected(box), { padding: [y + 64, x, y + 100, x], maxZoom: 16 });
  }

  export function fitSelection() { fit(bounds); }

  onMount(() => {
    map = new Map({
      target: canvas, view,
      interactions: defaults({ shiftDragZoom: false, altShiftDragRotate: false, pinchRotate: false }),
      controls: [new Attribution({ collapsible: false }), new ScaleLine({ minWidth: 72 })],
      layers: [base, labels, new VectorLayer({
        source: new VectorSource({ features: [footprint], wrapX: false }),
        style: new Style({ stroke: new Stroke({ color: '#5a627b', lineDash: [7, 6], width: 2 }) }),
      })],
    });
    map.addInteraction(region);
    fitSelection();
    return () => map.dispose();
  });

  function edit(i: number, value: number) {
    drawing = false;
    onchange(bounds.map((n, index) => index === i ? value : n));
  }
</script>

<svelte:window onkeydown={event => { if (event.key === 'Escape') drawing = false; }}/>
<section class="map" aria-label="Region selection" class:drawing>
  <!-- svelte-ignore a11y_no_noninteractive_tabindex (OpenLayers handles keyboard navigation) -->
  <div class="canvas" bind:this={canvas} tabindex="0" role="application" aria-label="Map. Drag the region or its edges, or edit coordinates below."></div>
  <div class="tools">
    {@render children()}
    <button class="surface draw" aria-pressed={drawing} onclick={() => drawing = !drawing}>
      {#if drawing}<Icon name="close" size={17}/> Cancel
      {:else}
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M7 5h10M7 19h10M5 7v10M19 7v10M3 3h4v4H3zM17 3h4v4h-4zM3 17h4v4H3zM17 17h4v4h-4z"/></svg>
        Draw region
      {/if}
    </button>
  </div>
  {#if drawing}<p class="draw-hint" role="status">Drag across the map to draw a new region.</p>{/if}
  <div class="map-actions">
    <div class="surface">
      <button title="Zoom in" aria-label="Zoom in" onclick={() => view.adjustZoom(1)}><Icon name="plus"/></button>
      <button title="Zoom out" aria-label="Zoom out" onclick={() => view.adjustZoom(-1)}><Icon name="minus"/></button>
    </div>
    <button class="surface" title="Show full model grid" aria-label="Show full model grid" onclick={() => fit(domain.getExtent(), true)}>
      <Icon name="target"/>
    </button>
  </div>
  <div class="surface coordinates">
    <div class="row">
      <strong>Selected region</strong>
      {#if area > 0}<span class="area">{areaLabel} km²</span>{/if}
      <button class="link" onclick={() => { drawing = false; reset(); }}>Reset</button>
    </div>
    <div class="values">
      {#each ['West', 'South', 'East', 'North'] as direction, i}
        <label>{direction}
          <input type="number" step="any" min={i % 2 ? -85 : -180} max={i % 2 ? 85 : 180}
            value={Number.isFinite(bounds[i]) ? bounds[i] : ''} oninput={e => edit(i, e.currentTarget.valueAsNumber)}/>
        </label>
      {/each}
      <button class="fit" title="Zoom to selection" aria-label="Zoom to selection" disabled={!validRegion(bounds)} onclick={fitSelection}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 9V3h6M15 3h6v6M3 15v6h6M15 21h6v-6M8 8h8v8H8z"/></svg>
      </button>
    </div>
  </div>
</section>
