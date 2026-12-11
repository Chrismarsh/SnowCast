import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import GeoJSON from 'ol/format/GeoJSON';
import type { FeatureLike } from 'ol/Feature';
import { Circle, Fill, Stroke, Style, Text } from 'ol/style';

export const SKI_ATTRIBUTION = 'Data from <a href="https://www.openskidata.org/" target="_blank" rel="noreferrer">OpenSkiData / OpenSkiMap.org</a>, © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors (ODbL)</a>, <a href="https://skimap.org/" target="_blank" rel="noreferrer">Skimap.org</a>, <a href="https://whosonfirst.org/" target="_blank" rel="noreferrer">Who’s On First</a>, © <a href="https://mapterhorn.com/" target="_blank" rel="noreferrer">Mapterhorn</a>';
export interface SkiStatus { loading: boolean; updated?: string; sourceUpdated?: string; count?: number; error?: string; retained?: boolean }

/** Match the source's regional difficulty conventions; grey means unknown. */
export function runColour(difficulty: string, convention: string): string {
  if (['freeride', 'extreme'].includes(difficulty)) return '#e47715';
  if (['advanced', 'expert'].includes(difficulty)) return '#202126';
  if (difficulty === 'novice') return '#16883a';
  if (difficulty === 'easy') return convention === 'europe' ? '#2068cd' : '#16883a';
  if (difficulty === 'intermediate') return ['europe', 'japan'].includes(convention) ? '#c52c37' : '#2068cd';
  return '#6a7380';
}

export function skiDescription(feature: FeatureLike): string {
  const kind = feature.get('kind');
  const name = feature.get('name') || feature.get('ref') || (kind === 'lift' ? 'Ski lift' : kind === 'area' ? 'Ski area' : 'Ski run');
  const detail = kind === 'lift' ? feature.get('liftType') : kind === 'run' ? feature.get('difficulty') : '';
  return detail ? `${name} · ${String(detail).replaceAll('_', ' ')}` : name;
}

export async function readSkiResponse(response: Response): Promise<unknown> {
  // Apache may set Content-Encoding, in which case fetch has already decoded it.
  // Otherwise decompress the .gz snapshot ourselves; no server module is required.
  const bytes = await response.arrayBuffer(), magic = new Uint8Array(bytes);
  if (magic[0] === 0x1f && magic[1] === 0x8b) {
    return new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}

export function parseSki(raw: unknown) {
  const data = raw as { type?: string; features?: unknown[]; snowcast?: { version?: number; enabled?: boolean; updated_at?: string; source_updated_at?: string } };
  if (data?.type !== 'FeatureCollection' || !Array.isArray(data.features) || data.snowcast?.version !== 1) throw new Error('Invalid ski overlay data.');
  if (!data.snowcast.enabled) throw new Error('Ski overlay is not enabled for this site.');
  const metadata = data.snowcast;
  if (!metadata.updated_at || !metadata.source_updated_at || !Number.isFinite(Date.parse(metadata.updated_at)) || !Number.isFinite(Date.parse(metadata.source_updated_at))) throw new Error('Ski overlay update time is missing.');
  for (const item of data.features) {
    const feature = item as { type?: string; geometry?: { type?: string }; properties?: { kind?: string } };
    if (feature?.type !== 'Feature' || !['area', 'run', 'lift'].includes(feature.properties?.kind || '') ||
        !['Point', 'LineString', 'MultiLineString', 'Polygon', 'MultiPolygon'].includes(feature.geometry?.type || '')) throw new Error('Invalid ski overlay feature.');
  }
  return { data, updated: metadata.updated_at, sourceUpdated: metadata.source_updated_at, count: data.features.length };
}

/** Load only our site-sized GeoJSON; never contact upstream tile servers. */
export class SkiLayer extends VectorLayer<VectorSource> {
  private enabled = false;
  private key = '';
  private controller?: AbortController;
  private status: SkiStatus = { loading: false };
  private timer: ReturnType<typeof setInterval>;
  private styles = new WeakMap<FeatureLike, { plain: Style[]; labelled: Style[] }>();

  constructor(private report: (status: SkiStatus) => void) {
    super({ source: new VectorSource({ wrapX: false, attributions: SKI_ATTRIBUTION }),
      zIndex: 35, visible: false, declutter: true, style: (feature, resolution) => this.styleFeature(feature, resolution) });
    this.timer = setInterval(() => { if (this.enabled && !document.hidden && !this.status.loading) void this.refresh(); }, 15 * 60_000);
  }

  private styleFeature(feature: FeatureLike, resolution: number): Style[] {
    const kind = feature.get('kind'), area = kind === 'area';
    // Approximate Web Mercator zooms 6 and 11. Trail names appear around zoom 14.
    if (resolution > (area ? 2500 : 80)) return [];
    let styles = this.styles.get(feature);
    if (!styles) {
      const colour = kind === 'lift' ? '#ae248d' : area ? '#344758' : runColour(feature.get('difficulty'), feature.get('difficultyConvention'));
      const name = String(feature.get('name') || feature.get('ref') || '');
      const text = new Text({ text: name, font: '600 12px sans-serif', placement: area ? 'point' : 'line',
        offsetY: area ? -13 : -7, overflow: false, fill: new Fill({ color: '#17232c' }), stroke: new Stroke({ color: '#fff', width: 3 }) });
      const plain = area ? [new Style({ image: new Circle({ radius: 4, fill: new Fill({ color: colour }), stroke: new Stroke({ color: '#fff', width: 2 }) }) })] :
        [new Style({ stroke: new Stroke({ color: '#fff', width: 5 }) }),
         new Style({ stroke: new Stroke({ color: colour, width: 2.5, lineDash: kind === 'lift' ? [5, 4] : undefined }) })];
      const labelled = [...plain, new Style({ text })];
      styles = { plain, labelled }; this.styles.set(feature, styles);
    }
    return area || resolution < 10 ? styles.labelled : styles.plain;
  }

  configure(enabled: boolean, opacity: number, url: string, revision: number) {
    this.setOpacity(opacity); this.setVisible(enabled); this.enabled = enabled;
    const key = `${url}\n${revision}`;
    if (!enabled) { this.controller?.abort(); this.key = ''; return; }
    if (key !== this.key) { this.key = key; void this.refresh(); }
  }

  private emit(status: SkiStatus) { this.status = status; this.report(status); }

  private async refresh() {
    this.controller?.abort(); const controller = new AbortController(); this.controller = controller;
    const url = this.key.split('\n')[0];
    this.emit({ ...this.status, error: undefined, loading: true });
    try {
      const response = await fetch(url, { cache: 'no-cache', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) });
      if (!response.ok) throw new Error(response.status === 404 ? 'Ski data has not been published for this site yet.' : `Ski data returned HTTP ${response.status}.`);
      const parsed = parseSki(await readSkiResponse(response));
      const features = new GeoJSON().readFeatures(parsed.data, { featureProjection: 'EPSG:3857' });
      if (controller.signal.aborted) return;
      const source = this.getSource()!;
      source.clear(); source.addFeatures(features); this.styles = new WeakMap();
      this.emit({ loading: false, updated: parsed.updated, sourceUpdated: parsed.sourceUpdated, count: parsed.count });
    } catch (error) {
      if (!controller.signal.aborted) this.emit({ ...this.status, loading: false,
        retained: !!this.status.updated, error: error instanceof Error ? error.message : 'Ski data could not be loaded.' });
    }
  }

  protected disposeInternal() { clearInterval(this.timer); this.controller?.abort(); this.getSource()?.dispose(); super.disposeInternal(); }
}
