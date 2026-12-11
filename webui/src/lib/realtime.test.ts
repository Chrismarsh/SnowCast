import { expect, it } from 'vitest';
import { nearbyStations, observationCSV, observationTime, parseIndex, parseStation, staleObservation, type SnowStation, type StationData } from './stations';

const station: SnowStation = { id: 'live', name: 'Live', lon: -115, lat: 51, elevation: null, agency: 'CFH', method: 'Telemetry', automated: true, first: '2026-12-11', last: '2026-12-11', counts: { swe: 1, depth: 1 }, href: 'stations/live-ab12.json.gz' };
const bins = Array.from({ length: 24 }, (_, bin) => ({ bin, years: 0, first: null, last: null, q25: null, median: null, q75: null, samples: [] }));
const data: StationData = { version: 1, id: 'live', records: [['2026-12-11', 0, .5, '', '', '', '']], seasonal: { swe: bins, depth: bins }, observed_at: { '2026-12-11': { swe: '2026-12-11T22:00:00Z', depth: '2026-12-11T21:00:00Z' } } };

it('orders nearby stations by distance, respecting variable availability and radius', () => {
  const farther = { ...station, id: 'farther', lat: 51.1 };
  const noSWE = { ...station, id: 'depth-only', lat: 51.001, counts: { swe: 0, depth: 4 } };
  const distant = { ...station, id: 'outside', lat: 60 };
  expect(nearbyStations([farther, distant, noSWE, station], station, 'swe').map(c => c.station.id)).toEqual(['live', 'farther']);
  expect(nearbyStations([farther, distant, noSWE, station], station, 'depth').map(c => c.station.id)).toEqual(['live', 'depth-only', 'farther']);
});
it('preserves independent observation times, zeros and timestamps in downloads', () => {
  expect(parseStation(data, 'live')).toEqual(data);
  expect(observationTime(data, data.records[0], 'swe')).toBe('2026-12-11T22:00:00Z');
  expect(observationTime(data, data.records[0], 'depth')).toBe('2026-12-11T21:00:00Z');
  expect(observationCSV(station, data)).toContain('swe_observed_at_utc,depth_observed_at_utc');
  expect(observationCSV(station, data)).toContain('"0","0.5"');
  expect(observationCSV(station, data)).toContain('"2026-12-11T22:00:00Z","2026-12-11T21:00:00Z"');
  expect(() => parseStation({ ...data, observed_at: { '2026-12-11': { swe: '2026-12-12T00:00:00Z' } } }, 'live')).toThrow('timestamp');
});
it('permits live stations without readings without weakening historical date validation', () => {
  const index = { version: 1, dataset: { kind: 'realtime', source_url: 'https://example.org' }, minimum_years: 10, stations: [{ ...station, first: null, last: null, counts: { swe: 0, depth: 0 } }] };
  expect(parseIndex(index).stations[0].last).toBeNull();
  expect(() => parseIndex({ ...index, dataset: { doi: 'https://example.org' } })).toThrow();
  expect(staleObservation(null)).toBe(true);
  expect(staleObservation('2026-12-11T21:00:00Z', Date.parse('2026-12-12T21:00:00Z'))).toBe(false);
  expect(staleObservation('2026-12-11T21:00:00Z', Date.parse('2026-12-14T21:00:00Z'))).toBe(true);
});
