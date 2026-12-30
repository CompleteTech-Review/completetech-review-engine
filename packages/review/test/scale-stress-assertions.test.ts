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
  evidenceRef: 'sanitized-run-1',
  ...extra,
});
const run = (observations: unknown[], complete = true) =>
  assess({ scope, finding, observations, complete });

describe('ScaleArchitect sanitized k6 stress assertions', () => {
  it('matches the exact scenario, metric, threshold, admitted finding and reviewed head', () => {
    const result = run([
      observation({ scenarioId: 'search-burst', evidenceRef: 'other-scenario' }),
      observation(),
    ]);
    expect(result).toMatchObject({
      evidenceLevel: 'test_reproduced',
      evidenceRefs: ['sanitized-run-1'],
    });
  });

  it('does not associate a failed run without verified threshold outcome and finding identity', () => {
    for (const change of [
      { runStatus: 'failed', executionVerified: false },
      { runStatus: 'failed', outcomeVerified: false },
      { findingId: 'another-finding' },
    ]) {
      expect(run([observation(change)])).toMatchObject({
        evidenceLevel: 'model_inferred',
        evidenceRefs: [],
      });
    }
  });

  it('preserves partial availability for a missing threshold and an aborted run', () => {
    const missing = run([observation({ thresholdId: undefined })], false);
    expect(missing.evidenceLevel).toBe('model_inferred');
    expect(missing.card).toContain('incomplete');
    const aborted = run([observation({ runStatus: 'aborted', thresholdOutcome: 'failed' })]);
    expect(aborted).toMatchObject({ evidenceLevel: 'model_inferred', evidenceRefs: [] });
  });

  it('treats contradictory observations as inconclusive and passing thresholds as non-promoting', () => {
    const first = observation();
    const contradiction = { ...first, thresholdOutcome: 'passed' };
    expect(run([first, contradiction])).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
    expect(run([observation({ thresholdOutcome: 'passed' })])).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
  });

  it('ignores contradictions outside the exact finding, head, installation and repository', () => {
    for (const change of [
      { headSha: 'b'.repeat(40) },
      { repositoryId: 99 },
      { installationId: 99 },
      { findingId: 'another-finding' },
    ]) {
      expect(
        run([observation(), observation({ ...change, thresholdOutcome: 'passed' })]),
      ).toMatchObject({
        evidenceLevel: 'test_reproduced',
        evidenceRefs: ['sanitized-run-1'],
      });
    }
  });

  it('does not promote a stale head and never assigns runtime evidence from k6', () => {
    expect(run([observation({ headSha: 'b'.repeat(40) })])).toMatchObject({
      evidenceLevel: 'model_inferred',
      evidenceRefs: [],
    });
    const verified = run([observation({ executionVerified: true, outcomeVerified: true })]);
    expect(verified.evidenceLevel).toBe('test_reproduced');
  });

  it('keeps sanitized outputs free of workload and endpoint details', () => {
    const result = run([observation({ evidenceRef: 'opaque-ref' })]);
    expect(Object.keys(result).sort()).toEqual([
      'card',
      'evidenceLevel',
      'evidenceRefs',
      'summary',
    ]);
    expect(result.evidenceRefs).toEqual(['opaque-ref']);
    expect(() =>
      run([observation({ workload: 'private-load-shape', endpoint: 'internal-host' })]),
    ).toThrow();
  });
});
