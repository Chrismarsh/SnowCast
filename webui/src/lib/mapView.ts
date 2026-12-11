export interface MapViewState { lon: number; lat: number; zoom: number; pitch?: number; bearing?: number }
export const MAP_MAX_ZOOM = 17;
// Web Mercator's latitude limit, rounded to the URL coordinate precision.
const MAX_LATITUDE = 85.051129;

/** View coordinates are separate from lon/lat, which identify a sampled point. */
export function readMapView(params: URLSearchParams): MapViewState | undefined {
  const values = ['viewLon', 'viewLat', 'zoom'].map(key => params.get(key));
  if (values.some(value => value === null || value.trim() === '')) return;
  const [lon, lat, zoom] = values.map(Number);
  if (![lon, lat, zoom].every(Number.isFinite) || Math.abs(lon) > 180 ||
      Math.abs(lat) > MAX_LATITUDE || zoom < 0 || zoom > MAP_MAX_ZOOM) return;
  const pitch = Number(params.get('pitch')), bearing = Number(params.get('bearing'));
  return { lon, lat, zoom,
    ...(params.has('pitch') && Number.isFinite(pitch) && pitch >= 0 && pitch <= 60 ? { pitch } : {}),
    ...(params.has('bearing') && Number.isFinite(bearing) && Math.abs(bearing) <= 180 ? { bearing } : {}) };
}

export function mapViewParams(params: URLSearchParams, view: MapViewState) {
  params.set('viewLon', view.lon.toFixed(6));
  params.set('viewLat', view.lat.toFixed(6));
  params.set('zoom', view.zoom.toFixed(4));
  for (const key of ['pitch', 'bearing'] as const) {
    if (view[key] !== undefined) params.set(key, view[key]!.toFixed(2));
    else params.delete(key);
  }
}
