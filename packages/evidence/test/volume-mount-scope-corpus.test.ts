import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { validateHelmVolumeReferences } from '../src/helm-volume-references.js';

type Observation = { code: string; [key: string]: unknown };
type CorpusCase = {
  id: string;
  input: Parameters<typeof validateHelmVolumeReferences>[0];
  labels: {
    status: 'available' | 'unavailable';
    findings: Observation[];
    diagnostics: Observation[];
  };
};
type Corpus = { version: number; cases: CorpusCase[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/volume-mount-scope-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'ordinary-dangling-mount-with-sibling-pod-volume',
  'cronjob-init-container-dangling-mount',
  'statefulset-generated-claim-excluded',
  'restored-volume-declaration',
  'duplicate-inventory-suppresses-local-misses',
  'malformed-inventory-is-unavailable',
  'incomplete-render-is-unavailable',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Observation[], expected: readonly Observation[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(observation));
    if (index >= 0) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : expected.length ? 0 : 1,
    recall: expected.length ? truePositives / expected.length : actual.length ? 0 : 1,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('Helm volume mount scope corpus v1', () => {
  it('replays every independently labeled case and measures available observations', () => {
    const corpus = loadCorpus();
    let truePositives = 0;
    let extras = 0;
    let misses = 0;
    let unavailableCases = 0;

    for (const item of corpus.cases) {
      const result = validateHelmVolumeReferences(item.input);
      const findingScore = score(result.findings, item.labels.findings);
      const diagnosticScore = score(result.diagnostics, item.labels.diagnostics);
      expect(findingScore.extras, `${item.id}: extra findings`).toBe(0);
      expect(findingScore.misses, `${item.id}: missing findings`).toBe(0);
      expect(diagnosticScore.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(diagnosticScore.misses, `${item.id}: missing diagnostics`).toBe(0);

      if (item.labels.status === 'unavailable') {
        unavailableCases += 1;
        expect(item.labels.findings).toEqual([]);
      } else {
        truePositives += findingScore.truePositives;
        extras += findingScore.extras;
        misses += findingScore.misses;
      }
    }

    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    console.info('Helm volume mount available-case scores', {
      truePositives,
      extras,
      misses,
      precision,
      recall,
      unavailableCases,
    });
    expect({ truePositives, extras, misses, unavailableCases }).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      unavailableCases: 2,
    });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('does not accept a deliberately incorrect workload label', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(
      ({ id }) => id === 'ordinary-dangling-mount-with-sibling-pod-volume',
    )!;
    const actual = validateHelmVolumeReferences(item.input).findings;
    const incorrect = item.labels.findings.map((finding) => ({
      ...finding,
      resource: { ...(finding.resource as object), name: 'sibling' },
    }));
    expect(score(actual, incorrect)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('produces identical observations when template order changes', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(
      ({ id }) => id === 'ordinary-dangling-mount-with-sibling-pod-volume',
    )!;
    const reordered = {
      ...item.input,
      templates: [...item.input.templates].reverse(),
    };
    const original = validateHelmVolumeReferences(item.input);
    const reversed = validateHelmVolumeReferences(reordered);
    expect(reversed.findings).toEqual(original.findings);
    expect(reversed.diagnostics).toEqual(original.diagnostics);
  });
});
