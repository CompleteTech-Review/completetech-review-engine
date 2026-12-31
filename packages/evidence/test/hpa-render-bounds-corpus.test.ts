import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { inspectHelmHpaScaleBounds } from '../src/helm-hpa-scale-bounds.js';

type Finding = {
  code: 'replicas-outside-hpa-bounds';
  workload: { apiVersion: string; kind: string; name: string; namespace?: string };
  replicas: number;
  minReplicas: number;
  maxReplicas: number;
  workloadLocation: { templatePath: string; documentIndex: number };
  hpaLocation: { templatePath: string; documentIndex: number };
  evidenceLevel: 'static_tool';
};
type Unresolved = { code: string; location?: { templatePath: string; documentIndex: number } };
type Corpus = {
  cases: {
    id: string;
    inventory: Parameters<typeof inspectHelmHpaScaleBounds>[0]['inventory'];
    documents: Parameters<typeof inspectHelmHpaScaleBounds>[0]['documents'];
    expected: { findings: Finding[]; unresolved: Unresolved[] };
  }[];
  expectedLabels: Finding[];
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/hpa-render-bounds-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as Corpus;
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};
function score(expected: readonly Finding[], actual: readonly Finding[]) {
  const remaining = [...actual];
  let truePositives = 0;
  for (const label of expected) {
    const index = remaining.findIndex((observation) => stable(observation) === stable(label));
    if (index !== -1) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = remaining.length;
  const misses = expected.length - truePositives;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + misses),
  };
}

describe('Helm HPA render bounds evaluation corpus', () => {
  it('replays exact finding identities and scores complete labels one to one', () => {
    const actual: Finding[] = [];
    const unresolved: { caseId: string; code: string; location?: Unresolved['location'] }[] = [];
    for (const item of corpus.cases) {
      const result = inspectHelmHpaScaleBounds({
        inventory: item.inventory,
        documents: item.documents,
      });
      expect(result.status, item.id).toBe('complete');
      expect(result.findings, item.id).toEqual(item.expected.findings);
      expect(result.unresolved, item.id).toEqual(item.expected.unresolved);
      actual.push(...result.findings);
      unresolved.push(...result.unresolved.map((entry) => ({ caseId: item.id, ...entry })));
    }
    const measured = score(corpus.expectedLabels, actual);
    expect(measured).toEqual({
      truePositives: corpus.expectedLabels.length,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unresolved).toEqual([
      {
        caseId: 'missing-target',
        code: 'target-not-found',
        location: { templatePath: 'templates/missing-target-hpa.yaml', documentIndex: 0 },
      },
      {
        caseId: 'omitted-replicas',
        code: 'missing-explicit-replicas',
        location: { templatePath: 'templates/omitted-replicas.yaml', documentIndex: 0 },
      },
    ]);
  });

  it('retains namespace, source document, and bound direction in seeded findings', () => {
    const byCase = new Map(
      corpus.cases.map((item) => [
        item.id,
        inspectHelmHpaScaleBounds({ inventory: item.inventory, documents: item.documents })
          .findings,
      ]),
    );
    expect(byCase.get('below-bound')?.map((finding) => finding.replicas)).toEqual([1]);
    expect(byCase.get('above-bound')?.map((finding) => finding.replicas)).toEqual([6]);
    expect(
      byCase
        .get('same-name-distinct-namespaces')
        ?.map((finding) => [
          finding.workload.namespace,
          finding.workload.name,
          finding.replicas < finding.minReplicas ? 'below' : 'above',
        ]),
    ).toEqual([
      ['blue', 'api', 'below'],
      ['green', 'api', 'above'],
    ]);
    expect(byCase.get('multi-document-source-binding')?.[0]).toMatchObject({
      workloadLocation: { templatePath: 'templates/multi.yaml', documentIndex: 2 },
      hpaLocation: { templatePath: 'templates/multi.yaml', documentIndex: 0 },
      replicas: 8,
    });
    for (const id of ['exact-minimum', 'exact-maximum', 'corrected-render']) {
      expect(byCase.get(id), id).toEqual([]);
    }
  });
});
