import { describe, expect, it } from 'vitest';
import { externalDatasets, landProduct, sections, type CoverageIndex } from './catalogue';
import { geoFields } from './geometFields';

const now = new Date('2026-12-16T20:00:00Z');
const index: CoverageIndex = {
  checked: now.toISOString(),
  archive: ['2026-10-26', '2026-12-16'],
  weather: { 'GeoMet:HRDPS': ['2026-12-13', '2026-12-16'] },
};
const datasets = externalDatasets(index, now);

describe('extract catalogue', () => {
  it('keeps the complete inventory searchable and all HPFX fields within 40 m', () => {
    expect(new Set(datasets.map(d => d.id)).size).toBe(datasets.length);
    const counts: Record<string, number> = {};
    const levels = new Set<string>();
    for (const d of datasets) {
      expect(Object.hasOwn(sections, d.cat)).toBe(true);
      expect(d.description, d.id).toBeTruthy();
      expect(new URL(d.documentation).protocol, d.id).toBe('https:');
      expect(d.coverage.short && d.coverage.detail, d.id).toBeTruthy();
      expect(d.vars.length, d.id).toBeGreaterThan(0);
      expect(new Set(d.vars.map(v => v.id)).size, d.id).toBe(d.vars.length);
      expect(d.vars.every(v => v.id && v.name && v.group), d.id).toBe(true);
      counts[d.source] = (counts[d.source] ?? 0) + d.vars.length;
      if (d.provider === 'HPFX') d.vars.forEach(v => levels.add(v.level!.toLowerCase()));
      const product = landProduct(d);
      if (product) {
        const curated = d.vars.filter(v => v.land || product === 'HRDPA');
        expect(curated.map(f => f.id).sort()).toEqual(geoFields(product).map(f => f.id).sort());
      }
    }
    expect(counts).toEqual({ GeoMet: 6123, 'GeoMet Climate': 8534, 'GeoMet API': 104, HPFX: 1613, Datamart: 15 });
    expect(levels).toEqual(new Set(['surface', '1.5 m', '2 m', '10 m', '40 m']));
  });

  it('pairs models by grid and keeps lead times separate from run dates', () => {
    const hrdps = datasets.filter(d => d.row === 'GeoMet:HRDPS');
    expect(hrdps.map(d => d.source)).toEqual(['GeoMet', 'HPFX']);
    expect(hrdps.map(d => d.coverage.short)).toEqual(['13–16 Dec 2026', '26 Oct–16 Dec 2026']);
    expect(hrdps.every(d => d.coverage.lead === '48 h')).toBe(true);
    for (const d of datasets) {
      const row = datasets.filter(v => v.row === d.row);
      expect(new Set(row.map(v => v.res)).size, d.id).toBe(1);
      expect(new Set(row.map(v => v.provider)).size, d.id).toBe(row.length);
    }
  });

  it('does not present old or malformed time indexes as current availability', () => {
    const old = externalDatasets(index, new Date('2027-01-01'));
    expect(old[0].coverage.short).toBe('About 4 days');
    const fallback = externalDatasets(undefined, now);
    const broken = externalDatasets({ ...index, archive: ['invalid', '2026-01-01'] }, now);
    expect(broken.find(d => d.id === 'HPFX:HRDPS')?.coverage)
      .toEqual(fallback.find(d => d.id === 'HPFX:HRDPS')?.coverage);
  });
});
