import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareHpaMinimumCapacityFit,
  type HpaMinimumCapacitySnapshot,
} from '../src/hpa-minimum-capacity-fit.js';

type WorkloadRow = [string, string, string, string, string, number];
type HpaRow = [string, string, string, number, string, number];
interface CorpusCase {
  id: string;
  budgets: { namespace: string; cpu: string; memory: string }[];
  base: { complete: boolean; workloads: WorkloadRow[]; hpas: HpaRow[] };
  head: { complete: boolean; workloads: WorkloadRow[]; hpas: HpaRow[] };
  expected: {
    namespace?: string;
    resource: 'cpu' | 'memory';
    before: number;
    after: number;
    budget: number;
    contributions: {
      name: string;
      perPod: number;
      minReplicas: number;
      total: number;
      file: string;
      line: number;
      hpaFile: string;
      hpaLine: number;
    }[];
  }[];
  inconclusive: string[];
}

const corpus = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../../fixtures/evaluation/hpa-namespace-demand-corpus-v1/corpus.json'),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function snapshot(data: CorpusCase['base']): HpaMinimumCapacitySnapshot {
  return {
    complete: data.complete,
    workloads: data.workloads.map(([namespace, name, cpu, memory, file, line]) => ({
      namespace,
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      name,
      requests: { cpu, memory },
      file,
      line,
    })),
    hpas: data.hpas.map(([namespace, hpaName, targetName, minReplicas, file, line]) => ({
      namespace,
      name: hpaName,
      target: { apiVersion: 'apps/v1', kind: 'Deployment', name: targetName },
      minReplicas,
      file,
      line,
    })),
  };
}

function expectedObservation(item: CorpusCase['expected'][number], defaultNamespace: string) {
  return {
    namespace: item.namespace ?? defaultNamespace,
    resource: item.resource,
    before: item.before,
    after: item.after,
    budget: item.budget,
    evidenceLevel: 'model_inferred',
    workloads: item.contributions.map((contribution) => ({
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      ...contribution,
    })),
  };
}

describe('HPA namespace demand evaluation corpus v1', () => {
  it('replays independently calculated aggregate totals, attribution, and incomplete namespaces', () => {
    expect(corpus.version).toBe(1);
    const scores = { truePositives: 0, falsePositives: 0, misses: 0 };
    const unscored: string[] = [];

    for (const item of corpus.cases) {
      const result = compareHpaMinimumCapacityFit({
        budgets: item.budgets,
        base: snapshot(item.base),
        head: snapshot(item.head),
      });
      const expected = item.expected.map((finding) =>
        expectedObservation(finding, item.budgets[0]!.namespace),
      );
      const actual = result.findings.map((finding) => ({
        namespace: finding.namespace,
        resource: finding.resource,
        before: finding.before,
        after: finding.after,
        budget: finding.budget,
        evidenceLevel: finding.evidenceLevel,
        workloads: finding.workloads,
      }));

      expect(actual, item.id).toEqual(expected);
      expect(result.inconclusiveNamespaces, item.id).toEqual(item.inconclusive);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      const scorableExpected = expected.filter(
        (finding) => !item.inconclusive.includes(finding.namespace),
      );
      const scorableActual = actual.filter(
        (finding) => !item.inconclusive.includes(finding.namespace),
      );
      scores.truePositives += scorableExpected.length;
      expect(scorableActual, item.id).toEqual(scorableExpected);
      if (item.inconclusive.length) unscored.push(item.id);
    }

    expect(unscored).toEqual(['same-name-namespaces-and-ambiguous-owner-isolation']);
    expect(scores).toEqual({ truePositives: 6, falsePositives: 0, misses: 0 });
    expect(scores.truePositives / (scores.truePositives + scores.falsePositives)).toBe(1);
    expect(scores.truePositives / (scores.truePositives + scores.misses)).toBe(1);
  });

  it('is invariant to inventory permutations and detects incorrect source attribution', () => {
    const item = corpus.cases[0]!;
    const base = snapshot(item.base);
    const head = snapshot(item.head);
    const expected = item.expected.map((finding) =>
      expectedObservation(finding, item.budgets[0]!.namespace),
    );
    const baseline = compareHpaMinimumCapacityFit({ budgets: item.budgets, base, head });
    const permuted = compareHpaMinimumCapacityFit({
      budgets: [...item.budgets].reverse(),
      base: { ...base, workloads: [...base.workloads].reverse(), hpas: [...base.hpas].reverse() },
      head: { ...head, workloads: [...head.workloads].reverse(), hpas: [...head.hpas].reverse() },
    });
    const observations = (result: typeof baseline) =>
      result.findings.map(
        ({ namespace, resource, before, after, budget, evidenceLevel, workloads }) => ({
          namespace,
          resource,
          before,
          after,
          budget,
          evidenceLevel,
          workloads,
        }),
      );
    expect(observations(baseline)).toEqual(expected);
    expect(observations(permuted)).toEqual(expected);

    const misattributed = {
      ...structuredClone(head),
      workloads: head.workloads.map((workload, index) =>
        index === 0 ? { ...workload, file: 'deploy/wrong.yaml' } : workload,
      ),
    };
    const incorrect = compareHpaMinimumCapacityFit({
      budgets: item.budgets,
      base,
      head: misattributed,
    });
    expect(observations(incorrect)).not.toEqual(expected);
    expect(incorrect.findings.map((finding) => finding.after)).toEqual(
      baseline.findings.map((finding) => finding.after),
    );
  });
});
