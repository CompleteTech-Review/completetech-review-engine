import { describe, expect, it } from 'vitest';
import { assessTestPilotExpectedRetryInventory } from '../src/testpilot-expected-retry-inventory.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', evidenceLevel: 'model_inferred' as const };
const identity = (runId = 'run-1', suiteId = 'suite-1', testId = 'test-1') => ({
  runId,
  suiteId,
  testId,
});
const attempt = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  ...identity(),
  attemptId: 'attempt-1',
  attemptNumber: 1,
  attemptCount: 1,
  finalAttemptId: 'attempt-1',
  kind: 'test-runs' as const,
  tier: 1 as const,
  source: 'test' as const,
  outcome: 'failed' as const,
  matchedFindingId: finding.id,
  ...overrides,
});
const input = (expected = [identity()], attempts = [attempt()]) => ({
  scope,
  findings: [finding],
  expected,
  attempts,
});

describe('TestPilot expected retry inventory assessment', () => {
  it('reports an omitted whole suite as missing and preserves finding levels', () => {
    const result = assessTestPilotExpectedRetryInventory(
      input([identity('run-1', 'suite-1', 'test-1'), identity('run-1', 'suite-2', 'test-2')]),
    );
    expect(result.complete).toBe(false);
    expect(result.missing).toEqual([identity('run-1', 'suite-2', 'test-2')]);
    expect(result.unexpected).toEqual([]);
    expect(result.assessment.findings[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('keeps the same test ID in separate runs as distinct identities', () => {
    const result = assessTestPilotExpectedRetryInventory(
      input(
        [identity('run-a', 'suite-1', 'same'), identity('run-b', 'suite-1', 'same')],
        [
          attempt({ ...identity('run-a', 'suite-1', 'same') }),
          attempt({
            ...identity('run-b', 'suite-1', 'same'),
            attemptId: 'attempt-b',
            finalAttemptId: 'attempt-b',
          }),
        ],
      ),
    );
    expect(result.complete).toBe(true);
    expect(result.missing).toEqual([]);
    expect(result.unexpected).toEqual([]);
    expect(result.assessment.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('rejects duplicate expected identities', () => {
    expect(() => assessTestPilotExpectedRetryInventory(input([identity(), identity()]))).toThrow();
  });

  it('reports represented identities outside the roster deterministically', () => {
    const result = assessTestPilotExpectedRetryInventory(
      input(
        [identity('run-z', 'suite-z', 'test-z')],
        [
          attempt({
            ...identity('run-b', 'suite-2', 'test-2'),
            attemptId: 'attempt-b',
            finalAttemptId: 'attempt-b',
          }),
          attempt({
            ...identity('run-a', 'suite-1', 'test-1'),
            attemptId: 'attempt-a',
            finalAttemptId: 'attempt-a',
          }),
        ],
      ),
    );
    expect(result.complete).toBe(false);
    expect(result.missing).toEqual([identity('run-z', 'suite-z', 'test-z')]);
    expect(result.unexpected).toEqual([
      identity('run-a', 'suite-1', 'test-1'),
      identity('run-b', 'suite-2', 'test-2'),
    ]);
    expect(result.assessment.findings[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('rejects stale rows bound to another head', () => {
    expect(() =>
      assessTestPilotExpectedRetryInventory(
        input([identity()], [attempt({ headSha: 'b'.repeat(40) })]),
      ),
    ).toThrow();
  });

  it('uses the final attempt after a failure for a complete roster', () => {
    const result = assessTestPilotExpectedRetryInventory(
      input(undefined, [
        attempt({ attemptId: 'a1', attemptNumber: 1, attemptCount: 2, finalAttemptId: 'a2' }),
        attempt({
          attemptId: 'a2',
          attemptNumber: 2,
          attemptCount: 2,
          finalAttemptId: 'a2',
          outcome: 'passed',
        }),
      ]),
    );
    expect(result.complete).toBe(true);
    expect(result.assessment.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.assessment.terminalEvidence[0]?.outcome).toBe('passed');
  });

  it('exposes an exact complete roster with sorted identities', () => {
    const expected = [
      identity('run-b', 'suite-1', 'test-b'),
      identity('run-a', 'suite-1', 'test-a'),
    ];
    const attempts = [
      attempt({ ...expected[0], attemptId: 'b', finalAttemptId: 'b' }),
      attempt({ ...expected[1], attemptId: 'a', finalAttemptId: 'a' }),
    ];
    const result = assessTestPilotExpectedRetryInventory(input(expected, attempts));
    expect(result.complete).toBe(true);
    expect(result.missing).toEqual([]);
    expect(result.unexpected).toEqual([]);
    expect(result.expected).toEqual([expected[1], expected[0]]);
  });
});
