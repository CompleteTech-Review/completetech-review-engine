import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareRetryDeadlineRegressions,
  type IdentifiedRetryPolicy,
  type RetryPolicySnapshot,
} from '../src/retry-deadline-regressions.js';

type PolicyValues = {
  totalAttempts?: number;
  perAttemptMs?: number;
  retryDelayBoundsMs?: { max?: number }[];
  deadlineMs?: number;
};
type Expected =
  | {
      kind: 'regression';
      beforeWorstCaseMs: number;
      beforeDeadlineMs: number;
      afterWorstCaseMs: number;
      afterDeadlineMs: number;
    }
  | {
      kind: 'existing-overrun';
      beforeWorstCaseMs: number;
      beforeDeadlineMs: number;
      afterWorstCaseMs: number;
      afterDeadlineMs: number;
    }
  | { kind: 'clean-control'; status: 'fits'; worstCaseMs: number; deadlineMs: number }
  | { kind: 'unavailable'; reason: string };
type CorpusCase = {
  id: string;
  description: string;
  repository: string;
  operationId: string;
  path: string;
  before: PolicyValues;
  after: PolicyValues;
  expected: Expected;
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  cases: CorpusCase[];
};
type Observation = {
  caseId: string;
  kind: string;
  repository: string;
  operationId: string;
  path: string;
};

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/retry-deadline-crossing-corpus-v1/corpus.json', import.meta.url),
);

function observation(caseId: string, kind: string, policy: IdentifiedRetryPolicy): Observation {
  return {
    caseId,
    kind,
    repository: policy.source!.repository,
    operationId: policy.operationId,
    path: policy.source!.path,
  };
}

function key(item: Observation): string {
  return JSON.stringify([item.caseId, item.kind, item.repository, item.operationId, item.path]);
}

function score(expected: readonly Observation[], actual: readonly Observation[]) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(key(item));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function handTotal(policy: PolicyValues): number | null {
  if (
    policy.totalAttempts === undefined ||
    policy.perAttemptMs === undefined ||
    !policy.retryDelayBoundsMs
  )
    return null;
  if (policy.retryDelayBoundsMs.length !== policy.totalAttempts - 1) return null;
  return (
    policy.totalAttempts * policy.perAttemptMs +
    policy.retryDelayBoundsMs.reduce((sum, delay) => sum + (delay.max ?? 0), 0)
  );
}

function snapshot(
  repository: string,
  revision: string,
  policy: IdentifiedRetryPolicy,
): RetryPolicySnapshot {
  return { repository, revision, complete: true, policies: [policy] };
}

describe('retry deadline crossing evaluation corpus v1', () => {
  it('replays hand-labeled envelope arithmetic, exact identities, and unavailable evidence', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.checkerVersion).toBe('1.0.0');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'payments-shorter-deadline',
      'orders-more-attempts-same-deadline',
      'ledger-equality-control',
      'catalog-preexisting-overrun',
      'media-repaired-overrun',
      'identity-service-isolation',
      'billing-same-operation-other-service',
      'storage-unavailable-delay-bound',
    ]);

    const expected: Observation[] = [];
    const actual: Observation[] = [];
    let cleanControls = 0;
    let unavailableCases = 0;
    let existingOverruns = 0;
    for (const item of corpus.cases) {
      const beforePolicy = {
        ...item.before,
        operationId: item.operationId,
        source: { repository: item.repository, revision: 'base1', path: item.path, line: 10 },
      } as IdentifiedRetryPolicy;
      const afterPolicy = {
        ...item.after,
        operationId: item.operationId,
        source: { repository: item.repository, revision: 'head1', path: item.path, line: 12 },
      } as IdentifiedRetryPolicy;
      const result = compareRetryDeadlineRegressions({
        before: snapshot(item.repository, 'base1', beforePolicy),
        after: snapshot(item.repository, 'head1', afterPolicy),
        matchedOperationIds: [item.operationId],
      });

      if (item.expected.kind === 'regression') {
        const found = result.regressions[0];
        expect(result.regressions, item.id).toHaveLength(1);
        expect(found?.before).toMatchObject({
          status: 'fits',
          worstCaseMs: item.expected.beforeWorstCaseMs,
          deadlineMs: item.expected.beforeDeadlineMs,
        });
        expect(found?.after).toMatchObject({
          status: 'exceeds',
          worstCaseMs: item.expected.afterWorstCaseMs,
          deadlineMs: item.expected.afterDeadlineMs,
        });
        expected.push(observation(item.id, 'regression', beforePolicy));
        expect(found?.after.source, `${item.id}: exact after policy identity`).toMatchObject({
          repository: item.repository,
          path: item.path,
        });
        actual.push(
          ...result.regressions.map(({ operationId, after }) =>
            observation(item.id, 'regression', {
              operationId,
              source: after.source!,
            } as IdentifiedRetryPolicy),
          ),
        );
      } else if (item.expected.kind === 'existing-overrun') {
        existingOverruns++;
        expect(result.regressions, item.id).toEqual([]);
        expect(result.existingOverruns, item.id).toHaveLength(1);
        expect(result.existingOverruns[0]?.before).toMatchObject({
          status: 'exceeds',
          worstCaseMs: item.expected.beforeWorstCaseMs,
          deadlineMs: item.expected.beforeDeadlineMs,
        });
        expect(result.existingOverruns[0]?.after).toMatchObject({
          worstCaseMs: item.expected.afterWorstCaseMs,
          deadlineMs: item.expected.afterDeadlineMs,
        });
      } else if (item.expected.kind === 'clean-control') {
        cleanControls++;
        expect(result.regressions, item.id).toEqual([]);
        expect(result.existingOverruns, item.id).toEqual([]);
        expect(result.unassessable, item.id).toEqual([]);
        expect(result.status).toBe('complete');
        expect(item.expected.status).toBe('fits');
        expect(handTotal(item.before)).toBe(item.expected.worstCaseMs);
        expect(handTotal(item.after)).toBe(item.expected.worstCaseMs);
        expect(item.expected.worstCaseMs).toBe(item.expected.deadlineMs);
      } else {
        unavailableCases++;
        expect(result.regressions, item.id).toEqual([]);
        expect(result.unassessable, item.id).toHaveLength(1);
        expect(result.unassessable[0]?.after?.reason, item.id).toBe(item.expected.reason);
      }
    }

    const metrics = score(expected, actual);
    console.info('Retry deadline regression corpus scores', {
      ...metrics,
      cleanControls,
      existingOverruns,
      unavailableCases,
    });
    expect(metrics).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
    expect(cleanControls).toBe(3);
    expect(existingOverruns).toBe(2);
    expect(unavailableCases).toBe(1);

    const perturbed = [...actual];
    perturbed[0] = { ...perturbed[0]!, path: 'src/wrong-policy.ts' };
    expect(score(expected, perturbed)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
