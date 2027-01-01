import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareHelmResourceLoss } from '../src/helm-resource-loss.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

type Resource = {
  index: number;
  apiVersion: string;
  kind: string;
  name: string;
  namespace?: string;
};
type Render = {
  version: string;
  complete: boolean;
  templates: { path: string; resources: Resource[] }[];
};
type Label = {
  apiVersion: string;
  kind: string;
  name: string;
  namespace?: string;
  templatePath: string;
  documentIndex: number;
};
type Case = {
  id: string;
  context?: string;
  before: Render;
  after: Render;
  expected?: Label[];
  expectedDiagnostic?: string;
  expectedError?: string;
};
const fixture = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../../fixtures/evaluation/render-resource-loss-corpus-v1/corpus.json'),
    'utf8',
  ),
) as { cases: Case[]; invalidCases: Case[] };
const chart = { name: 'shop' };
const project = (
  render: Render,
  revision: string,
  completeness = render.complete ? 'complete' : 'incomplete',
) =>
  projectHelmRenderInventory({
    chart: { ...chart, version: render.version },
    renderRevision: revision,
    completeness: completeness as 'complete' | 'incomplete',
    templates: render.templates.map(({ path, resources }) => ({
      path,
      documents: resources.map(({ index, ...identity }) => ({ documentIndex: index, ...identity })),
    })),
    validation: {
      chart: { ...chart, version: render.version },
      renderRevision: revision,
      report: [],
    },
  });
const key = (label: Label) =>
  JSON.stringify([
    label.apiVersion,
    label.kind,
    label.name,
    label.namespace ?? null,
    label.templatePath,
    label.documentIndex,
  ]);
const score = (actual: Label[], expected: Label[]) => {
  const unmatched = new Set(expected.map(key));
  let hits = 0;
  for (const label of actual) {
    const id = key(label);
    if (unmatched.delete(id)) hits += 1;
  }
  return { hits, falsePositives: actual.length - hits, falseNegatives: expected.length - hits };
};
const compare = (testCase: Case) =>
  compareHelmResourceLoss({
    before: project(testCase.before, `${testCase.id}-before`),
    after: project(testCase.after, `${testCase.id}-after`),
    renderContext: {
      before: 'same-values-release-v1',
      after: testCase.context ?? 'same-values-release-v1',
    },
  });
const labels = (losses: ReturnType<typeof compare>['losses']): Label[] =>
  losses.map((loss) => ({
    apiVersion: loss.apiVersion,
    kind: loss.kind,
    name: loss.name,
    ...(loss.namespace === undefined ? {} : { namespace: loss.namespace }),
    templatePath: loss.source.templatePath,
    documentIndex: loss.source.documentIndex,
  }));

describe('paired synthetic Helm render resource loss corpus', () => {
  it('replays every case and verifies full identity plus original source coordinates one to one', () => {
    const scorable = fixture.cases.filter((item) => item.expected !== undefined);
    let hits = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    for (const testCase of fixture.cases) {
      const result = compare(testCase);
      if (testCase.expectedDiagnostic) {
        expect(result.losses, testCase.id).toEqual([]);
        expect(
          result.diagnostics.map(({ code }) => code),
          testCase.id,
        ).toEqual([testCase.expectedDiagnostic]);
        continue;
      }
      const actual = labels(result.losses);
      expect(score(actual, testCase.expected!), testCase.id).toEqual({
        hits: testCase.expected!.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
      hits += testCase.expected!.length;
      expect(actual).toEqual(testCase.expected);
    }
    for (const testCase of scorable) {
      const counts = score(labels(compare(testCase).losses), testCase.expected!);
      falsePositives += counts.falsePositives;
      falseNegatives += counts.falseNegatives;
    }
    expect({ hits, falsePositives, falseNegatives }).toEqual({
      hits: 3,
      falsePositives: 0,
      falseNegatives: 0,
    });
    expect(hits / (hits + falsePositives)).toBe(1);
    expect(hits / (hits + falseNegatives)).toBe(1);
  });

  it('keeps incomplete cases out of precision and recall denominators', () => {
    const incomplete = fixture.cases.filter((item) => item.expectedDiagnostic);
    expect(incomplete.map((item) => item.id)).toEqual([
      'different-render-context',
      'unavailable-after-render',
    ]);
    expect(fixture.cases.filter((item) => item.expected !== undefined)).toHaveLength(4);
  });

  it('counts a wrong namespace as both a miss and an extra observation at the same finding count', () => {
    const testCase = fixture.cases.find((item) => item.id === 'explicit-namespace-change')!;
    const correct = labels(compare(testCase).losses);
    const wrong = correct.map((label) => ({ ...label, namespace: 'green' }));
    expect(wrong).toHaveLength(correct.length);
    expect(score(wrong, testCase.expected!)).toEqual({
      hits: 0,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });

  it('rejects duplicate full identities in invalid fixtures outside the metric denominator', () => {
    expect(fixture.invalidCases).toHaveLength(1);
    for (const testCase of fixture.invalidCases) {
      expect(() => compare(testCase)).toThrow(testCase.expectedError);
    }
  });
});
