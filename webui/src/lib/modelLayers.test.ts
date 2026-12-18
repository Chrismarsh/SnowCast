import { afterEach, describe, expect, it, vi } from 'vitest';
import type OLMap from 'ol/Map';
import Observable from 'ol/Observable';
import View from 'ol/View';
import type WebGLTile from 'ol/layer/WebGLTile';
import { writeArrayBuffer } from 'geotiff';
import { ModelLayers } from './modelLayers';
import { RendererSelection } from './renderer';
import type { ModelFrame } from './projects';

// Use real GeoTIFF sources and abortable HTTP reads. The map only hosts layers
// and delivers postrender events; GPU rendering is outside this lifecycle test.
class MapHost extends Observable {
  layers: WebGLTile[] = [];
  private view = new View({ center: [0, 0], zoom: 10 });
  addLayer(layer: WebGLTile) { this.layers.push(layer); }
  removeLayer(layer: WebGLTile) { this.layers = this.layers.filter(value => value !== layer); }
  getView() { return this.view; }
  getSize() { return [256, 256]; }
  render() {}
}

const bytes = writeArrayBuffer(new Uint8Array([1, 2, 3, 4]), {
  width: 2, height: 2, GeographicTypeGeoKey: 4326,
  ModelPixelScale: [5, 5, 0], ModelTiepoint: [0, 0, 0, -130, 50, 0],
});
const frame = (id = 'first', range: [number, number] = [0, 1000]): ModelFrame => ({
  project: 'test', name: 'Test',
  asset: { id, href: `https://example.test/${id}.tif`, datetime: id,
    projection: 'EPSG:4326', bounds: [-130, 40, -120, 50], shape: [2, 2],
    transform: [5, 0, -130, 0, -5, 50], nodata: -9999, scale: 1, offset: 0 },
  variable: { id: 'swe', label: 'SWE', title: 'Snow water equivalent', unit: 'mm',
    range, palette: 'snow', assets: [] },
});

const instances: ModelLayers[] = [];
function setup() {
  const reads: { signal: AbortSignal; release: () => void }[] = [];
  vi.stubGlobal('fetch', vi.fn<typeof fetch>().mockImplementation((_url, options) => new Promise((resolve, reject) => {
    const signal = options!.signal!;
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    reads.push({ signal, release: () => resolve(new Response(bytes, { status: 206,
      headers: { 'Content-Range': `bytes 0-${bytes.byteLength - 1}/${bytes.byteLength}` } })) });
  })));
  // OpenLayers logs intentional source aborts when abandoned metadata settles.
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const map = new MapHost(), ready = vi.fn();
  const models = new ModelLayers(map as unknown as OLMap,
    new RendererSelection('webgl', true, () => {}), { ready, error: vi.fn(), slow: vi.fn() });
  instances.push(models);
  return { models, map, reads, ready };
}

afterEach(() => {
  for (const models of instances.splice(0)) models.dispose();
  vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('model frame loading during navigation', () => {
  it('keeps the same pending COG when zoom changes its colour range', async () => {
    const { models, map, reads, ready } = setup();
    const original = models.show([frame()], 'first');
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    const layer = map.layers[0], source = layer.getSource()!;
    const style = vi.spyOn(layer, 'setStyle');
    const restyled = models.show([frame('first', [0, 200])], 'first');
    await original;
    expect(reads[0].signal.aborted).toBe(false);
    expect(map.layers).toEqual([layer]);
    expect(map.layers[0].getSource()).toBe(source);
    expect(style).toHaveBeenCalledOnce();
    expect(models.diagnostics().projects[0].range).toEqual([0, 200]);
    expect(ready).not.toHaveBeenCalled();

    reads[0].release();
    await vi.waitFor(() => expect(source.getState()).toBe('ready'));
    // The source is outside this view, so readiness requires no GPU canvas.
    map.dispatchEvent('postrender');
    await restyled;
    expect(reads).toHaveLength(1);
    expect(ready).toHaveBeenCalledExactlyOnceWith('first', []);
  });

  it('aborts an unfinished COG when a different date replaces it', async () => {
    const { models, map, reads, ready } = setup();
    const original = models.show([frame()], 'first');
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    const previousLayer = map.layers[0];
    const replacement = models.show([frame('next')], 'next');
    await original;
    expect(reads[0].signal.aborted).toBe(true);
    expect(map.layers).not.toContain(previousLayer);
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    reads[1].release();
    await vi.waitFor(() => expect(map.layers[0].getSource()!.getState()).toBe('ready'));
    map.dispatchEvent('postrender');
    await replacement;
    expect(ready).toHaveBeenCalledExactlyOnceWith('next', []);
  });

  it('still aborts the retained COG on an explicit retry and disposal', async () => {
    const { models, map, reads, ready } = setup();
    const original = models.show([frame()], 'first');
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    const restyled = models.show([frame('first', [0, 200])], 'first');
    await original;
    models.retry();
    await restyled;
    expect(reads[0].signal.aborted).toBe(true);
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    models.dispose();
    expect(reads[1].signal.aborted).toBe(true);
    expect(map.layers).toHaveLength(0);
    expect(ready).not.toHaveBeenCalled();
  });
});
