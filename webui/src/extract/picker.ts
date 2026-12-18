import type { Dataset, Field } from './catalogue';
import { spatialInfo, type DataType } from './spatial';

export const allSources = 'All sources';
export const allDatasets = 'All datasets';

const normalize = (value: string) => value.normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '');
const height = /^\d+(?:\.\d+)?m$/;

export function tokenize(search: string): string[] {
  return search.trim().toLowerCase().replace(/(\d)\s+m\b/g, '$1m').split(/\s+/)
    .map(t => height.test(t) ? t : normalize(t)).filter(Boolean);
}

// The climate catalogue alone has thousands of fields. Reuse the normalized
// text across keystrokes and across the dataset and variable pickers.
const fieldText = new WeakMap<Field, string>();
export function matchesField(field: Field, terms: string[]): boolean {
  let text = fieldText.get(field);
  if (text === undefined) {
    text = normalize([field.id, field.name, field.level, field.group, field.shortName].join(' '));
    fieldText.set(field, text);
  }
  return terms.every(t => {
    if (!height.test(t)) return text.includes(t);
    // A search for 10 m must not also include 110 m or 10 mb.
    const level = field.level?.toLowerCase().replace(/\s/g, '');
    if (level && height.test(level)) return level === t;
    return [...field.name.matchAll(/(?:^|[^\d.])(\d+(?:\.\d+)?)\s*m\b/gi)].some(m => m[1] + 'm' === t);
  });
}

type Option = { dataset: Dataset; filter: string };
type Row = { dataset: Dataset; choices: Option[] };

export function searchDatasets(datasets: Dataset[], sections: Record<string, string>, source: string, query: string,
    type: DataType | '' = '', resolution = '') {
  const terms = tokenize(query);
  const rows = new Map<string, Row>();
  const counts: Record<string, number> = {};
  for (const d of datasets) {
    if (source !== allSources && source !== d.provider) continue;
    const info = spatialInfo(d);
    if (type && info.type !== type) continue;
    if (resolution && !info.resolutions.includes(resolution)) continue;
    const multipleGrids = info.resolutions.length > 1;
    const title = normalize([d.key, d.name, multipleGrids ? '' : info.grid, d.cat, d.source,
      d.keywords, sections[d.cat], d.kind].join(' '));
    // Pass just the variable part of e.g. "HRDPS wind 40 m" to the next step.
    const rest = terms.filter(t => height.test(t) || !title.includes(t));
    // RDPA and CanSIPS collection IDs encode their grid. Forward the selected
    // size so the first suggested collection also uses the requested spacing.
    if (resolution && multipleGrids) rest.push(normalize(resolution));
    if (rest.length && !d.vars.some(v => matchesField(v, rest))) continue;
    if (!rows.has(d.row)) {
      rows.set(d.row, { dataset: d, choices: [] });
      counts[d.cat] = (counts[d.cat] ?? 0) + 1;
    }
    rows.get(d.row)!.choices.push({ dataset: d, filter: rest.join(' ') });
  }
  // Keep all sources of the same model together, including in search results.
  const order = Object.keys(sections);
  const matches = [...rows.values()].sort((a, b) => order.indexOf(a.dataset.cat) - order.indexOf(b.dataset.cat));
  counts[allDatasets] = rows.size;
  return { rows: matches, counts };
}
