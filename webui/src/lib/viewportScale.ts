import type { Asset, Variable } from './types';
import type { MapAsset } from './difference';
import type { ModelFrame, ProjectCatalogue } from './projects';

export const LOCAL_SCALE_MIN_ZOOM = 9;
export const SCALE_STORAGE_KEY = 'snowcast-colour-scale';
export type ScalePreference = 'local' | 'published';
export function initialScale(requested: string | null, saved: string | null): ScalePreference {
  const valid = (v: string | null): v is ScalePreference => v === 'local' || v === 'published';
  return valid(requested) ? requested : valid(saved) ? saved : 'local';
}
export type ScaleKind = 'snow' | 'temperature' | 'difference';
export interface ScaleReference { asset: MapAsset; percentile: number; step: number }
export interface ScaleRequest { variable: string; kind: ScaleKind; bounds: number[]; references: ScaleReference[] }
export interface ViewportScaleState {
  state: 'published' | 'loading' | 'local' | 'empty' | 'error';
  range?: [number, number];
}
const intersects = (a: number[], b: number[]) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** Value maps use the latest actual raster per project so playback keeps a fixed
 * reference. Difference maps use the selected pair from the rendered frames,
 * including each project's actual timestamps and excluding unavailable pairs.
 */
export function scaleRequest(projects: ProjectCatalogue[], variable: Variable | undefined, bounds: number[] | undefined,
  zoom: number, mode: string, preference: ScalePreference, comparison: ModelFrame[] = []): ScaleRequest | undefined {
  if (preference !== 'local' || !['value', 'difference'].includes(mode) || zoom < LOCAL_SCALE_MIN_ZOOM || !bounds || bounds.length !== 4 ||
      !bounds.every(Number.isFinite) || bounds[0] >= bounds[2] || bounds[1] >= bounds[3] || !variable ||
      !((variable.id === 'swe' && variable.unit === 'mm') || (variable.id === 'snowdepthavg' && variable.unit === 'm') ||
        (variable.id === 't' && variable.unit === '°C'))) return;
  const kind: ScaleKind = mode === 'difference' ? 'difference' : variable.id === 't' ? 'temperature' : 'snow';
  const references: ScaleReference[] = [];
  for (const project of projects) {
    const v = project.catalogue.variables.find(v => v.id === variable.id);
    const asset = kind === 'difference' ? comparison.find(f => f.project === project.id)?.asset : v?.assets.at(-1);
    if (!asset || (kind === 'difference' && !('difference' in asset && asset.difference)) || !intersects(bounds, asset.bounds)) continue;
    const percentile = v?.range_policy?.percentile;
    // Change maps need finer increments than the absolute snowpack ranges.
    const fallbackStep = kind === 'difference' ? (variable.id === 'swe' ? 10 : variable.id === 'snowdepthavg' ? .1 : 1)
      : variable.id === 'swe' ? 200 : variable.id === 'snowdepthavg' ? .5 : 1;
    const step = kind === 'snow' ? (variable.id === 'swe' ? v?.range_policy?.step_mm : v?.range_policy?.step_m) : undefined;
    references.push({ asset,
      percentile: typeof percentile === 'number' && Number.isFinite(percentile) && percentile > 0 && percentile <= 100 ? percentile : 95,
      step: typeof step === 'number' && Number.isFinite(step) && step > 0 ? step : fallbackStep });
  }
  return references.length ? { variable: variable.id, kind, bounds: [...bounds], references } : undefined;
}

const percentileValue = (sorted: number[], percentile: number) => sorted[Math.max(0, Math.ceil(sorted.length * percentile / 100) - 1)];
function roundStep(value: number, step: number, up: boolean) {
  const ratio = value / step, tolerance = 1e-12 * Math.max(1, Math.abs(ratio));
  return Number(((up ? Math.ceil(ratio - tolerance) : Math.floor(ratio + tolerance)) * step).toPrecision(12));
}

/** Nearest-rank percentile of positive physical values; round up to stable steps.
 * Unlike publication, the project's minimum upper limit is not a local floor.
 */
