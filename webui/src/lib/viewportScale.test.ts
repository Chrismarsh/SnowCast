import { afterEach, expect, it, vi } from 'vitest';
import type { Asset, Variable } from './types';
import type { ProjectCatalogue } from './projects';
import { initialScale, localUpper, scaleRequest, ViewportScale, type ScaleRequest, type ViewportScaleState } from './viewportScale';
const asset: Asset = { id: 'new', href: '/latest.tif', datetime: '2026-12-10T23:00:00Z', projection: 'EPSG:4326',
  bounds: [-120, 50, -110, 60], shape: [100, 100], transform: [.1, 0, -120, 0, -.1, 60], nodata: -9999, scale: 1, offset: 0 };
const variable: Variable = { id: 'snowdepthavg', unit: 'm', palette: 'snow', label: 'Depth', title: 'Snow depth', range: [0, 5],
  assets: [{ ...asset, id: 'old', href: '/old.tif', datetime: '2026-12-09T23:00:00Z' }, asset] };
const project = { id: 'test', catalogue: { variables: [variable] } } as ProjectCatalogue;
const request: ScaleRequest = { variable: 'snowdepthavg', bounds: [-119, 51, -118, 52], references: [{ asset, percentile: 95, step: .5 }] };
afterEach(() => vi.useRealTimers());

it('uses the latest actual project asset and its statistical settings, independent of displayed dates', () => {
  const v = { ...variable, range_policy: { percentile: 90, step_m: .1 } };
  const p = { ...project, catalogue: { ...project.catalogue, variables: [v] } };
  const result = scaleRequest([p], variable, request.bounds, 10, 'value', 'local')!;
  expect(result.references).toEqual([{ asset, percentile: 90, step: .1 }]);
  expect(scaleRequest([project], variable, request.bounds, 9, 'value', 'local')!.references[0].step).toBe(.5);
});
it('uses the published range for overview, temperature, difference, opt-out and empty views', () => {
  expect(scaleRequest([project], variable, request.bounds, 8.99, 'value', 'local')).toBeUndefined();
  expect(scaleRequest([project], variable, request.bounds, 12, 'difference', 'local')).toBeUndefined();
  expect(scaleRequest([project], variable, request.bounds, 12, 'value', 'published')).toBeUndefined();
  expect(scaleRequest([project], { ...variable, id: 't', unit: '°C' }, request.bounds, 12, 'value', 'local')).toBeUndefined();
  expect(scaleRequest([project], variable, [0, 0, 1, 1], 12, 'value', 'local')).toBeUndefined();
});
it('excludes snow-free/invalid values and rounds the positive-cell percentile in physical steps', () => {
  expect(localUpper([...Array(1000).fill(0), ...Array(99).fill(.24), 500, NaN, Infinity, -1], 95, .1)).toBe(.3);
  expect(localUpper([0, NaN, -1], 95, .5)).toBeUndefined();
  expect(localUpper([.1, .2, .3], 100, .1)).toBe(.3);
  expect(localUpper([201], 95, 200)).toBe(400);
});
it('gives shared links precedence over saved choices, with local scaling enabled by default', () => {
  expect(initialScale(null, null)).toBe('local');
  expect(initialScale(null, 'published')).toBe('published');
  expect(initialScale('local', 'published')).toBe('local');
  expect(initialScale('published', 'local')).toBe('published');
});
it('debounces panning, shares the maximum visible-project bound and reuses settled views', async () => {
  vi.useFakeTimers();
  const read = vi.fn(async (a: Asset) => [a.id === 'new' ? .2 : 1.2]);
  const changed = vi.fn(); const scale = new ViewportScale(read, changed);
  scale.update(request); scale.update({ ...request, bounds: [-118, 51, -117, 52] });
  const next = { ...request, references: [...request.references, { ...request.references[0], asset: { ...asset, id: 'second', href: '/second.tif' } }] };
  scale.update(next); await vi.advanceTimersByTimeAsync(300);
  expect(read).toHaveBeenCalledTimes(2);
  expect(changed).toHaveBeenLastCalledWith({ state: 'local', range: [0, 1.5] });
  scale.update(next); await vi.advanceTimersByTimeAsync(500); expect(read).toHaveBeenCalledTimes(2);
  scale.update(); expect(changed).toHaveBeenLastCalledWith({ state: 'published' });
  scale.update(next); expect(read).toHaveBeenCalledTimes(2);
  expect(changed).toHaveBeenLastCalledWith({ state: 'local', range: [0, 1.5] }); scale.dispose();
});
it('ignores a stale result after another pan or opt-out', async () => {
  vi.useFakeTimers();
  const pending: ((v: number[]) => void)[] = [];
  const read = vi.fn(() => new Promise<number[]>(resolve => pending.push(resolve)));
  const states: ViewportScaleState[] = []; const scale = new ViewportScale(read, s => states.push(s));
  scale.update(request); await vi.advanceTimersByTimeAsync(300);
  scale.update({ ...request, bounds: [-118, 51, -117, 52] }); await vi.advanceTimersByTimeAsync(300);
  pending[1]([.2]); await vi.advanceTimersByTimeAsync(0);
  pending[0]([100]); await vi.advanceTimersByTimeAsync(0);
  expect(states.at(-1)).toEqual({ state: 'local', range: [0, .5] });
  scale.update(); expect(states.at(-1)).toEqual({ state: 'published' }); scale.dispose();
});
it('falls back for all-zero/missing samples or a failed project rather than applying a partial estimate', async () => {
  vi.useFakeTimers(); const changed = vi.fn();
  const read = vi.fn().mockResolvedValueOnce([0, NaN]).mockRejectedValueOnce(new Error('503'));
  const scale = new ViewportScale(read, changed);
  scale.update(request); await vi.advanceTimersByTimeAsync(300);
  expect(changed).toHaveBeenLastCalledWith({ state: 'empty', range: undefined });
  scale.update({ ...request, bounds: [-118, 51, -117, 52] }); await vi.advanceTimersByTimeAsync(300);
  expect(changed).toHaveBeenLastCalledWith({ state: 'error' }); scale.dispose();
});
