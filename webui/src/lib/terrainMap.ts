import { Map, AttributionControl, type CanvasSource, type RasterDEMSourceSpecification, type StyleSpecification } from 'maplibre-gl';
import type OLMap from 'ol/Map';
import { fromLonLat, transformExtent } from 'ol/proj';
import { unByKey } from 'ol/Observable';
import type { MapViewState } from './mapView';
import { basemaps, type TerrainBasemapId } from './basemaps';
import { terrainImageCoordinates } from './terrainCoordinates';
import 'maplibre-gl/dist/maplibre-gl.css';

const elevation: RasterDEMSourceSpecification = {
  type: 'raster-dem', url: 'https://tiles.mapterhorn.com/tilejson.json', encoding: 'terrarium', tileSize: 512,
  attribution: '© <a href="https://mapterhorn.com/attribution" target="_blank" rel="noreferrer">Mapterhorn</a>',
};

function basemapStyle(mode: TerrainBasemapId): Pick<StyleSpecification, 'sources' | 'layers'> {
  if (mode === 'mapterhorn') return {
    sources: { imagery: { type: 'raster', tiles: [basemaps.satellite.url], tileSize: 256, maxzoom: 17, attribution: basemaps.satellite.attributions } },
    layers: [{ id: 'imagery', type: 'raster', source: 'imagery' }],
  };
  const dark = mode === 'mapterhorn-dark';
  return {
    // Separate source instances let MapLibre prepare hillshade and terrain
    // independently, while the browser can reuse the same downloaded DEM tiles.
    sources: { hillshade: { ...elevation } },
    layers: [
      { id: 'terrain-background', type: 'background', paint: { 'background-color': dark ? '#303030' : '#e5e5e5' } },
      { id: 'terrain-hillshade', type: 'hillshade', source: 'hillshade', paint: {
        'hillshade-shadow-color': dark ? '#101010' : '#686868',
        'hillshade-highlight-color': dark ? '#808080' : '#ffffff',
        'hillshade-accent-color': dark ? '#1c1c1c' : '#a0a0a0',
        'hillshade-exaggeration': 0.5,
        'hillshade-illumination-direction': 315,
        'hillshade-illumination-anchor': 'map',
      } },
    ],
  };
}

/** A bounded, georeferenced texture of the existing scientific layers. MapLibre
 * drapes this texture on terrain; it is never a flat screen overlay. Keeping the
 * OL sources also preserves COG reprojection, difference masks and point values.
 * The texture refreshes after navigation and whenever the OL layers render.
 */
export class TerrainMap {
  readonly map: Map;
  private canvas = document.createElement('canvas');
  private frame = 0;
  private textureTimer = 0;
  private lastTextureAt = -Infinity;
  private resize: ResizeObserver;
  private renderKey;
  private styleReady = false;
  private disposed = false;
  private lastError = '';
  private attribution = new AttributionControl({ compact: false });
  private attributionKey = '';
  private pauseAfterRender: (() => void) | undefined;

  constructor(container: HTMLElement, private flat: OLMap, view: MapViewState,
    private changed: () => void, private error: (message: string) => void,
    pick: (lonLat: number[]) => void, hover: (lonLat: number[] | null, pixel: number[]) => void,
    private basemap: TerrainBasemapId = 'mapterhorn') {
    const base = basemapStyle(basemap);
    const style: StyleSpecification = {
      version: 8,
      sources: { elevation: { ...elevation }, ...base.sources },
      layers: base.layers,
      terrain: { source: 'elevation', exaggeration: 1 },
    };
    this.map = new Map({ container, style, center: [view.lon, view.lat], zoom: Math.max(0, view.zoom - 1),
      pitch: view.pitch ?? 50, bearing: view.bearing ?? 0, maxPitch: 60, maxZoom: 16,
      renderWorldCopies: false, attributionControl: false });
    this.map.addControl(this.attribution);
    this.map.on('error', event => {
      const message = `3D terrain: ${event.error.message}`;
      if (message !== this.lastError) { this.lastError = message; this.error(message); }
    });
    this.map.on('style.load', () => {
      if (this.disposed) return;
      this.styleReady = true;
      this.setBasemap(this.basemap);
      // Scientific layers can load and draw as soon as the style exists. The
      // map's load event also waits for remote imagery and elevation tiles.
      this.sync();
    });
    // Elevation can refine the pitched footprint after the first snow texture.
    this.map.on('load', () => this.sync());
    this.map.on('moveend', () => { this.sync(); this.changed(); });
    this.map.on('mousemove', event => hover([event.lngLat.lng, event.lngLat.lat], [event.point.x, event.point.y]));
    this.map.on('mouseout', () => hover(null, [0, 0]));
    this.map.on('movestart', () => hover(null, [0, 0]));
    this.map.on('click', event => pick([event.lngLat.lng, event.lngLat.lat]));
    this.renderKey = flat.on('postrender', () => this.queueTexture());
    this.resize = new ResizeObserver(() => { this.map.resize(); this.sync(); });
    this.resize.observe(container);
  }

  setBasemap(mode: TerrainBasemapId) {
    // Also remember a choice made while the initial style is still loading.
    this.basemap = mode;
    // Do not wait for the first fully rendered frame: switching away from a
    // slow imagery provider must be able to remove that source immediately.
    if (!this.styleReady || this.disposed) return;
    const base = basemapStyle(mode);
    // Update only the base layers. Replacing the map/style would discard the
    // camera, terrain cache and live scientific texture during a style switch.
    for (const id of ['imagery', 'terrain-background', 'terrain-hillshade']) {
      if (this.map.getLayer(id) && !base.layers.some(layer => layer.id === id)) this.map.removeLayer(id);
    }
    for (const id of ['imagery', 'hillshade']) {
      if (this.map.getSource(id) && !base.sources[id]) this.map.removeSource(id);
    }
    for (const [id, source] of Object.entries(base.sources)) {
      if (!this.map.getSource(id)) this.map.addSource(id, source);
    }
    const before = this.map.getLayer('snowcast') ? 'snowcast' : undefined;
    for (const layer of base.layers) {
      if (!this.map.getLayer(layer.id)) this.map.addLayer(layer, before);
      else for (const [property, value] of Object.entries(layer.paint || {})) this.map.setPaintProperty(layer.id, property, value);
    }
  }

