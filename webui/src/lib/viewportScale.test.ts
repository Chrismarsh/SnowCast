import { afterEach, expect, it, vi } from 'vitest';
import type { Asset, Variable } from './types';
import { framesForDay, type ProjectCatalogue } from './projects';
import { differenceAsset } from './difference';
import { initialScale, localUpper, localRange, scaleRequest, ViewportScale, type ScaleRequest, type ViewportScaleState } from './viewportScale';
const asset: Asset = { id: 'new', href: '/latest.tif', datetime: '2026-12-10T23:00:00Z', projection: 'EPSG:4326',
  bounds: [-120, 50, -110, 60], shape: [100, 100], transform: [.1, 0, -120, 0, -.1, 60], nodata: -9999, scale: 1, offset: 0 };
const variable: Variable = { id: 'snowdepthavg', unit: 'm', palette: 'snow', label: 'Depth', title: 'Snow depth', range: [0, 5],
  assets: [{ ...asset, id: 'old', href: '/old.tif', datetime: '2026-12-09T23:00:00Z' }, asset] };
const project = { id: 'test', catalogue: { variables: [variable] } } as ProjectCatalogue;
const request: ScaleRequest = { variable: 'snowdepthavg', kind: 'snow', bounds: [-119, 51, -118, 52], references: [{ asset, percentile: 95, step: .5 }] };
afterEach(() => vi.useRealTimers());

it('uses the latest actual project asset and its statistical settings, independent of displayed dates', () => {
  const v = { ...variable, range_policy: { percentile: 90, step_m: .1 } };
  const p = { ...project, catalogue: { ...project.catalogue, variables: [v] } };
  const result = scaleRequest([p], variable, request.bounds, 10, 'value', 'local')!;
  expect(result.references).toEqual([{ asset, percentile: 90, step: .1 }]);
  expect(scaleRequest([project], variable, request.bounds, 9, 'value', 'local')!.references[0].step).toBe(.5);
});
it('uses the published range for overview, opt-out, unsupported units, absent pairs and empty views', () => {
  expect(scaleRequest([project], variable, request.bounds, 8.99, 'value', 'local')).toBeUndefined();
  expect(scaleRequest([project], variable, request.bounds, 12, 'difference', 'local')).toBeUndefined();
  expect(scaleRequest([project], variable, request.bounds, 12, 'value', 'published')).toBeUndefined();
  expect(scaleRequest([project], { ...variable, unit: 'cm' }, request.bounds, 12, 'value', 'local')).toBeUndefined();
  expect(scaleRequest([project], variable, [0, 0, 1, 1], 12, 'value', 'local')).toBeUndefined();
});
it('uses latest signed temperature values and actual selected project pairs with finer change steps', () => {
  const t = { ...variable, id: 't', unit: '°C', palette: 'temperature' as const };
  const p = { ...project, catalogue: { ...project.catalogue, variables: [t] } };
  expect(scaleRequest([p], t, request.bounds, 10, 'value', 'local')).toMatchObject({ kind: 'temperature', references: [{ asset, step: 1, percentile: 95 }] });
  for (const [id, unit, step] of [['swe', 'mm', 10], ['snowdepthavg', 'm', .1], ['t', '°C', 1]] as const) {
    const v = { ...variable, id, unit };
    const project = { ...p, catalogue: { ...p.catalogue, variables: [v] } };
    const frames = framesForDay([project], v, asset.datetime, v.assets[0].datetime).frames;
    const result = scaleRequest([project], v, request.bounds, 10, 'difference', 'local', frames)!;
    expect(result.kind).toBe('difference');
    expect(result.references[0]).toMatchObject({ asset: { difference: { from: v.assets[0], to: asset } }, step });
    expect(scaleRequest([project], v, request.bounds, 10, 'difference', 'local', [])).toBeUndefined();
  }
});
it('keeps negative and zero temperatures, rejects both tails and rounds outward without forcing zero into the range', () => {
  expect(localRange([-1000, ...Array(40).fill(-12.4), ...Array(40).fill(-5.2), 1000, NaN], 'temperature', 95, 1)).toEqual([-13, -5]);
  expect(localRange([-2.4, 0, 4.2, Infinity], 'temperature', 95, 1)).toEqual([-3, 5]);
  expect(localRange([0, 0], 'temperature', 95, 1)).toEqual([-1, 1]);
  expect(localRange([-8, -8], 'temperature', 95, 1)).toEqual([-9, -7]);
  expect(localRange([NaN, Infinity], 'temperature', 95, 1)).toBeUndefined();
});
it('scales signed changes symmetrically, ignores unchanged cells for the percentile and handles no change', () => {
  const values = [...Array(1000).fill(0), ...Array(99).fill(-.24), 500, NaN];
  expect(localRange(values, 'difference', 95, .1)).toEqual([-.3, .3]);
  expect(localRange(values.map(v => -v), 'difference', 95, .1)).toEqual([-.3, .3]);
  expect(localRange([0, 0, NaN], 'difference', 95, 10)).toEqual([-10, 10]);
  expect(localRange([NaN], 'difference', 95, 1)).toBeUndefined();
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
it('combines both temperature endpoints across projects and clears the old range when entering Difference', async () => {
  vi.useFakeTimers();
  const read = vi.fn().mockResolvedValueOnce([-12, -4]).mockResolvedValueOnce([-6, 2]).mockResolvedValueOnce([-.24, .1]);
  const changed = vi.fn(), scale = new ViewportScale(read, changed);
  scale.update({ ...request, variable: 't', kind: 'temperature', references: [
    { asset, percentile: 95, step: 1 }, { asset: { ...asset, id: 'second' }, percentile: 95, step: 1 },
  ] });
  await vi.advanceTimersByTimeAsync(300);
  expect(changed).toHaveBeenLastCalledWith({ state: 'local', range: [-12, 2] });
  scale.update({ ...request, kind: 'difference', references: [{ asset: differenceAsset(variable.assets[0], asset), percentile: 95, step: .1 }] });
  expect(changed).toHaveBeenLastCalledWith({ state: 'loading', range: undefined });
  await vi.advanceTimersByTimeAsync(300);
  expect(changed).toHaveBeenLastCalledWith({ state: 'local', range: [-.3, .3] });
  scale.dispose();
});
it('keys both difference dates and their physical metadata, rejects a stale pair and caches a settled pair', async () => {
  vi.useFakeTimers();
  const pending: ((values: number[]) => void)[] = [];
  const read = vi.fn(() => new Promise<number[]>(resolve => pending.push(resolve)));
  const changed = vi.fn(), scale = new ViewportScale(read, changed);
  const comparison = (from: Asset): ScaleRequest => ({ ...request, kind: 'difference', references: [{ asset: differenceAsset(from, asset), percentile: 95, step: .1 }] });
  const first = comparison(variable.assets[0]), second = comparison({ ...variable.assets[0], offset: 10 });
  scale.update(first); await vi.advanceTimersByTimeAsync(300);
  scale.update(second); await vi.advanceTimersByTimeAsync(300);
  pending[1]([.24]); await vi.advanceTimersByTimeAsync(0);
  pending[0]([100]); await vi.advanceTimersByTimeAsync(0);
  expect(changed).toHaveBeenLastCalledWith({ state: 'local', range: [-.3, .3] });
  scale.update(first);
  expect(changed).toHaveBeenLastCalledWith({ state: 'loading', range: undefined });
  scale.update(second);
  expect(changed).toHaveBeenLastCalledWith({ state: 'local', range: [-.3, .3] });
  expect(read).toHaveBeenCalledTimes(2); scale.dispose();
});
