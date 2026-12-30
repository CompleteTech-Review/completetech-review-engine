import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  assessRetryTimeEnvelopes,
  type RetryTimeEnvelopeCheck,
  type RetryTimeEnvelopePolicy,
} from '../src/retry-time-envelope.js';

type Case = {
  id: string;
  input: { policies: RetryTimeEnvelopePolicy[] };
  expected: RetryTimeEnvelopeCheck[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/retry-envelope-corpus-v1/corpus.json', import.meta.url),
);
const sourceKey = (check: RetryTimeEnvelopeCheck) =>
  check.source
    ? JSON.stringify([
        check.source.repository,
        check.source.revision,
        check.source.path,
        check.source.line,
      ])
    : 'missing';
const observationKey = (check: RetryTimeEnvelopeCheck) =>
  JSON.stringify({
    status: check.status,
    source: check.source,
    worstCaseMs: check.worstCaseMs,
    deadlineMs: check.deadlineMs,
    excessMs: check.excessMs,
    reason: check.reason,
  });

function score(expected: readonly string[], actual: readonly string[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(observation);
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

const excessive = (checks: readonly RetryTimeEnvelopeCheck[]) =>
  checks.filter((check) => check.status === 'exceeds');
const measurementKeys = (
  checks: readonly RetryTimeEnvelopeCheck[],
  field: 'worstCaseMs' | 'excessMs',
) => checks.map((check) => JSON.stringify([sourceKey(check), check[field]]));

describe('ResilienceGuard retry time envelope corpus v1', () => {
  it('checks every independently labeled schedule and scores excessive source and measurements', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual(
      [
        'attempt-count-changes-outcome',
        'corrected-schedule',
        'deadline-equality',
        'mismatched-delay-count',
        'missing-bound',
        'one-millisecond-overrun',
        'single-attempt',
        'unsafe-total',
      ].sort(),
    );

    const expectedExcessive: RetryTimeEnvelopeCheck[] = [];
    const actualExcessive: RetryTimeEnvelopeCheck[] = [];
    let unavailableExpected = 0;
    let unavailableActual = 0;
    for (const item of corpus.cases) {
      const observed = assessRetryTimeEnvelopes(item.input.policies).checks;
      expect(observed.map(observationKey).sort(), item.id).toEqual(
        item.expected.map(observationKey).sort(),
      );
      expectedExcessive.push(...excessive(item.expected));
      actualExcessive.push(...excessive(observed));
      unavailableExpected += item.expected.filter((check) => check.status === 'unknown').length;
      unavailableActual += observed.filter((check) => check.status === 'unknown').length;
    }

    const sourceScore = score(expectedExcessive.map(sourceKey), actualExcessive.map(sourceKey));
    const worstCaseScore = score(
      measurementKeys(expectedExcessive, 'worstCaseMs'),
      measurementKeys(actualExcessive, 'worstCaseMs'),
    );
    const excessScore = score(
      measurementKeys(expectedExcessive, 'excessMs'),
      measurementKeys(actualExcessive, 'excessMs'),
    );
    expect(sourceScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(worstCaseScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(excessScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect({ unavailableExpected, unavailableActual }).toEqual({
      unavailableExpected: 3,
      unavailableActual: 3,
    });

    const trap = corpus.cases.find((item) => item.id === 'attempt-count-changes-outcome')!;
    const mistakenCount = assessRetryTimeEnvelopes([
      { ...trap.input.policies[0], totalAttempts: 1, retryDelayBoundsMs: [] },
    ]).checks[0];
    expect(mistakenCount).toMatchObject({ status: 'fits', worstCaseMs: 10, excessMs: 0 });
    expect(mistakenCount).not.toEqual(trap.expected[0]);

    // A wrong manual label is counted once as a miss and once as an extra observation.
    const wrongLabel = expectedExcessive.map(sourceKey);
    wrongLabel[0] = JSON.stringify(['fiction', 'retry-v1', 'src/worker.ts', 999]);
    expect(score(wrongLabel, actualExcessive.map(sourceKey))).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
    const wrongWorstCase = [...expectedExcessive];
    wrongWorstCase[0] = { ...wrongWorstCase[0]!, worstCaseMs: 26 };
    expect(
      score(
        measurementKeys(wrongWorstCase, 'worstCaseMs'),
        measurementKeys(actualExcessive, 'worstCaseMs'),
      ),
    ).toMatchObject({ truePositives: 1, falsePositives: 1, misses: 1 });
  });
});
