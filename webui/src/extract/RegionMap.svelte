<script lang="ts">
  import { onMount, tick } from 'svelte';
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

  let { bounds, domain, onchange, reset }: {
    bounds: number[]; domain: Polygon; onchange: (value: number[]) => void;
    reset: () => void;
  } = $props();

  let viewer: HTMLDialogElement;
  let canvas: HTMLDivElement;
  let large: HTMLDivElement;
  let map: Map;
  let drawing = $state(false);
  const view = new View({ center: [0, 0], zoom: 4, minZoom: 0, maxZoom: 17, enableRotation: false });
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
    map.updateSize();
    const [width, height] = map.getSize() ?? [300, 190];
    const x = Math.round(width * (overview ? .1 : .22));
    const y = Math.round(height * (overview ? .1 : .2));
    view.fit(projected(box), { padding: [y, x, y, x], maxZoom: 16 });
  }

  // Move the same OpenLayers instance into the dialog so the selection and
  // all interactions stay in sync and only one set of tiles is requested.
  async function expand(open: boolean) {
    if (open) viewer.showModal();
    drawing = false;
    map.setTarget(open ? large : canvas);
    await tick();
    fitSelection();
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
{#snippet mapTools()}
  <div class="map-actions">
    <button title="Zoom in" aria-label="Zoom in" onclick={() => view.adjustZoom(1)}><Icon name="plus"/></button>
    <button title="Zoom out" aria-label="Zoom out" onclick={() => view.adjustZoom(-1)}><Icon name="minus"/></button>
    <button title="Show full model grid" aria-label="Show full model grid" onclick={() => fit(domain.getExtent(), true)}>
      <Icon name="target"/>
    </button>
  </div>
  <button class="draw" aria-pressed={drawing} onclick={() => drawing = !drawing}>
    {drawing ? 'Cancel' : 'Draw region'}
  </button>
  {#if drawing}<p class="draw-hint" role="status">Drag to draw a region.</p>{/if}
{/snippet}

<section class="map" aria-label="Region selection">
  <div class="row">
    <h2>Download area</h2>
    <button class="link" aria-label="Expand map" onclick={() => expand(true)}>Expand</button>
  </div>
  <p>Drag or resize the box to set the download bounds.</p>
  <div class="map-frame" class:drawing>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (OpenLayers handles keyboard navigation) -->
    <div class="canvas" bind:this={canvas} tabindex="0" role="application" aria-label="Region map"></div>
    {@render mapTools()}
  </div>
  <div class="coordinates">
    <div class="values">
      {#each ['West', 'South', 'East', 'North'] as direction, i}
        <label>{direction}
          <input type="number" step="any" min={i % 2 ? -85 : -180} max={i % 2 ? 85 : 180}
            value={Number.isFinite(bounds[i]) ? bounds[i] : ''} oninput={e => edit(i, e.currentTarget.valueAsNumber)}/>
        </label>
      {/each}
    </div>
    <div class="row">
      <span class="area">{area > 0 ? areaLabel + ' km²' : 'Check coordinates'}</span>
      <button class="link" disabled={!validRegion(bounds)} onclick={fitSelection}>Zoom to selection</button>
      <button class="link" onclick={() => { drawing = false; reset(); }}>Reset</button>
    </div>
  </div>
</section>

<dialog class="large-map" aria-label="Download area" bind:this={viewer} onclose={() => expand(false)}>
  <div class="row">
    <h2>Download area</h2>
    <button class="link" onclick={() => viewer.close()}>Done</button>
  </div>
  <div class="map-frame" class:drawing>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (OpenLayers handles keyboard navigation) -->
    <div class="canvas-large" bind:this={large} tabindex="0" role="application" aria-label="Expanded region map"></div>
    {@render mapTools()}
  </div>
</dialog>
