import { describe, expect, it } from 'vitest';
import { assessMigrationStepInventoryCoverage } from '../src/migration-step-inventory-coverage.js';

const scope = { installationId: 7, repositoryId: 11, headSha: 'a'.repeat(40) };
const otherSha = 'b'.repeat(40);
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const expectedStep = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  runId: 'run-1',
  migrationId: '001_create',
  stepKey: 'apply',
  ...overrides,
});
const attempt = (overrides: Record<string, unknown> = {}) => ({
  ...expectedStep(),
  attemptId: 'attempt-1',
  attemptNumber: 1,
  attemptCount: 1,
  finalAttemptId: 'attempt-1',
  name: 'apply migration',
  outcome: 'reproduced-failure' as const,
  findingIds: [finding.id],
  evidenceRef: 'artifact-1',
  ...overrides,
});

describe('DataGuard migration step inventory coverage', () => {
  it('passes a fully covered control roster and promotes matching reproduced failure', () => {
    const expected = [
      expectedStep({ stepKey: 'prepare' }),
      expectedStep({ stepKey: 'apply' }),
      expectedStep({ stepKey: 'verify' }),
    ];
    const attempts = [
      attempt({
        stepKey: 'prepare',
        attemptId: 'a1',
        finalAttemptId: 'a1',
        outcome: 'passed',
        evidenceRef: 'prepare-log',
      }),
      attempt({
        stepKey: 'apply',
        attemptId: 'a2',
        finalAttemptId: 'a2',
        outcome: 'reproduced-failure',
        evidenceRef: 'apply-log',
      }),
      attempt({
        stepKey: 'verify',
        attemptId: 'a3',
        finalAttemptId: 'a3',
        outcome: 'passed',
        findingIds: ['other-finding'],
        evidenceRef: 'verify-log',
      }),
    ];
    const result = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: true,
      expected,
      attempts,
    });
    expect(result.complete).toBe(true);
    expect(result.expectedCount).toBe(3);
    expect(result.observedCount).toBe(3);
    expect(result.missingSteps).toEqual([]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceLevel).not.toBe('runtime_verified');
    expect(result.evidenceRefs).toEqual(['apply-log']);
    expect(result.card).toBe('Matching CI evidence supports this finding.');
  });

  it('detects a missing middle step even when observed retry chains are complete', () => {
    const expected = [
      expectedStep({ stepKey: 'prepare' }),
      expectedStep({ stepKey: 'apply' }),
      expectedStep({ stepKey: 'verify' }),
    ];
    const attempts = [
      attempt({
        stepKey: 'prepare',
        attemptId: 'p1',
        finalAttemptId: 'p1',
        outcome: 'passed',
        evidenceRef: 'prepare-log',
      }),
      attempt({
        stepKey: 'verify',
        attemptId: 'v1',
        finalAttemptId: 'v1',
        outcome: 'reproduced-failure',
        evidenceRef: 'verify-log',
      }),
    ];
    const result = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: true,
      expected,
      attempts,
    });
    expect(result.complete).toBe(false);
    expect(result.expectedCount).toBe(3);
    expect(result.observedCount).toBe(2);
    expect(result.missingSteps).toEqual([
      { runId: 'run-1', migrationId: '001_create', stepKey: 'apply' },
    ]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['verify-log']);
    expect(result.card).toContain('The snapshot is incomplete.');
    expect(result.summary).toContain('The snapshot is incomplete.');
  });

  it('detects an entirely absent migration even when another migration is complete', () => {
    const expected = [
      expectedStep({ migrationId: '001_create', stepKey: 'apply' }),
      expectedStep({ migrationId: '002_alter', stepKey: 'apply' }),
      expectedStep({ migrationId: '002_alter', stepKey: 'verify' }),
    ];
    const attempts = [
      attempt({
        migrationId: '001_create',
        stepKey: 'apply',
        attemptId: 'a1',
        finalAttemptId: 'a1',
        outcome: 'passed',
        evidenceRef: 'm1-log',
      }),
    ];
    const result = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: true,
      expected,
      attempts,
    });
    expect(result.complete).toBe(false);
    expect(result.expectedCount).toBe(3);
    expect(result.observedCount).toBe(1);
    expect(result.missingSteps).toEqual([
      { runId: 'run-1', migrationId: '002_alter', stepKey: 'apply' },
      { runId: 'run-1', migrationId: '002_alter', stepKey: 'verify' },
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.summary).toContain('The snapshot is incomplete.');
  });

  it('keeps repeated step keys separate across migrations', () => {
    const expected = [
      expectedStep({ migrationId: '001_create', stepKey: 'verify-constraint' }),
      expectedStep({ migrationId: '002_alter', stepKey: 'verify-constraint' }),
    ];
    const attempts = [
      attempt({
        migrationId: '001_create',
        stepKey: 'verify-constraint',
        attemptId: 'a1',
        finalAttemptId: 'a1',
        evidenceRef: 'artifact-1',
      }),
      attempt({
        migrationId: '002_alter',
        stepKey: 'verify-constraint',
        attemptId: 'a2',
        finalAttemptId: 'a2',
        evidenceRef: 'artifact-2',
      }),
    ];
    const result = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: true,
      expected,
      attempts,
    });
    expect(result.complete).toBe(true);
    expect(result.expectedCount).toBe(2);
    expect(result.observedCount).toBe(2);
    expect(result.missingSteps).toEqual([]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['artifact-1', 'artifact-2']);
  });

  it('handles setup failures without promoting and promotes reproduced failure after setup failure', () => {
    const expected = [
      expectedStep({ stepKey: 'setup-only' }),
      expectedStep({ stepKey: 'setup-then-repro' }),
    ];
    const setupOnlyResult = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: true,
      expected: [expected[0]],
      attempts: [
        attempt({
          stepKey: 'setup-only',
          attemptId: 's1',
          finalAttemptId: 's1',
          outcome: 'setup-failed',
          evidenceRef: 'setup-log',
        }),
      ],
    });
    expect(setupOnlyResult.complete).toBe(true);
    expect(setupOnlyResult.evidenceLevel).toBe('static_tool');
    expect(setupOnlyResult.evidenceRefs).toEqual([]);

    const retryResult = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: true,
      expected,
      attempts: [
        attempt({
          stepKey: 'setup-only',
          attemptId: 's1',
          finalAttemptId: 's1',
          outcome: 'setup-failed',
          evidenceRef: 'setup-log-1',
        }),
        attempt({
          stepKey: 'setup-then-repro',
          attemptId: 'r1',
          attemptNumber: 1,
          attemptCount: 2,
          finalAttemptId: 'r2',
          outcome: 'setup-failed',
          evidenceRef: 'setup-log-2',
        }),
        attempt({
          stepKey: 'setup-then-repro',
          attemptId: 'r2',
          attemptNumber: 2,
          attemptCount: 2,
          finalAttemptId: 'r2',
          outcome: 'reproduced-failure',
          evidenceRef: 'repro-log',
        }),
      ],
    });
    expect(retryResult.complete).toBe(true);
    expect(retryResult.evidenceLevel).toBe('test_reproduced');
    expect(retryResult.evidenceLevel).not.toBe('runtime_verified');
    expect(retryResult.evidenceRefs).toEqual(['repro-log']);
  });

  it('uses only a terminal pass after an earlier failure', () => {
    const result = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: true,
      expected: [expectedStep()],
      attempts: [
        attempt({
          attemptId: 'a1',
          attemptNumber: 1,
          attemptCount: 2,
          finalAttemptId: 'a2',
          outcome: 'reproduced-failure',
          evidenceRef: 'first-failure',
        }),
        attempt({
          attemptId: 'a2',
          attemptNumber: 2,
          attemptCount: 2,
          finalAttemptId: 'a2',
          outcome: 'passed',
          evidenceRef: 'terminal-pass',
        }),
      ],
    });
    expect(result.complete).toBe(true);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('is independent of shuffled expected and attempt records', () => {
    const expected = [
      expectedStep({ migrationId: '001_create', stepKey: 'prepare' }),
      expectedStep({ migrationId: '001_create', stepKey: 'apply' }),
      expectedStep({ migrationId: '002_alter', stepKey: 'verify' }),
    ];
    const attempts = [
      attempt({
        migrationId: '001_create',
        stepKey: 'prepare',
        attemptId: 'p1',
        attemptNumber: 1,
        attemptCount: 2,
        finalAttemptId: 'p2',
        outcome: 'setup-failed',
        evidenceRef: 'p1-log',
      }),
      attempt({
        migrationId: '001_create',
        stepKey: 'prepare',
        attemptId: 'p2',
        attemptNumber: 2,
        attemptCount: 2,
        finalAttemptId: 'p2',
        outcome: 'passed',
        evidenceRef: 'p2-log',
      }),
      attempt({
        migrationId: '001_create',
        stepKey: 'apply',
        attemptId: 'a1',
        finalAttemptId: 'a1',
        outcome: 'reproduced-failure',
        evidenceRef: 'apply-log',
      }),
    ];
    const forward = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: true,
      expected,
      attempts,
    });
    const shuffled = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: true,
      expected: [expected[2], expected[0], expected[1]],
      attempts: [attempts[2], attempts[0], attempts[1]],
    });
    expect(shuffled).toEqual(forward);
    expect(forward.missingSteps).toEqual([
      { runId: 'run-1', migrationId: '002_alter', stepKey: 'verify' },
    ]);
  });

  it('preserves incomplete versus empty evidence semantics', () => {
    const emptyComplete = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: true,
      expected: [],
      attempts: [],
    });
    expect(emptyComplete.complete).toBe(true);
    expect(emptyComplete.card).toBe('No CI evidence is available for this review.');
    expect(emptyComplete.evidenceLevel).toBe('static_tool');

    const emptyIncomplete = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: false,
      expected: [],
      attempts: [],
    });
    expect(emptyIncomplete.complete).toBe(false);
    expect(emptyIncomplete.card).toBe(
      'CI evidence availability is unknown. The snapshot is incomplete.',
    );

    const missingAll = assessMigrationStepInventoryCoverage({
      scope,
      finding,
      complete: true,
      expected: [expectedStep()],
      attempts: [],
    });
    expect(missingAll.complete).toBe(false);
    expect(missingAll.card).toBe(
      'CI evidence availability is unknown. The snapshot is incomplete.',
    );
    expect(missingAll.missingSteps).toEqual([
      { runId: 'run-1', migrationId: '001_create', stepKey: 'apply' },
    ]);
  });

  it('rejects duplicate expectations, unexpected groups, and mixed scopes', () => {
    expect(() =>
      assessMigrationStepInventoryCoverage({
        scope,
        finding,
        complete: true,
        expected: [expectedStep(), expectedStep()],
        attempts: [],
      }),
    ).toThrow(TypeError);

    expect(() =>
      assessMigrationStepInventoryCoverage({
        scope,
        finding,
        complete: true,
        expected: [expectedStep({ stepKey: 'prepare' })],
        attempts: [attempt({ stepKey: 'unexpected' })],
      }),
    ).toThrow(TypeError);

    expect(() =>
      assessMigrationStepInventoryCoverage({
        scope,
        finding: { ...finding, headSha: otherSha },
        complete: true,
        expected: [expectedStep()],
        attempts: [attempt()],
      }),
    ).toThrow(TypeError);

    expect(() =>
      assessMigrationStepInventoryCoverage({
        scope,
        finding,
        complete: true,
        expected: [expectedStep({ repositoryId: 99 })],
        attempts: [attempt()],
      }),
    ).toThrow(TypeError);

    expect(() =>
      assessMigrationStepInventoryCoverage({
        scope,
        finding,
        complete: true,
        expected: [expectedStep()],
        attempts: [attempt({ headSha: otherSha })],
      }),
    ).toThrow(TypeError);
  });

  it('delegates retry-chain validation to assessMigrationStepRetryEvidence', () => {
    expect(() =>
      assessMigrationStepInventoryCoverage({
        scope,
        finding,
        complete: true,
        expected: [expectedStep()],
        attempts: [attempt({ attemptCount: 2, finalAttemptId: 'attempt-2' })],
      }),
    ).toThrow('Incomplete migration retry attempt inventory');
  });
});
