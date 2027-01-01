import { describe, expect, it } from 'vitest';
import { assessRetryFallbackBudgets } from '../src/retry-fallback-budget.js';

const source = { repository: 'acme.service', revision: 'head1', path: 'src/client.ts', line: 18 };
const policy = (patch: Record<string, unknown> = {}) => ({
  source,
  operationId: 'fetch-user',
  deadlineMs: 1_000,
  primary: { totalAttempts: 2, perAttemptMs: 400, retryDelayBoundsMs: [{ max: 100 }] },
  fallback: { enabled: true, path: 'sequential', firstAttemptMinMs: 200, handoffDelayMs: 100 },
  ...patch,
});
const assess = (policies: unknown[]) =>
  assessRetryFallbackBudgets(policies as Parameters<typeof assessRetryFallbackBudgets>[0]);

describe('retry fallback budget', () => {
  it('reports a one millisecond crossing with separate contributions', () => {
    const result = assess([policy({ deadlineMs: 1_199 })]);
    expect(result.checks[0]).toMatchObject({
      status: 'possible-exhaustion',
      primaryWorstCaseMs: 900,
      remainingMs: 299,
      handoffDelayMs: 100,
      fallbackFirstAttemptMs: 200,
      requiredFallbackMs: 300,
      shortfallMs: 1,
      observedIncident: false,
      evidenceLevel: 'static_tool',
    });
  });

  it('accepts exact fit and reports the changed handoff cost', () => {
    expect(assess([policy({ deadlineMs: 1_200 })]).checks[0]).toMatchObject({
      status: 'fits',
      primaryWorstCaseMs: 900,
      remainingMs: 300,
      requiredFallbackMs: 300,
    });
    expect(assess([policy({ deadlineMs: 1_199 })]).checks[0]).toMatchObject({
      status: 'possible-exhaustion',
      shortfallMs: 1,
    });
    expect(
      assess([
        policy({
          deadlineMs: 1_300,
          fallback: {
            enabled: true,
            path: 'sequential',
            firstAttemptMinMs: 200,
            handoffDelayMs: 201,
          },
        }),
      ]).checks[0],
    ).toMatchObject({ status: 'possible-exhaustion', handoffDelayMs: 201, shortfallMs: 1 });
  });

  it('does not compare disabled or parallel fallback paths', () => {
    expect(assess([policy({ fallback: { enabled: false } })]).checks[0]).toMatchObject({
      status: 'not-applicable',
    });
    expect(
      assess([
        policy({
          fallback: {
            enabled: true,
            path: 'parallel',
            firstAttemptMinMs: 200,
            handoffDelayMs: 100,
          },
        }),
      ]).checks[0],
    ).toMatchObject({ status: 'not-applicable' });
  });

  it('keeps missing timeouts incomplete and arithmetic overflow unknown', () => {
    expect(
      assess([policy({ primary: { totalAttempts: 2, retryDelayBoundsMs: [{ max: 100 }] } })])
        .checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'missing-evidence' });
    expect(
      assess([
        policy({
          primary: {
            totalAttempts: 2,
            perAttemptMs: Number.MAX_SAFE_INTEGER,
            retryDelayBoundsMs: [{ max: 1 }],
          },
        }),
      ]).checks[0],
    ).toMatchObject({ status: 'unknown', reason: 'unsafe-arithmetic' });
  });
});
