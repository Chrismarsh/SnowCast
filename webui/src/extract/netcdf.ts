import type { Asset } from '../lib/types';
import type { GeoProduct } from './geometFields';

export const api = '/api/exports';

type Selection =
  | { source: 'snowcast'; project: string; bounds: number[]; fields: { id: string; assets: string[] }[] }
  | { source: GeoProduct; run: string | null; convert: boolean; bounds: number[];
      fields: { id: string; times: string[]; previous: string | null }[] };

export type ExportPlan = {
  body: string; bytes: number; reason?: string; variables: number; times: number; size: [number, number] | null;
};
export type Job = {
  id: string; state: 'queued' | 'running' | 'ready' | 'failed';
  done: number; total: number; position?: number; error?: string;
};
export class JobUnavailable extends Error {}

// Include all cells touched by the selection, including partial border cells.
export function clippedSize(asset: Asset, [west, south, east, north]: number[]): [number, number] | null {
  const [dx, , x, , dy, y] = asset.transform;
  if (asset.projection !== 'EPSG:4326' || dx <= 0 || dy >= 0) return null;
  const [rows, cols] = asset.shape;
  return [
    Math.min(cols, Math.ceil((east - x) / dx)) - Math.max(0, Math.floor((west - x) / dx)),
    Math.min(rows, Math.ceil((south - y) / dy)) - Math.max(0, Math.floor((north - y) / dy)),
  ];
}

// A sparse selection still writes a rectangular float32 array per variable.
// Check the same budgets again on the server before starting any work.
export function planExport(request: Selection, size: [number, number] | null, times: number, count: number): ExportPlan {
  const bytes = size ? size[0] * size[1] * request.fields.length * times * 4 : 0;
  const body = JSON.stringify(request);
  let reason: string | undefined;
  if (!size || size.some(n => n <= 0)) reason = 'Direct download is unavailable for this grid.';
  else if (request.source !== 'snowcast' && count > 60) reason = 'Direct downloads allow up to 60 GeoMet requests.';
  else if (bytes > 25 * 1024 ** 2) reason = 'This selection exceeds the 25 MiB uncompressed limit.';
  else if (new TextEncoder().encode(body).length > 128 * 1024) reason = 'Too many files for a direct download.';
  return { body, bytes, reason, variables: request.fields.length, times, size };
}

// A static deployment may return a 404 or an HTML fallback. Keep both scripts available.
export async function exportsEnabled(signal: AbortSignal): Promise<boolean> {
  try {
    const res = await fetch(api, { mode: 'same-origin', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
    return res.ok && (await res.json())?.enabled === true;
  } catch {
    return false;
  }
}

export async function requestJob(signal: AbortSignal, body: string, id?: string): Promise<Job> {
  const res = await fetch(id ? `${api}/${id}` : api, {
    mode: 'same-origin', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    ...(!id && { method: 'POST', body, headers: { 'Content-Type': 'application/json' } }),
  });
  const job = await res.json().catch(() => null);
  if (!res.ok || job?.state === 'failed') {
    const Failure = res.status === 404 || job?.state === 'failed' ? JobUnavailable : Error;
    throw new Failure(job?.error || 'The server could not prepare this file.');
  }
  if (typeof job?.id !== 'string' || !/^[a-f0-9]{32}$/.test(job.id) || (id && job.id !== id) ||
      !['queued', 'running', 'ready'].includes(job.state)) {
    throw new Error('Unexpected download service response.');
  }
  return job;
}

// The host permits a single active transfer. Check for a busy response before
// starting a browser download so an error page can never replace the map.
export async function fetchFile(id: string, signal: AbortSignal) {
  const res = await fetch(`${api}/${id}/file`, {
    mode: 'same-origin', cache: 'no-store', signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
  });
  if (!res.ok) {
    const reply = await res.json().catch(() => null);
    if (res.status === 404) throw new JobUnavailable(reply?.error || 'This file has expired.');
    throw new Error(reply?.error || 'Could not transfer the file. Please retry.');
  }
  if (!res.headers.get('Content-Type')?.startsWith('application/x-netcdf')) {
    throw new Error('The server did not return a NetCDF file.');
  }
  return res.blob();
}
