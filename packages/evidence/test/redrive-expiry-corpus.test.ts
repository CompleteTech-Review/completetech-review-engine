import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessQueueRedriveRetentionFit,
  QUEUE_REDRIVE_RETENTION_FIT_VERSION,
  type QueueRedriveRetentionCheck,
  type QueueRedriveRetentionFitResult,
  type QueueRedriveRetentionPolicy,
} from '../src/queue-redrive-retention-fit.js';

type CorpusCase = {
  id: string;
  description: string;
  policies: QueueRedriveRetentionPolicy[];
  expected: QueueRedriveRetentionFitResult;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/redrive-expiry-v1/corpus.json', import.meta.url),
);

const expectedCaseIds = [
  'equivalent-retry-conventions',
  'exact-expiry-final-attempt',
  'later-variable-wait-unreachable',
  'one-unit-spare-time',
  'overlapping-delay-vs-sequential',
  'single-attempt-retries-consumes',
  'single-attempt-total-fits',
];

function positiveWitnessKey(caseId: string, check: QueueRedriveRetentionCheck): string {
  if (check.status !== 'consumes-retention') {
    throw new Error(`expected positive check for ${caseId}:${check.queueId}`);
  }
  return JSON.stringify([
    caseId,
    check.queueId,
    check.source.repository,
    check.source.revision,
    check.source.path,
    check.source.line,
    check.status,
    check.totalAttempts,
    check.earliestRedriveMs,
    check.retentionMs,
    check.headroomMs,
    check.excessMs,
    check.exactExpiry,
    check.firstUnreachableAttempt,
  ]);
}

function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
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

function signedHeadroom(check: QueueRedriveRetentionCheck): number {
  if (check.status === 'inconclusive') {
    throw new Error(`unexpected inconclusive check for ${check.queueId}`);
  }
  return check.headroomMs - check.excessMs;
}

describe('ScaleArchitect redrive expiry corpus v1', () => {
  it('matches independent outputs, checks signed headroom and attempt identity, and scores witnesses', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };

    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(expectedCaseIds);

    const expectedPositives: string[] = [];
    const actualPositives: string[] = [];

    for (const item of corpus.cases) {
      const snapshot = structuredClone(item.policies);
      const result = assessQueueRedriveRetentionFit(item.policies);

      expect(item.policies, `${item.id}: input immutability`).toEqual(snapshot);
      expect(result.validatorVersion, `${item.id}: validator version`).toBe(
        QUEUE_REDRIVE_RETENTION_FIT_VERSION,
      );
      expect(result, `${item.id}: exact output`).toEqual(item.expected);

      // Verify signed headroom and attempt identity independently of overall verdict.
      expect(result.checks.length, `${item.id}: check count`).toBe(item.expected.checks.length);
      for (let i = 0; i < result.checks.length; i++) {
        const actualCheck = result.checks[i]!;
        const expectedCheck = item.expected.checks[i]!;
        expect(actualCheck.status).not.toBe('inconclusive');
        expect(expectedCheck.status).not.toBe('inconclusive');
        if (actualCheck.status === 'inconclusive' || expectedCheck.status === 'inconclusive') {
          continue;
        }
        expect(
          signedHeadroom(actualCheck),
          `${item.id}/${actualCheck.queueId}: signed headroom`,
        ).toBe(expectedCheck.retentionMs - expectedCheck.earliestRedriveMs);
        expect(
          actualCheck.firstUnreachableAttempt,
          `${item.id}/${actualCheck.queueId}: first unreachable attempt`,
        ).toBe(expectedCheck.firstUnreachableAttempt);
      }

      for (const check of item.expected.checks) {
        if (check.status === 'consumes-retention') {
          expectedPositives.push(positiveWitnessKey(item.id, check));
        }
      }
      for (const check of result.checks) {
        if (check.status === 'consumes-retention') {
          actualPositives.push(positiveWitnessKey(item.id, check));
        }
      }
    }

    const resultScore = score(expectedPositives, actualPositives);
    console.info('ScaleArchitect redrive expiry scores', resultScore);
    expect(resultScore).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    // Verify duplicate predictions match an expected witness only once.
    const duplicateActual = [...actualPositives, actualPositives[0]!];
    expect(score(expectedPositives, duplicateActual)).toEqual({
      truePositives: 6,
      falsePositives: 1,
      misses: 0,
      precision: 6 / 7,
      recall: 1,
    });

    // Negative control: change one witness (firstUnreachableAttempt) and check miss + extra.
    const exactCase = corpus.cases.find((item) => item.id === 'exact-expiry-final-attempt');
    const exactCheck = exactCase?.expected.checks[0];
    expect(exactCheck?.status).toBe('consumes-retention');
    if (!exactCase || !exactCheck || exactCheck.status !== 'consumes-retention') return;

    const mutatedKey = positiveWitnessKey(exactCase.id, {
      ...exactCheck,
      firstUnreachableAttempt: 2,
    });
    const mutatedExpected = expectedPositives.map((key) =>
      key === positiveWitnessKey(exactCase.id, exactCheck) ? mutatedKey : key,
    );
    expect(score(mutatedExpected, actualPositives)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });

    // Verify equivalent retry count conventions produce matching timing and attempt witnesses.
    const convCase = corpus.cases.find((item) => item.id === 'equivalent-retry-conventions');
    expect(convCase?.expected.checks.length).toBe(2);
    const [convA, convB] = convCase!.expected.checks;
    expect(convA?.status).toBe('consumes-retention');
    expect(convB?.status).toBe('consumes-retention');
    if (convA?.status === 'consumes-retention' && convB?.status === 'consumes-retention') {
      expect(convA.totalAttempts).toBe(convB.totalAttempts);
      expect(convA.earliestRedriveMs).toBe(convB.earliestRedriveMs);
      expect(signedHeadroom(convA)).toBe(signedHeadroom(convB));
      expect(convA.firstUnreachableAttempt).toBe(convB.firstUnreachableAttempt);
    }
  });
});
