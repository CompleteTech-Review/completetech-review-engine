import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  checkHelmStatefulServiceLinks,
  type HelmStatefulServiceLink,
  type HelmStatefulServiceLinksInput,
} from '../src/helm-stateful-service-links.js';

type Input = HelmStatefulServiceLinksInput;
interface CorpusCase {
  id: string;
  completeness: Input['completeness'];
  templates: Input['templates'];
  observations: Pick<Input['observations'], 'statefulSets' | 'services'>;
  expected: {
    status: 'complete' | 'inconclusive';
    links: HelmStatefulServiceLink[];
    diagnosticCodes: string[];
  };
}

const path = new URL(
  '../../../fixtures/evaluation/stateful-governing-services-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
  version: number;
  chart: Input['chart'];
  cases: CorpusCase[];
};

function replay(item: CorpusCase) {
  const render = { chart: corpus.chart, renderRevision: item.id };
  return checkHelmStatefulServiceLinks({
    ...render,
    completeness: item.completeness,
    templates: item.templates,
    validation: { ...render, report: [] },
    observations: { ...render, ...item.observations },
  });
}

const missing = 'missing-chart-owned-service';
const unsuitable = 'non-headless-service';
type Label = { caseId: string; link: HelmStatefulServiceLink };

function scoredLabels() {
  const expected: Label[] = [];
  const actual: Label[] = [];
  for (const item of corpus.cases) {
    if (item.completeness !== 'complete') continue;
    const label = (link: HelmStatefulServiceLink) => ({ caseId: item.id, link });
    expected.push(...item.expected.links.map(label));
    actual.push(...replay(item).links.map(label));
  }
  return { expected, actual };
}

function score(expected: Label[], actual: Label[], status: typeof missing | typeof unsuitable) {
  const remaining = expected.filter(({ link }) => link.status === status);
  const positives = remaining.length;
  const predictions = actual.filter(({ link }) => link.status === status);
  let truePositives = 0;
  for (const prediction of predictions) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, prediction));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: predictions.length - truePositives,
    falseNegatives: remaining.length,
    precision: predictions.length ? truePositives / predictions.length : null,
    recall: positives ? truePositives / positives : null,
  };
}

describe('StatefulSet governing Services corpus v1', () => {
  it('pins the namespace exchange, ownership controls, headless targets and incomplete render', () => {
    expect(corpus.version).toBe(1);
    for (const item of corpus.cases) {
      for (const link of item.expected.links) {
        expect(link.statefulSet.name).toBe('ledger');
        expect(link.serviceName).toBe('peers');
      }
    }
    expect(
      corpus.cases.map(({ id, completeness, expected }) => [
        id,
        completeness,
        ...expected.links.map(({ statefulSet, status }) => [statefulSet.namespace, status]),
      ]),
    ).toEqual([
      ['missing-blue', 'complete', ['blue', missing], ['green', unsuitable]],
      ['missing-green', 'complete', ['blue', unsuitable], ['green', missing]],
      ['external-reference', 'complete', ['blue', 'outside-inventory']],
      ['unknown-ownership', 'complete', ['blue', 'unconfirmed-ownership']],
      ['headless-pair', 'complete', ['blue', 'resolved'], ['green', 'resolved']],
      ['incomplete-render', 'incomplete'],
    ]);
  });

  it.each(corpus.cases)('replays $id against its hand-authored labels', (item) => {
    const result = replay(item);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.status).toBe(item.expected.status);
    expect(result.links).toStrictEqual(item.expected.links);
    expect(result.diagnostics.map(({ code }) => code)).toEqual(item.expected.diagnosticCodes);
    for (const entry of [...result.links, ...result.diagnostics]) {
      expect(entry.evidenceLevel).toBe('static_tool');
    }
    if (item.completeness === 'incomplete') {
      expect(result.status).toBe('inconclusive');
      expect(result.links).toEqual([]);
      expect(result.diagnostics).toEqual([
        { code: 'render-unavailable', evidenceLevel: 'static_tool' },
      ]);
    }
  });

  it.each([missing, unsuitable] as const)(
    'scores %s one to one across complete renders',
    (status) => {
      const { expected, actual } = scoredLabels();
      expect(score(expected, actual, status)).toEqual({
        truePositives: 2,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      });
    },
  );

  it('counts a wrong workload namespace or Service document as both a false positive and a miss', () => {
    const { expected, actual } = scoredLabels();
    const wrong = expected.map(({ caseId, link }) => {
      if (caseId !== 'missing-blue') return { caseId, link };
      if (link.status === missing) {
        return {
          caseId,
          link: { ...link, statefulSet: { ...link.statefulSet, namespace: 'green' } },
        };
      }
      const matchedServices = link.matchedServices.map((match) => ({
        ...match,
        source: { ...match.source, documentIndex: match.source.documentIndex + 1 },
      }));
      return { caseId, link: { ...link, matchedServices } };
    });
    for (const status of [missing, unsuitable] as const) {
      expect(score(wrong, actual, status)).toEqual({
        truePositives: 1,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 0.5,
        recall: 0.5,
      });
    }
  });

  it('cannot reuse a label for a duplicate prediction', () => {
    const { expected, actual } = scoredLabels();
    const duplicate = actual.find(({ link }) => link.status === missing)!;
    expect(score(expected, [...actual, duplicate], missing)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