  viewState(): MapViewState {
    const center = this.map.getCenter();
    return { lon: center.lng, lat: center.lat, zoom: this.map.getZoom() + 1,
      pitch: this.map.getPitch(), bearing: this.map.getBearing() };
  }

  extent() {
    const bounds = this.map.getBounds();
    return [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()];
  }

  private sync() {
    if (!this.styleReady || this.disposed) return;
    const extent = transformExtent(this.extent(), 'EPSG:4326', 'EPSG:3857');
    if (!extent.every(Number.isFinite)) return;
    // Keep the full pitched footprint with a bounded texture. The flat map is
    // offscreen but laid out; display:none would prevent OL from rendering.
    const width = extent[2] - extent[0], height = extent[3] - extent[1];
    if (width <= 0 || height <= 0) return;
    const scale = 2048 / Math.max(width, height);
    const size = [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
    const target = this.flat.getTargetElement();
    if (!target) return;
    target.style.width = `${size[0]}px`; target.style.height = `${size[1]}px`;
    this.flat.setPixelRatio(1);
    // updateSize also updates the View's viewport constraints. setSize alone
    // leaves the transient offscreen width in those constraints, so fit() can
    // crop the scientific texture to a narrow strip after a cold page load.
    this.flat.updateSize();
    this.flat.getView().setRotation(0);
    this.flat.getView().fit(extent, { size, nearest: false });
    this.flat.render();
  }

  private queueTexture() {
    if (this.frame || this.textureTimer || !this.styleReady || this.disposed) return;
    // RasterSource requests flat-map renders every animation frame while tiles
    // are pending. Uploading an unchanged 2048px texture on each one can starve
    // input and raster work. Coalesce uploads; MapLibre camera motion is separate.
    const delay = Math.max(0, 100 - (performance.now() - this.lastTextureAt));
    if (delay > 0) {
      // Always retain a trailing update so the last completed raster is drawn,
      // even when no further postrender event follows it.
      this.textureTimer = window.setTimeout(() => { this.textureTimer = 0; this.queueTexture(); }, delay);
      return;
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = 0; this.lastTextureAt = performance.now(); this.texture();
    });
  }

  private texture() {
    const size = this.flat.getSize();
    if (!size) return;
    this.canvas.width = size[0]; this.canvas.height = size[1];
    const ctx = this.canvas.getContext('2d')!;
    // Same transform/opacity composition as OpenLayers' map export example.
    for (const canvas of this.flat.getViewport()!.querySelectorAll<HTMLCanvasElement>('.ol-layer canvas')) {
      if (!canvas.width || !canvas.height || canvas.parentElement?.style.display === 'none') continue;
      const opacity = canvas.parentElement?.style.opacity || canvas.style.opacity;
      ctx.globalAlpha = opacity === '' || opacity === undefined ? 1 : Number(opacity);
      const transform = canvas.style.transform;
      const matrix = transform ? new DOMMatrix(transform) : new DOMMatrix();
      ctx.setTransform(matrix); ctx.drawImage(canvas, 0, 0);
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.globalAlpha = 1;
    const credits = Array.from(this.flat.getViewport()!.querySelectorAll('.ol-attribution li'), el => el.innerHTML);
    const creditKey = credits.join('|');
    if (creditKey !== this.attributionKey) {
      this.attributionKey = creditKey; this.map.removeControl(this.attribution);
      this.attribution = new AttributionControl({ compact: false, customAttribution: credits });
      this.map.addControl(this.attribution);
    }
    const e = this.flat.getView().calculateExtent(size);
    const coordinates = terrainImageCoordinates(e);
    let source = this.map.getSource('snowcast') as CanvasSource | undefined;
    if (source) {
      source.setCoordinates(coordinates);
    }
    else {
      this.map.addSource('snowcast', { type: 'canvas', canvas: this.canvas, coordinates, animate: false });
      this.map.addLayer({ id: 'snowcast', type: 'raster', source: 'snowcast', paint: { 'raster-fade-duration': 0, 'raster-resampling': 'nearest' } });
      source = this.map.getSource('snowcast') as CanvasSource;
    }
    if (this.pauseAfterRender) this.map.off('render', this.pauseAfterRender);
    this.pauseAfterRender = () => {
      // pause() performs a final canvas upload. Invalidate AFTER that upload:
      // MapLibre only invalidates a canvas source's containing terrain tile,
      // although our image covers many. Clearing before upload can leave other
      // terrain tiles displaying the incomplete first image after a cold load.
      source.pause(); this.pauseAfterRender = undefined;
      this.map.moveLayer('snowcast');
    };
    this.map.once('render', this.pauseAfterRender);
    // Initial creation needs the same upload/refresh sequence as later frames.
    // A final repaint refreshes the draped tiles without continuous animation.
    source.play();
  }

  pixel(lonLat: number[]) { return this.flat.getPixelFromCoordinate(fromLonLat(lonLat)); }
  dispose() {
    this.disposed = true; cancelAnimationFrame(this.frame); clearTimeout(this.textureTimer);
    if (this.pauseAfterRender) this.map.off('render', this.pauseAfterRender);
    this.resize.disconnect(); unByKey(this.renderKey); this.map.remove();
  }
}
