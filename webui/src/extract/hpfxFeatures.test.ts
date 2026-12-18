import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';
import { hpfxFeatures, hpfxHydrometric } from './hpfxFeatures';

const bounds = [-116, 49, -113, 52];
const station = {
  type: 'Feature', geometry: { type: 'Point', coordinates: [-116, 52, 850] },
  properties: { id: '001', value: [2.5], observations: [1, null, 3] },
};
const outside = { ...station, geometry: { type: 'Point', coordinates: [-118, 52] } };
const collection = (features: unknown[]) => ({ type: 'FeatureCollection', features });
const xml = `<om:ObservationCollection xmlns:om="http://www.opengis.net/om/1.0" xmlns:gml="http://www.opengis.net/gml">
  <om:member id="metadata"><gml:pos/></om:member>
  <om:member id="inside"><gml:pos>51 -115</gml:pos></om:member>
  <om:member id="outside"><gml:pos>53 -115</gml:pos></om:member>
</om:ObservationCollection>`;

for (const lang of ['python', 'r'] as const) {
  const python = lang === 'python';
  const cmd = python ? 'python' : 'Rscript';
  const args = python ? ['-c'] : ['--vanilla', '-e'];
  const ready = spawnSync(cmd, [...args, python ? 'import json' : 'library(xml2); library(jsonlite)']).status === 0;
  it.runIf(ready)(`filters station files before transfer using the same day's index in ${cmd}`, () => {
    const cwd = mkdtempSync(join(tmpdir(), 'hpfx-hydro-'));
    try {
      mkdirSync(join(cwd, 'doc'));
      writeFileSync(join(cwd, 'doc', 'hydrometric_StationList.csv'),
        'ID,Name / Nom,Latitude,Longitude\n05AA008,"Frank, AB",49.59732,-114.41064\n05BB002,Other,55,-115\n');
      const url = pathToFileURL(join(cwd, 'csv', 'AB', 'daily')).href + '/';
      const files = ['AB_05AA008', 'AB_05BB002', 'AB_05CC003', 'AB'].map(s => s + '_daily_hydrometric.csv');
      const snippet = hpfxHydrometric(bounds)[lang] + (python
        ? `assert station_files("${url}", ${JSON.stringify(files)}) == ["${files[0]}"]`
        : `stopifnot(identical(station_files("${url}", c("${files.join('", "')}")), "${files[0]}"))`);
      const result = spawnSync(cmd, [...args, snippet], { cwd, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout + result.stderr).toContain('05CC003');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });

  it.runIf(ready)(`clips HPFX station and watershed records in ${cmd} without losing metadata`, () => {
    const cwd = mkdtempSync(join(tmpdir(), 'hpfx-points-'));
    try {
      writeFileSync(join(cwd, 'input.json'), JSON.stringify(collection([outside, station])));
      writeFileSync(join(cwd, 'empty.json'), JSON.stringify(collection([outside])));
      writeFileSync(join(cwd, 'summary.xml'), xml);
      const check = (call: string) => python ? 'assert ' + call : 'stopifnot(' + call + ')';
      const snippet = [
        hpfxFeatures('GeoJSON', bounds)[lang],
        check('clip("input.json", "output.json")'),
        check((python ? 'not ' : '!') + 'clip("empty.json", "skip.json")'),
        hpfxFeatures('XML', bounds)[lang],
        check('clip("summary.xml", "output.xml")'),
      ].join('\n');
      const result = spawnSync(cmd, [...args, snippet], { cwd, encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      const output = (name: string) => readFileSync(join(cwd, name), 'utf8');
      expect(JSON.parse(output('output.json'))).toEqual(collection([station]));
      expect(existsSync(join(cwd, 'skip.json'))).toBe(false);
      const summary = output('output.xml');
      expect(summary).toContain('metadata');
      expect(summary).toContain('inside');
      expect(summary).not.toContain('outside');
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
}
