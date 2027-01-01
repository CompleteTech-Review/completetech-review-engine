import { describe, expect, it } from 'vitest';
import { assessScaleArchitectStressAssertions as assess } from '../src/scale-stress-assertions.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-1',
  headSha: scope.headSha,
  evidenceLevel: 'model_inferred' as const,
  assertion: {
    scenarioId: 'checkout-burst',
    metricId: 'http_req_duration',
    thresholdId: 'p95-limit',
  },
};
const observation = (extra: Record<string, unknown> = {}) => ({
  ...scope,
  findingId: finding.id,
  scenarioId: 'checkout-burst',
  metricId: 'http_req_duration',
  thresholdId: 'p95-limit',
  executionVerified: true,
  outcomeVerified: true,
  runStatus: 'completed',
  thresholdOutcome: 'failed',
  evidenceRef: 'synthetic-ref-1',
  ...extra,
});
const run = (observations: unknown[], complete = true) =>
  assess({ scope, finding, observations, complete });

const NO_PROMOTION_MESSAGE = 'CI evidence is available, but none reproduces this finding.';
const SUPPORTED_MESSAGE = 'Matching CI evidence supports this finding.';

describe('ScaleArchitect k6 stress reference attribution', () => {
  it('blocks promotion when a matching failure shares a reference with an unrelated pass', () => {
    for (const unrelated of [
      { scenarioId: 'search-burst', thresholdOutcome: 'passed' },
      { metricId: 'http_req_failed', thresholdOutcome: 'passed' },
      { thresholdId: 'p99-limit', thresholdOutcome: 'passed' },
      { findingId: 'finding-2', thresholdOutcome: 'passed' },
    ]) {
      const pair = [observation(), observation(unrelated)];
      for (const ordered of [pair, [...pair].reverse()]) {
        expect(run(ordered)).toEqual({
          evidenceLevel: 'model_inferred',
          evidenceRefs: [],
          card: NO_PROMOTION_MESSAGE,
          summary: NO_PROMOTION_MESSAGE,
        });
      }
    }
  });

  it('blocks promotion when a reference is also observed with missing threshold identity', () => {
    const pair = [
      observation(),
      observation({ thresholdId: undefined, thresholdOutcome: 'passed' }),
    ];
    const completeResult = run(pair, true);
    expect(completeResult).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: NO_PROMOTION_MESSAGE,
      summary: NO_PROMOTION_MESSAGE,
    });

    const partialResult = run([...pair].reverse(), false);
    expect(partialResult).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: `${NO_PROMOTION_MESSAGE} The snapshot is incomplete.`,
      summary: `${NO_PROMOTION_MESSAGE} The snapshot is incomplete.`,
    });
  });

  it('blocks promotion when a reference is reused across different execution scopes', () => {
    for (const otherScope of [
      { headSha: 'b'.repeat(40) },
      { installationId: 99 },
      { repositoryId: 99 },
    ]) {
      const pair = [observation(), observation({ ...otherScope, thresholdOutcome: 'passed' })];
      for (const ordered of [pair, [...pair].reverse()]) {
        expect(run(ordered)).toEqual({
          evidenceLevel: 'model_inferred',
          evidenceRefs: [],
          card: NO_PROMOTION_MESSAGE,
          summary: NO_PROMOTION_MESSAGE,
        });
      }
    }
  });

  it('blocks promotion when a reference is also observed as aborted, unverified or non-failing', () => {
    for (const conflict of [
      { runStatus: 'aborted' },
      { runStatus: 'failed' },
      { executionVerified: false },
      { outcomeVerified: false },
      { thresholdOutcome: 'passed' },
      { thresholdOutcome: 'inconclusive' },
    ]) {
      const pair = [observation(), observation(conflict)];
      for (const ordered of [pair, [...pair].reverse()]) {
        expect(run(ordered)).toEqual({
          evidenceLevel: 'model_inferred',
          evidenceRefs: [],
          card: NO_PROMOTION_MESSAGE,
          summary: NO_PROMOTION_MESSAGE,
        });
      }
    }
  });

  it('handles exact repeated observations deterministically regardless of order', () => {
    const first = observation({ evidenceRef: 'ref-a' });
    const second = observation({ evidenceRef: 'ref-b' });
    const forward = run([first, second, { ...first }, { ...second }]);
    const reordered = run([{ ...second }, first, { ...second }, { ...first }]);
    const expected = {
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['ref-a', 'ref-b'],
      card: SUPPORTED_MESSAGE,
      summary: SUPPORTED_MESSAGE,
    };
    expect(forward).toEqual(expected);
    expect(reordered).toEqual(expected);
  });

  it('preserves independent references and existing disagreement handling', () => {
    const unrelatedPass = observation({
      scenarioId: 'search-burst',
      thresholdOutcome: 'passed',
      evidenceRef: 'independent-unrelated',
    });
    const otherHeadPass = observation({
      headSha: 'b'.repeat(40),
      thresholdOutcome: 'passed',
      evidenceRef: 'independent-stale-head',
    });
    const matchingFailure = observation({ evidenceRef: 'independent-failure' });
    expect(run([unrelatedPass, otherHeadPass, matchingFailure])).toEqual({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['independent-failure'],
      card: SUPPORTED_MESSAGE,
      summary: SUPPORTED_MESSAGE,
    });

    const conflictingPass = observation({
      thresholdOutcome: 'passed',
      evidenceRef: 'independent-pass',
    });
    expect(run([matchingFailure, conflictingPass])).toEqual({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
      card: NO_PROMOTION_MESSAGE,
      summary: NO_PROMOTION_MESSAGE,
    });
  });

  it('disqualifies only the reused reference when another distinct reference is valid', () => {
    const reusedFailure = observation({ evidenceRef: 'shared-ref' });
    const reusedPass = observation({
      thresholdId: 'p99-limit',
      thresholdOutcome: 'passed',
      evidenceRef: 'shared-ref',
    });
    const cleanFailure = observation({ evidenceRef: 'clean-ref' });
    const expected = {
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['clean-ref'],
      card: SUPPORTED_MESSAGE,
      summary: SUPPORTED_MESSAGE,
    };
    expect(run([reusedFailure, reusedPass, cleanFailure])).toEqual(expected);
    expect(run([cleanFailure, reusedPass, reusedFailure])).toEqual(expected);
  });
});
