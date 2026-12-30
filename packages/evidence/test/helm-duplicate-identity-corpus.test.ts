import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findHelmDuplicateResources } from '../src/helm-duplicate-resources.js';
import type { HelmTemplateInventory } from '../src/helm-render-inventory.js';

interface Location {
  templatePath: string;
  documentIndex: number;
}
interface Label {
  apiVersion: string;
  kind: string;
  name: string;
  namespace?: string;
  locations: Location[];
}
interface Case {
  id: string;
  completeness: 'complete' | 'incomplete' | 'failed';
  templates: HelmTemplateInventory[];
  labels: Label[];
}
interface Corpus {
  version: number;
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/helm-duplicate-identity-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'helm-dup-seeded-r1',
  'helm-dup-corrected-r2',
  'helm-dup-independent-clean-r1',
  'helm-dup-incomplete-r1',
];
const chart = { name: 'identity-corpus', version: '1.0.0' };

function identity(label: Label) {
  return JSON.stringify([
    label.apiVersion,
    label.kind,
    label.namespace ?? null,
    label.name,
    [...label.locations].sort(
      (a, b) => a.templatePath.localeCompare(b.templatePath) || a.documentIndex - b.documentIndex,
    ),
  ]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const key = identity(observation);
    const index = remaining.findIndex((label) => identity(label) === key);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('Helm duplicate identity corpus v1', () => {
  it('replays and matches every labeled collision group and location', () => {
    const corpus = loadCorpus();
    const expected: Label[] = [];
    const actual: Label[] = [];
    const unscored: string[] = [];

    for (const item of corpus.cases) {
      const result = findHelmDuplicateResources({
        chart,
        renderRevision: item.id,
        completeness: item.completeness,
        templates: item.templates,
        validation: { chart, renderRevision: item.id, report: [] },
      });
      expect(result.status, item.id).toBe(
        item.completeness === 'complete' ? 'complete' : 'inconclusive',
      );
      if (result.status === 'inconclusive') {
        expect(item.labels, `${item.id}: inconclusive render cannot carry scored labels`).toEqual(
          [],
        );
        expect(result.duplicates, item.id).toEqual([]);
        unscored.push(item.id);
        continue;
      }

      const observations: Label[] = result.duplicates.map((duplicate) => ({
        apiVersion: duplicate.apiVersion,
        kind: duplicate.kind,
        name: duplicate.name,
        ...(duplicate.namespace === undefined ? {} : { namespace: duplicate.namespace }),
        locations: [...duplicate.locations],
      }));
      const caseScore = score(item.labels, observations);
      expect(caseScore.falsePositives, `${item.id}: unexpected duplicate groups`).toBe(0);
      expect(caseScore.misses, `${item.id}: missing duplicate groups or locations`).toBe(0);
      expected.push(...item.labels);
      actual.push(...observations);
    }

    const measured = score(expected, actual);
    console.info('scored rendered resource collision groups', measured);
    console.info('unscored incomplete renders', unscored);
    expect(measured).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unscored).toEqual(['helm-dup-incomplete-r1']);
    const seeded = corpus.cases.find((item) => item.id === 'helm-dup-seeded-r1')!;
    expect(seeded.labels[0]!.locations).toHaveLength(3);
  });

  it('counts a perturbed independent label as both a false positive and a miss', () => {
    const item = loadCorpus().cases.find((candidate) => candidate.id === 'helm-dup-seeded-r1')!;
    const result = findHelmDuplicateResources({
      chart,
      renderRevision: item.id,
      completeness: item.completeness,
      templates: item.templates,
      validation: { chart, renderRevision: item.id, report: [] },
    });
    const observations: Label[] = result.duplicates.map((duplicate) => ({
      apiVersion: duplicate.apiVersion,
      kind: duplicate.kind,
      name: duplicate.name,
      ...(duplicate.namespace === undefined ? {} : { namespace: duplicate.namespace }),
      locations: [...duplicate.locations],
    }));
    const changed = [{ ...item.labels[0]!, name: 'wrong-resource-name' }, ...item.labels.slice(1)];
    expect(score(changed, observations)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
