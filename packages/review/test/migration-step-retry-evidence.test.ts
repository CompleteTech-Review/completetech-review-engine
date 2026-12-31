import { describe, expect, it } from 'vitest';
import { assessMigrationStepRetryEvidence } from '../src/migration-step-retry-evidence.js';

const scope = { installationId: 7, repositoryId: 11, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const attempt = (overrides: Record<string, unknown> = {}) => ({
  ...scope,
  runId: 'run-1',
  migrationId: '001_create',
  stepKey: 'verify-constraint',
  attemptId: 'attempt-1',
  attemptNumber: 1,
  attemptCount: 1,
  finalAttemptId: 'attempt-1',
  name: 'verify constraint',
  outcome: 'reproduced-failure' as const,
  findingIds: [finding.id],
  evidenceRef: 'artifact-1',
  ...overrides,
});
const assess = (attempts = [attempt()]) =>
  assessMigrationStepRetryEvidence({ scope, finding, complete: true, attempts });

describe('DataGuard migration step retry evidence', () => {
  it('uses only a passing terminal attempt after a failure', () => {
    const result = assess([
      attempt({ attemptId: 'a1', attemptNumber: 1, attemptCount: 2, finalAttemptId: 'a2' }),
      attempt({
        attemptId: 'a2',
        attemptNumber: 2,
        attemptCount: 2,
        finalAttemptId: 'a2',
        outcome: 'passed',
        evidenceRef: 'artifact-2',
      }),
    ]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('accepts a reproduced failure after failed setup and links only its artifact', () => {
    const result = assess([
      attempt({
        attemptId: 'setup',
        attemptNumber: 1,
        attemptCount: 2,
        finalAttemptId: 'repro',
        outcome: 'setup-failed',
        evidenceRef: 'setup-log',
      }),
      attempt({
        attemptId: 'repro',
        attemptNumber: 2,
        attemptCount: 2,
        finalAttemptId: 'repro',
        evidenceRef: 'failure-log',
      }),
    ]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceLevel).not.toBe('runtime_verified');
    expect(result.evidenceRefs).toEqual(['failure-log']);
  });

  it('rejects missing attempts, conflicting terminal markers, and duplicate identities', () => {
    expect(() => assess([attempt({ attemptCount: 2, finalAttemptId: 'a2' })])).toThrow();
    expect(() =>
      assess([
        attempt({ attemptId: 'a1', attemptNumber: 1, attemptCount: 2, finalAttemptId: 'a2' }),
        attempt({ attemptId: 'a2', attemptNumber: 2, attemptCount: 2, finalAttemptId: 'a1' }),
      ]),
    ).toThrow();
    expect(() => assess([attempt(), attempt()])).toThrow();
  });

  it('is independent of row order and groups by run, migration, and step', () => {
    const attempts = [
      attempt({ attemptId: 'a2', attemptNumber: 2, attemptCount: 2, finalAttemptId: 'a2' }),
      attempt({ attemptId: 'a1', attemptNumber: 1, attemptCount: 2, finalAttemptId: 'a2' }),
      attempt({
        runId: 'run-2',
        attemptId: 'other',
        finalAttemptId: 'other',
        outcome: 'passed',
        findingIds: ['other-finding'],
        evidenceRef: 'other-artifact',
      }),
    ];
    const forward = assess(attempts);
    const reverse = assess([...attempts].reverse());
    expect(forward).toEqual(reverse);
    expect(forward.evidenceLevel).toBe('test_reproduced');
    expect(forward.evidenceRefs).toEqual(['artifact-1']);
  });

  it('does not exceed test_reproduced or use evidence from other finding links', () => {
    const result = assess([attempt({ findingIds: ['another-finding'], evidenceRef: 'unrelated' })]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceLevel).not.toBe('runtime_verified');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('keeps identical step names separate across migrations', () => {
    const result = assess([
      attempt(),
      attempt({
        migrationId: '002_alter',
        attemptId: 'attempt-2',
        finalAttemptId: 'attempt-2',
        evidenceRef: 'artifact-2',
      }),
    ]);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['artifact-1', 'artifact-2']);
  });
});
