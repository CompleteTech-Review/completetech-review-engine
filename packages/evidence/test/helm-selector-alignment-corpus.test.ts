import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';
import {
  compareHelmSelectorRegressions,
  type HelmWorkloadObservation,
} from '../src/helm-selector-regressions.js';

type Diagnostic = { code: string };
type Snapshot = {
  renderRevision: string;
  completeness: 'complete' | 'incomplete' | 'failed';
  templates: Parameters<typeof projectHelmRenderInventory>[0]['templates'];
  observations: HelmWorkloadObservation[];
};
type Case = {
  id: string;
  renderContext: { before: string; after: string };
  before: Snapshot;
  after: Snapshot;
  expected: { regressions: Diagnostic[]; unassessed: Diagnostic[]; diagnostics: Diagnostic[] };
};
type Corpus = { version: number; cases: Case[] };
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/helm-selector-alignment-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = [
  'seeded-break-isolated-by-namespace',
  'coordinated-selector-template-update',
  'repaired-rollout',
  'unsupported-selector-expression',
  'missing-render-observation-data',
  'incomplete-render-is-unavailable',
];
const chart = { name: 'inventory-demo', version: '1.0.0' };
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}
function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  return { truePositives, extras, misses: remaining.length };
}
function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}
function evaluate(item: Case) {
  const project = (snapshot: Snapshot) =>
    projectHelmRenderInventory({
      chart,
      renderRevision: snapshot.renderRevision,
      completeness: snapshot.completeness,
      templates: snapshot.templates,
      validation: { chart, renderRevision: snapshot.renderRevision, report: [] },
    });
  return compareHelmSelectorRegressions({
    before: project(item.before),
    after: project(item.after),
    beforeObservations: item.before.observations,
    afterObservations: item.after.observations,
    renderContext: item.renderContext,
  });
}
describe('Helm selector alignment corpus v1', () => {
  it('replays every synthetic case with one-to-one full diagnostic matching', () => {
    const corpus = loadCorpus();
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    const unassessedCounts = { unsupportedExpression: 0, missingObservation: 0 };
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      const actual = evaluate(item);
      for (const key of ['regressions', 'unassessed', 'diagnostics'] as const) {
        const measured = score(actual[key], item.expected[key]);
        expect(measured.extras, `${item.id}/${key} extras`).toBe(0);
        expect(measured.misses, `${item.id}/${key} misses`).toBe(0);
        if (key === 'regressions') {
          totals.truePositives += measured.truePositives;
          totals.extras += measured.extras;
          totals.misses += measured.misses;
        }
        if (key === 'unassessed') {
          for (const diagnostic of actual.unassessed) {
            if (diagnostic.code === 'unsupported-selector-expression')
              unassessedCounts.unsupportedExpression++;
            if (diagnostic.code === 'render-data-unavailable')
              unassessedCounts.missingObservation++;
          }
        }
        if (key === 'diagnostics' && item.expected.diagnostics.length) unavailableCases++;
      }
    }
    console.info('Helm selector alignment complete-comparison scores', {
      ...totals,
      precision: totals.truePositives / (totals.truePositives + totals.extras),
      recall: totals.truePositives / (totals.truePositives + totals.misses),
      unassessed: unassessedCounts,
      unavailableCases,
    });
    expect(totals).toEqual({ truePositives: 1, extras: 0, misses: 0 });
    expect(unassessedCounts).toEqual({ unsupportedExpression: 1, missingObservation: 1 });
    expect(unavailableCases).toBe(1);
  });
  it('scores a changed expected identity as both a miss and an extra', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'seeded-break-isolated-by-namespace')!;
    const actual = evaluate(item).regressions;
    const mutated = [{ ...item.expected.regressions[0]!, namespace: 'green' }];
    expect(score(actual, mutated)).toEqual({ truePositives: 0, extras: 1, misses: 1 });
  });
});
