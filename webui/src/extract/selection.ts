import Polygon, { fromExtent } from 'ol/geom/Polygon';
import { containsExtent, getArea, getIntersection } from 'ol/extent';
import { assertAligned } from '../lib/difference';
import { loadProjects, parseSite } from '../lib/projects';
import type { Catalogue } from '../lib/types';
import { cogSnippet } from './cogs';
import type { GeoSeries } from './geometSnippet';
import { cogRSnippet } from './cogsR';
import { clippedSize, planExport, type ExportPlan } from './netcdf';
import { hrdpsOutline, hrdpsSnippet, hrdpsVariables } from './hrdps';
import { hrdpsRSnippet } from './hrdpsR';

export const dayMs = 86_400_000;
export const dateKey = (time: number | string) => new Date(time).toISOString().slice(0, 10);
export type Period = { min: string; max: string };
export type Selection = { ids: string[]; bounds: number[]; start: string; end: string };
export type ScriptLanguage = 'Python' | 'R';
// Preserve the validated window for opening individual source grids in QGIS.
export type RegionalGrid = {
  series: GeoSeries[]; run: string | null; bounds: number[]; size: [number, number];
  bands?: Record<string, number>; offset?: number;
};
export type Result = {
  code?: string; rCode?: string; error?: string; count?: number; notes?: string[]; plan?: ExportPlan; grid?: RegionalGrid;
};

// Read only JSON through the subdomain. Both scripts use the public COG URLs.
export async function readCatalogues(siteURL: URL, publicRoot: string, signal: AbortSignal) {
  const response = await fetch(siteURL, { cache: 'no-cache', signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]) });
  if (!response.ok) throw new Error(`Site manifest returned HTTP ${response.status}`);
  const site = parseSite(await response.json(), siteURL.href);
  const result = await loadProjects(site, signal);
  if (!result.projects.length) throw new Error(result.warnings.join(' · ') || 'No published projects.');
  const localRoot = new URL('.', siteURL).href;
  for (const project of result.projects) {
    for (const variable of project.catalogue.variables) {
      for (const asset of variable.assets) {
        // loadProjects gives map tiles a composite cache key. Submit only the
        // original ID from the published catalogue, never the public URL.
        asset.id = JSON.parse(asset.id)[1];
        if (asset.href.startsWith(localRoot)) {
          asset.href = new URL(asset.href.slice(localRoot.length), publicRoot).href;
        }
      }
    }
  }
  return result;
}

export function period(catalogue: Catalogue): Period {
  const dates = catalogue.variables.flatMap(v => v.assets.map(a => dateKey(a.datetime))).sort();
  return { min: dates[0], max: dates.at(-1)! };
}

const rockies = [-117.7, 50.65, -115.2, 51.95];
export function defaultRegion(domain: number[]): number[] {
  if (containsExtent(domain, rockies)) return [...rockies];
  const [west, south, east, north] = domain;
  const dx = (east - west) * .39, dy = (north - south) * .35;
  return [west + dx, south + dy, east - dx, north - dy].map(n => +n.toFixed(5));
}

export function validRegion(b: number[]) {
  return b.length === 4 && b.every(Number.isFinite) && b[0] >= -180 && b[2] <= 180 &&
    b[1] >= -85 && b[3] <= 85 && b[0] < b[2] && b[1] < b[3];
}

export const hrdpsDomain = new Polygon([hrdpsOutline]);

function validDay(value: string) {
  return Number.isFinite(Date.parse(value)) && dateKey(value) === value;
}

export function buildRequest({ ids, bounds, start, end }: Selection, dates: Period, catalogue?: Catalogue): Result {
  if (!validRegion(bounds)) return { error: 'Enter a valid region with west < east and south < north.' };
  const outside = { error: 'The region is outside this grid. Move the box or reset the region.' };
  const partial = 'Only the part inside the grid will be included.';
  if (!ids.length) return { error: 'Select at least one variable.' };
  if (!validDay(start) || !validDay(end) || end < start) return { error: 'Choose a valid start and end date in order.' };
  if (start < dates.min || end > dates.max) return { error: `Choose dates between ${dates.min} and ${dates.max} UTC.` };

  const notes: string[] = [];
  const days = (Date.parse(end) - Date.parse(start)) / dayMs + 1;
  if (!catalogue) {
    if (ids.some(id => !hrdpsVariables.some(v => v.id === id))) {
      return { error: 'Choose variables available in the HRDPS archive.' };
    }
    if (!hrdpsDomain.intersectsExtent(bounds)) return outside;
    if (!fromExtent(bounds).getCoordinates()[0].every(point => hrdpsDomain.intersectsCoordinate(point))) notes.push(partial);
    return { code: hrdpsSnippet(ids, bounds, start, end), rCode: hrdpsRSnippet(ids, bounds, start, end),
      count: 24 * days * ids.length, notes };
  }

  const assets = [];
  const fields = [];
  const gaps = [];
  for (const id of ids) {
    const variable = catalogue.variables.find(v => v.id === id);
    if (!variable) return { error: 'Choose variables available in this project.' };
    const selected = variable.assets.filter(a => {
      const day = dateKey(a.datetime);
      return start <= day && day <= end;
    });
    if (!selected.length) {
      return { error: `No ${variable.title.toLowerCase()} files in this period. Change dates or deselect this variable.` };
    }
    const available = new Set(selected.map(a => dateKey(a.datetime))).size;
    fields.push({ id, assets: selected.map(a => a.id) });
    if (available < days) gaps.push(`${variable.title} (${available}/${days} days)`);
    assets.push(...selected.map(a => ({ ...a, variable: id, unit: variable.unit })));
  }
  if (gaps.length) notes.push(`Only published snapshots are included. ${gaps.join(', ')}.`);
  try {
    for (const asset of assets) assertAligned(assets[0], asset);
  } catch {
    return { error: 'These files use different grids. Narrow the date range or select one variable.' };
  }
  const grid = assets[0].bounds;
  if (!getArea(getIntersection(grid, bounds))) return outside;
  if (!containsExtent(grid, bounds)) notes.push(partial);
  const times = new Set(assets.map(a => Date.parse(a.datetime)));
  const plan = catalogue.domain && planExport({
    source: 'snowcast', project: catalogue.domain.id, bounds, fields,
  }, clippedSize(assets[0], bounds), times.size, assets.length);
  return { code: cogSnippet(assets, bounds), rCode: cogRSnippet(assets, bounds), count: assets.length, notes, plan };
}
