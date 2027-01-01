import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareHelmResourceLoss } from '../src/helm-resource-loss.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

type Resource = {
  documentIndex: number;
  apiVersion: string;
  kind: string;
  name: string;
  namespace?: string;
};
type Render = {
  chart: { name: string; version: string };
  revision: string;
  context: string;
  completeness: 'complete' | 'incomplete' | 'failed';
  templates: { path: string; documents: Resource[] }[];
};
type Label = { apiVersion: string; kind: string; name: string; namespace?: string };
type CorpusCase = {
  id: string;
  description: string;
  before: Render;
  after: Render;
  expected: { losses: Label[]; unavailable?: 'render-unavailable' };
};
type Corpus = { version: number; cases: CorpusCase[] };
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/helm-render-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'multi-document-template-loss',
  'moved-and-restored-resources',
  'namespace-specific-removal',
  'incomplete-render-unavailable',
];

function project(render: Render) {
  return projectHelmRenderInventory({
    chart: render.chart,
    renderRevision: render.revision,
    completeness: render.completeness,
    templates: render.templates,
    validation: { chart: render.chart, renderRevision: render.revision, report: [] },
  });
}

function labelIdentity(label: Label): string {
  return JSON.stringify([label.apiVersion, label.kind, label.name, label.namespace ?? null]);
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) => labelIdentity(label) === labelIdentity(observation),
    );
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function observe(item: CorpusCase) {
  const result = compareHelmResourceLoss({
    before: project(item.before),
    after: project(item.after),
    renderContext: { before: item.before.context, after: item.after.context },
  });
  return {
    unavailable: result.diagnostics[0]?.code,
    losses: result.losses.map(({ apiVersion, kind, name, namespace }) => ({
      apiVersion,
      kind,
      name,
      ...(namespace === undefined ? {} : { namespace }),
    })),
  };
}

const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
describe('InfraSentry Helm rendered inventory corpus v1', () => {
  it('replays exact fictional case coverage and matches independently authored losses one to one', () => {
    expect(corpus.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...requiredIds].sort());

    const measurable: { actual: Label[]; expected: Label[] }[] = [];
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      const actual = observe(item);
      if (item.expected.unavailable) {
        unavailableCases++;
        expect(actual.unavailable, `${item.id}: unavailable diagnostic`).toBe(
          item.expected.unavailable,
        );
        expect(actual.losses, `${item.id}: no loss from unavailable render`).toEqual([]);
      } else {
        expect(actual.unavailable, `${item.id}: comparable complete renders`).toBeUndefined();
        measurable.push({ actual: actual.losses, expected: item.expected.losses });
        const matched = score(actual.losses, item.expected.losses);
        expect(matched.falsePositives, `${item.id}: unexpected loss`).toBe(0);
        expect(matched.misses, `${item.id}: missing loss`).toBe(0);
      }
    }
    const measured = score(
      measurable.flatMap(({ actual }) => actual),
      measurable.flatMap(({ expected }) => expected),
    );
    expect(measured).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toBe(1);
  });

  it('keeps chart binding and resource identity independent from template ordering', () => {
    const moved = corpus.cases.find(({ id }) => id === 'moved-and-restored-resources')!;
    const reversed = { ...moved.after, templates: [...moved.after.templates].reverse() };
    expect(
      compareHelmResourceLoss({
        before: project(moved.before),
        after: project(reversed),
        renderContext: { before: moved.before.context, after: reversed.context },
      }).losses,
    ).toEqual([]);

    const source = moved.before;
    expect(() =>
      projectHelmRenderInventory({
        chart: source.chart,
        renderRevision: source.revision,
        completeness: source.completeness,
        templates: source.templates,
        validation: {
          chart: { ...source.chart, name: 'fictional-other-chart' },
          renderRevision: source.revision,
          report: [],
        },
      }),
    ).toThrow('invalid normalized input');
  });

  it('rejects stale validation revisions without creating projected clean evidence', () => {
    const item = corpus.cases[0]!;
    expect(() =>
      projectHelmRenderInventory({
        chart: item.before.chart,
        renderRevision: item.before.revision,
        completeness: item.before.completeness,
        templates: item.before.templates,
        validation: {
          chart: item.before.chart,
          renderRevision: 'stale-validation-revision',
          report: [],
        },
      }),
    ).toThrow('invalid normalized input');
  });

  it('counts a wrong independent label as one false positive and one miss', () => {
    const item = corpus.cases.find(({ id }) => id === 'multi-document-template-loss')!;
    const actual = observe(item).losses;
    const wrong = item.expected.losses.map((label) => ({ ...label, name: 'wrong-resource' }));
    expect(score(actual, wrong)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
