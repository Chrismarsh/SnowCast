import type { Asset, Variable } from './types';
import type { ProjectCatalogue } from './projects';

export const LOCAL_SCALE_MIN_ZOOM = 9;
export const SCALE_STORAGE_KEY = 'snowcast-colour-scale';
export type ScalePreference = 'local' | 'published';
export function initialScale(requested: string | null, saved: string | null): ScalePreference {
  const valid = (v: string | null): v is ScalePreference => v === 'local' || v === 'published';
  return valid(requested) ? requested : valid(saved) ? saved : 'local';
}
export interface ScaleReference { asset: Asset; percentile: number; step: number }
export interface ScaleRequest { variable: string; bounds: number[]; references: ScaleReference[] }
export interface ViewportScaleState {
  state: 'published' | 'loading' | 'local' | 'empty' | 'error';
  range?: [number, number];
}
const intersects = (a: number[], b: number[]) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];

/** Use a fixed reference date per project, independent of playback/selection.
 * All visible projects share the largest of their local percentile bounds.
 */
export function scaleRequest(projects: ProjectCatalogue[], variable: Variable | undefined, bounds: number[] | undefined,
  zoom: number, mode: string, preference: ScalePreference): ScaleRequest | undefined {
  if (preference !== 'local' || mode !== 'value' || zoom < LOCAL_SCALE_MIN_ZOOM || !bounds || bounds.length !== 4 ||
      !bounds.every(Number.isFinite) || bounds[0] >= bounds[2] || bounds[1] >= bounds[3] || !variable ||
      !((variable.id === 'swe' && variable.unit === 'mm') || (variable.id === 'snowdepthavg' && variable.unit === 'm'))) return;
  const references: ScaleReference[] = [];
  for (const project of projects) {
    const v = project.catalogue.variables.find(v => v.id === variable.id);
    const asset = v?.assets.at(-1);
    if (!asset || !intersects(bounds, asset.bounds)) continue;
    const percentile = v?.range_policy?.percentile;
    const step = variable.id === 'swe' ? v?.range_policy?.step_mm : v?.range_policy?.step_m;
    references.push({ asset,
      percentile: typeof percentile === 'number' && Number.isFinite(percentile) && percentile > 0 && percentile <= 100 ? percentile : 95,
      step: typeof step === 'number' && Number.isFinite(step) && step > 0 ? step : variable.id === 'swe' ? 200 : .5 });
  }
  return references.length ? { variable: variable.id, bounds: [...bounds], references } : undefined;
}

/** Nearest-rank percentile of positive physical values; round up to stable steps.
 * Unlike publication, the project's minimum upper limit is not a local floor.
 */
export function localUpper(values: number[], percentile: number, step: number): number | undefined {
  const positive = values.filter(v => Number.isFinite(v) && v > 0).sort((a, b) => a - b);
  if (!positive.length) return;
  const value = positive[Math.ceil(positive.length * percentile / 100) - 1];
  const ratio = value / step;
  return Number((Math.max(1, Math.ceil(ratio - 1e-12 * Math.max(1, ratio))) * step).toPrecision(12));
}

/** Debounce map movement and discard stale/aborted work. Changes of date do not
 * enter the request key, so playback never rescales halfway through a sequence.
 */
export class ViewportScale {
  private key = '';
  private variable = '';
  private controller?: AbortController;
  private timer?: ReturnType<typeof setTimeout>;
  private range?: [number, number];
  private cache = new Map<string, [number, number] | undefined>();
  constructor(private read: (asset: Asset, bounds: number[], signal: AbortSignal) => Promise<number[]>,
    private changed: (state: ViewportScaleState) => void) {}

  update(request?: ScaleRequest) {
    const key = request ? JSON.stringify([request.variable, request.bounds,
      request.references.map(r => [r.asset.href, r.asset.transform, r.asset.shape, r.asset.nodata, r.asset.scale, r.asset.offset, r.percentile, r.step])]) : '';
    if (key === this.key) return;
    this.key = key; this.controller?.abort(); clearTimeout(this.timer);
    if (!request) { this.variable = ''; this.range = undefined; this.changed({ state: 'published' }); return; }
    if (this.variable !== request.variable) this.range = undefined;
    this.variable = request.variable;
    if (this.cache.has(key)) { this.range = this.cache.get(key); this.changed({ state: this.range ? 'local' : 'empty', range: this.range }); return; }
    // Retain the previous local range while a nearby view updates; label it as
    // updating. A failed/empty sample always falls back to the published range.
    this.changed({ state: 'loading', range: this.range });
    const controller = new AbortController(); this.controller = controller;
    this.timer = setTimeout(async () => {
      try {
        let upper: number | undefined;
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
        // Sequential project reads bound network and decode memory use.
        for (const reference of request.references) {
          const values = await this.read(reference.asset, request.bounds, signal);
          signal.throwIfAborted();
          const bound = localUpper(values, reference.percentile, reference.step);
          if (bound !== undefined) upper = Math.max(upper ?? 0, bound);
        }
        if (controller.signal.aborted || key !== this.key) return;
        this.range = upper === undefined ? undefined : [0, upper];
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
