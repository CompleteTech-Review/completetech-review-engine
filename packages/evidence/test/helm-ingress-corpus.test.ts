import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inspectHelmIngressBackends } from '../src/helm-ingress-backends.js';

type Label = {
  namespace: string;
  name: string;
  port: { name: string } | { number: number };
  status: string;
  route: object;
};
type CorpusCase = {
  id: string;
  score: boolean;
  input: Parameters<typeof inspectHelmIngressBackends>[0];
  labels: {
    observations: Label[];
    resourceDiagnostics: { code: string; namespace: string; route: object }[];
  };
};
const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/helm-ingress-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };
const requiredIds = [
  'seeded-render',
  'corrected-seeded-revision',
  'independent-clean-changes',
  'duplicate-service-identity',
  'partial-namespace-inventory',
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

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(item));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus() {
  expect(corpus.version).toBe(1);
  const ids = corpus.cases.map(({ id }) => id);
  expect(ids).toHaveLength(new Set(ids).size);
  expect([...ids].sort()).toEqual([...requiredIds].sort());
  return corpus;
}

function evaluate(example: CorpusCase) {
  const result = inspectHelmIngressBackends(example.input);
  const observations = result.observations.map((item) => ({
    namespace: item.service.namespace,
    name: item.service.name,
    port: item.service.port,
    status: item.status,
    route: item.route,
  }));
  const resourceDiagnostics = result.diagnostics.map((item) => ({
    code: item.code,
    namespace: item.source.resource.namespace ?? 'default',
    route: item.route,
  }));
  return { observations, resourceDiagnostics };
}

describe('Helm Ingress normalized evaluation corpus v1', () => {
  it('runs every fixture and exact matches independently authored labels', () => {
    const examples = loadCorpus().cases;
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    const unscoredCases: string[] = [];
    for (const example of examples) {
      const actual = evaluate(example);
      expect(actual.resourceDiagnostics, `${example.id}: resource backend labels`).toEqual(
        example.labels.resourceDiagnostics,
      );
      const measured = score(actual.observations, example.labels.observations);
      if (!example.score) {
        unscoredCases.push(example.id);
        continue;
      }
      expect(measured.extras, `${example.id}: extra observations`).toBe(0);
      expect(measured.misses, `${example.id}: missing observations`).toBe(0);
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
    }
    const precision = totals.truePositives / (totals.truePositives + totals.extras);
    const recall = totals.truePositives / (totals.truePositives + totals.misses);
    console.info('InfraSentry local fixture scores', {
      ...totals,
      precision,
      recall,
      unscoredCases,
    });
    expect(totals).toEqual({ truePositives: 13, extras: 0, misses: 0 });
    expect({ precision, recall, unscoredCases }).toEqual({
      precision: 1,
      recall: 1,
      unscoredCases: ['partial-namespace-inventory'],
    });
    expect(
      evaluate(examples.find(({ id }) => id === 'partial-namespace-inventory')!).observations,
    ).toEqual(examples.find(({ id }) => id === 'partial-namespace-inventory')!.labels.observations);
  });

  it('detects an incorrect label without partial credit', () => {
    const seeded = loadCorpus().cases.find(({ id }) => id === 'seeded-render')!;
    const actual = evaluate(seeded).observations;
    const wrong = [{ ...seeded.labels.observations[0]!, status: 'missing-port' }];
    expect(score(actual.slice(0, 1), wrong)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
