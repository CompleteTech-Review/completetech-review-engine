import { describe, expect, it } from 'vitest';
import { projectTestPilotRetryOutcomes } from '../src/testpilot-retry-outcomes.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', evidenceLevel: 'model_inferred' as const };
const attempt = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  runId: 'run-1',
  suiteId: 'suite-1',
  testId: 'test-1',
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
const input = (attempts = [attempt()]) => ({ scope, findings: [finding], attempts });

describe('TestPilot retry outcome projection', () => {
  it('does not promote an earlier failure when the attested rerun passed', () => {
    const result = projectTestPilotRetryOutcomes(
      input([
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
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.history).toHaveLength(2);
    expect(result.terminalEvidence[0]?.outcome).toBe('passed');
  });

  it('promotes a failure when the attested final attempt failed, regardless of input order', () => {
    const attempts = [
      attempt({ attemptId: 'a2', attemptNumber: 2, attemptCount: 2, finalAttemptId: 'a2' }),
      attempt({
        attemptId: 'a1',
        attemptNumber: 1,
        attemptCount: 2,
        finalAttemptId: 'a2',
        outcome: 'passed',
      }),
    ];
    expect(projectTestPilotRetryOutcomes(input(attempts)).findings[0]?.evidenceLevel).toBe(
      'test_reproduced',
    );
    expect(
      projectTestPilotRetryOutcomes(input([...attempts].reverse())).findings[0]?.evidenceLevel,
    ).toBe('test_reproduced');
  });

  it('does not promote a skipped final attempt', () => {
    const result = projectTestPilotRetryOutcomes(
      input([
        attempt({ attemptId: 'a1', attemptNumber: 1, attemptCount: 2, finalAttemptId: 'a2' }),
        attempt({
          attemptId: 'a2',
          attemptNumber: 2,
          attemptCount: 2,
          finalAttemptId: 'a2',
          outcome: 'skipped',
        }),
      ]),
    );
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('keeps same test identities in different suites independent', () => {
    const result = projectTestPilotRetryOutcomes(
      input([
        attempt({ suiteId: 'suite-a', attemptId: 'a', finalAttemptId: 'a' }),
        attempt({
          suiteId: 'suite-b',
          attemptId: 'b',
          finalAttemptId: 'b',
          outcome: 'passed',
          matchedFindingId: null,
        }),
      ]),
    );
    expect(result.history).toHaveLength(2);
    expect(result.terminalEvidence).toHaveLength(2);
    expect(result.findings[0]?.evidenceLevel).toBe('test_reproduced');
  });

  it('withholds all projection for missing, inconsistent, or scope-disagreeing attempt inventories', () => {
    const cases = [
      [attempt({ attemptCount: 2 })],
      [
        attempt({ attemptCount: 2, attemptId: 'a1', finalAttemptId: 'a2' }),
        attempt({ attemptCount: 2, attemptId: 'a2', attemptNumber: 2, finalAttemptId: 'a1' }),
      ],
      [attempt({ installationId: 3 })],
      [
        attempt({ attemptId: 'a1', attemptNumber: 1, attemptCount: 2, finalAttemptId: 'a2' }),
        attempt({ attemptId: 'a3', attemptNumber: 3, attemptCount: 2, finalAttemptId: 'a3' }),
      ],
    ];
    for (const attempts of cases)
      expect(() => projectTestPilotRetryOutcomes(input(attempts))).toThrow();
  });

  it('rejects duplicate attempt identities within a test while allowing suite-scoped identities', () => {
    expect(() => projectTestPilotRetryOutcomes(input([attempt(), attempt()]))).toThrow();
    expect(
      projectTestPilotRetryOutcomes(
        input([
          attempt({ attemptId: 'same', finalAttemptId: 'same' }),
          attempt({
            suiteId: 'suite-2',
            attemptId: 'same',
            finalAttemptId: 'same',
            outcome: 'passed',
            matchedFindingId: null,
          }),
        ]),
      ).history,
    ).toHaveLength(2);
  });

  it('keeps coverage contextual and delegates evidence levels to the existing assessor', () => {
    const result = projectTestPilotRetryOutcomes(
      input([attempt({ kind: 'coverage', source: 'context', outcome: 'failed' })]),
    );
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.findings[0]?.card).toContain('Matching CI evidence');
  });
});