export function localUpper(values: number[], percentile: number, step: number): number | undefined {
  const positive = values.filter(v => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!positive.length) return;
  return Math.max(step, roundStep(percentileValue(positive, percentile), step, true));
}

/** Temperature includes zero and negative values and uses a central interval
 * (2.5th–97.5th for 95%). Differences estimate the magnitude of nonzero changes,
 * then use a symmetric range so zero stays neutral and reversing dates preserves
 * the scale. Valid all-zero differences get the minimum step, not an empty view.
 */
export function localRange(values: number[], kind: ScaleKind, percentile: number, step: number): [number, number] | undefined {
  if (kind === 'snow') {
    const upper = localUpper(values, percentile, step);
    return upper === undefined ? undefined : [0, upper];
  }
  const valid = values.filter(Number.isFinite);
  if (!valid.length) return;
  if (kind === 'difference') {
    const upper = localUpper(valid.map(Math.abs), percentile, step) ?? step;
    return [-upper, upper];
  }
  valid.sort((a, b) => a - b);
  const tail = (100 - percentile) / 2;
  const lower = roundStep(percentileValue(valid, tail), step, false);
  const upper = roundStep(percentileValue(valid, 100 - tail), step, true);
  return lower === upper ? [roundStep(lower - step, step, false), roundStep(upper + step, step, true)] : [lower, upper];
}

function assetKey(asset: Asset) {
  return [asset.id, asset.href, asset.datetime, asset.projection, asset.proj4, asset.bounds, asset.transform, asset.shape, asset.nodata, asset.scale, asset.offset];
}
const referenceKey = (asset: MapAsset) => asset.difference ? [assetKey(asset.difference.from), assetKey(asset.difference.to)] : assetKey(asset);

/** Debounce navigation and discard stale/aborted work. Value dates do not enter
 * the request key; Difference dates do. Every visible project shares the union
 * of its local bounds. A failed read never applies a partial-project estimate.
 */
export class ViewportScale {
  private key = '';
  private context = '';
  private controller?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private range?: [number, number];
  private cache = new Map<string, [number, number] | undefined>();
  constructor(private read: (asset: MapAsset, bounds: number[], signal: AbortSignal) => Promise<number[]>,
    private changed: (state: ViewportScaleState) => void) {}

  update(request?: ScaleRequest) {
    const references = request?.references.map(r => [referenceKey(r.asset), r.percentile, r.step]);
    const key = request ? JSON.stringify([request.variable, request.kind, request.bounds, references]) : '';
    if (key === this.key) return;
    this.key = key; this.controller?.abort(); clearTimeout(this.timer);
    if (!request) { this.context = ''; this.range = undefined; this.changed({ state: 'published' }); return; }
    const context = JSON.stringify([request.variable, request.kind, request.kind === 'difference' ? references : null]);
    if (this.context !== context) this.range = undefined;
    this.context = context;
    if (this.cache.has(key)) { this.range = this.cache.get(key); this.changed({ state: this.range ? 'local' : 'empty', range: this.range }); return; }
    // Keep a nearby view's range while updating, but never a different mode or
    // date pair's range. Empty or failed samples restore the published range.
    this.changed({ state: 'loading', range: this.range });
    const controller = new AbortController(); this.controller = controller;
    this.timer = setTimeout(async () => {
      try {
        let range: [number, number] | undefined;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
        for (const reference of request.references) {
          const values = await this.read(reference.asset, request.bounds, signal);
          signal.throwIfAborted();
          const local = localRange(values, request.kind, reference.percentile, reference.step);
          if (local) range = range ? [Math.min(range[0], local[0]), Math.max(range[1], local[1])] : local;
        }
        if (controller.signal.aborted || key !== this.key) return;
        this.range = range;
        this.cache.set(key, this.range);
        if (this.cache.size > 16) this.cache.delete(this.cache.keys().next().value!);
        this.changed({ state: this.range ? 'local' : 'empty', range: this.range });
      } catch {
        if (controller.signal.aborted || key !== this.key) return;
        this.range = undefined; this.changed({ state: 'error' });
      }
    }, 300);
  }
  dispose() { this.controller?.abort(); clearTimeout(this.timer); this.cache.clear(); }
}
