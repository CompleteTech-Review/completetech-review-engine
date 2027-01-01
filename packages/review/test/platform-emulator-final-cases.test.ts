import { describe, expect, it } from 'vitest';
import { assessPlatformEmulatorFinalCases } from '../src/platform-emulator-final-cases.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = {
  id: 'finding-mobile-submit',
  headSha: scope.headSha,
  evidenceLevel: 'static_tool' as const,
};
const target = { platform: 'android', version: '15', deviceProfile: 'Pixel 9' };

function makeAttempt(overrides: Record<string, unknown> = {}) {
  return {
    ...scope,
    ...target,
    suite: 'checkout',
    caseId: 'submit-order',
    attemptId: 'attempt-1',
    kind: 'test' as const,
    status: 'passed' as const,
    verified: true,
    evidenceRef: 'run-ref-1',
    ...overrides,
  };
}

function makeFinal(overrides: Record<string, unknown> = {}) {
  return {
    ...scope,
    ...target,
    suite: 'checkout',
    caseId: 'submit-order',
    attemptId: 'attempt-2',
    verified: true,
    ...overrides,
  };
}

function makeAssociation(overrides: Record<string, unknown> = {}) {
  return {
    ...scope,
    ...target,
    suite: 'checkout',
    caseId: 'submit-order',
    findingId: finding.id,
    verified: true,
    ...overrides,
  };
}

describe('assessPlatformEmulatorFinalCases', () => {
  it('discards a failed first attempt when the verified final attempt passed', () => {
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      rosterComplete: true,
      associations: [makeAssociation()],
      finalAttempts: [makeFinal({ attemptId: 'attempt-2' })],
      results: [
        makeAttempt({ attemptId: 'attempt-1', status: 'failed', evidenceRef: 'first-fail-ref' }),
        makeAttempt({ attemptId: 'attempt-2', status: 'passed', evidenceRef: 'final-pass-ref' }),
      ],
    });

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.selectedAttemptCount).toBe(1);
    expect(result.discardedAttemptCount).toBe(1);
    expect(result.repeatedCases).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.card).toContain('none reproduces');
  });

  it('promotes when a passed first attempt is followed by a failed final attempt', () => {
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      rosterComplete: true,
      associations: [makeAssociation()],
      finalAttempts: [makeFinal({ attemptId: 'attempt-2' })],
      results: [
        makeAttempt({ attemptId: 'attempt-1', status: 'passed', evidenceRef: 'first-pass-ref' }),
        makeAttempt({ attemptId: 'attempt-2', status: 'failed', evidenceRef: 'final-fail-ref' }),
      ],
    });

    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['final-fail-ref']);
    expect(result.selectedAttemptCount).toBe(1);
    expect(result.discardedAttemptCount).toBe(1);
    expect(result.repeatedCases).toEqual([]);
    expect(result.complete).toBe(true);
    expect(result.card).toBe('Matching CI evidence supports this finding.');
  });

  it('isolates equal case IDs on two different device profiles', () => {
    const otherTarget = { ...target, deviceProfile: 'Pixel Tablet' };
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target, otherTarget],
      complete: true,
      rosterComplete: true,
      associations: [makeAssociation()],
      finalAttempts: [
        makeFinal({ attemptId: 'pixel-2' }),
        makeFinal({ ...otherTarget, attemptId: 'tablet-2' }),
      ],
      results: [
        makeAttempt({ attemptId: 'pixel-1', status: 'failed', evidenceRef: 'pixel-1-ref' }),
        makeAttempt({ attemptId: 'pixel-2', status: 'passed', evidenceRef: 'pixel-2-ref' }),
        makeAttempt({
          ...otherTarget,
          attemptId: 'tablet-1',
          status: 'passed',
          evidenceRef: 'tablet-1-ref',
        }),
        makeAttempt({
          ...otherTarget,
          attemptId: 'tablet-2',
          status: 'failed',
          evidenceRef: 'tablet-2-ref',
        }),
      ],
    });

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.selectedAttemptCount).toBe(2);
    expect(result.discardedAttemptCount).toBe(2);
    expect(result.ignoredUncorrelatedFailures).toBe(1);
    expect(result.repeatedCases).toEqual([]);
  });

  it('rejects a scope mismatch even on a discarded attempt', () => {
    expect(() =>
      assessPlatformEmulatorFinalCases({
        scope,
        finding,
        expectedTargets: [target],
        complete: true,
        rosterComplete: true,
        associations: [makeAssociation()],
        finalAttempts: [makeFinal({ attemptId: 'attempt-2' })],
        results: [
          makeAttempt({
            attemptId: 'attempt-1',
            headSha: 'b'.repeat(40),
            status: 'failed',
            evidenceRef: 'stale-ref',
          }),
          makeAttempt({ attemptId: 'attempt-2', status: 'passed', evidenceRef: 'final-pass-ref' }),
        ],
      }),
    ).toThrow('scope mismatch');

    expect(() =>
      assessPlatformEmulatorFinalCases({
        scope,
        finding,
        expectedTargets: [target],
        complete: true,
        rosterComplete: true,
        associations: [makeAssociation()],
        finalAttempts: [makeFinal({ repositoryId: 999 })],
        results: [makeAttempt({ attemptId: 'attempt-2', status: 'passed' })],
      }),
    ).toThrow('scope mismatch');
  });

  it('marks availability unknown when a selected attempt is missing', () => {
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      rosterComplete: true,
      associations: [makeAssociation()],
      finalAttempts: [makeFinal({ attemptId: 'attempt-2' })],
      results: [
        makeAttempt({ attemptId: 'attempt-1', status: 'failed', evidenceRef: 'discarded-fail' }),
      ],
    });

    expect(result.complete).toBe(false);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.missingSelectedAttempts).toEqual([
      {
        platform: target.platform,
        version: target.version,
        deviceProfile: target.deviceProfile,
        suite: 'checkout',
        caseId: 'submit-order',
        attemptId: 'attempt-2',
      },
    ]);
    expect(result.selectedAttemptCount).toBe(0);
    expect(result.discardedAttemptCount).toBe(1);
    expect(result.card).toContain('unknown');
  });

  it('records conflicting duplicates without leaking references or promoting', () => {
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      rosterComplete: true,
      associations: [makeAssociation()],
      finalAttempts: [makeFinal({ attemptId: 'attempt-2' })],
      results: [
        makeAttempt({ attemptId: 'attempt-2', status: 'failed', evidenceRef: 'dup-fail-ref' }),
        makeAttempt({ attemptId: 'attempt-2', status: 'passed', evidenceRef: 'dup-pass-ref' }),
      ],
    });

    expect(result.complete).toBe(false);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.selectedAttemptCount).toBe(0);
    expect(result.conflictingDuplicateAttempts).toEqual([
      {
        platform: target.platform,
        version: target.version,
        deviceProfile: target.deviceProfile,
        suite: 'checkout',
        caseId: 'submit-order',
        attemptId: 'attempt-2',
        count: 2,
        statuses: ['failed', 'passed'],
      },
    ]);
    expect(result.card).toContain('unknown');
  });

  it('collapses identical duplicate candidate rows deterministically', () => {
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      rosterComplete: true,
      associations: [makeAssociation()],
      finalAttempts: [makeFinal({ attemptId: 'attempt-2' })],
      results: [
        makeAttempt({ attemptId: 'attempt-2', status: 'failed', evidenceRef: 'same-ref' }),
        makeAttempt({ attemptId: 'attempt-2', status: 'failed', evidenceRef: 'same-ref' }),
      ],
    });

    expect(result.complete).toBe(true);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toEqual(['same-ref']);
    expect(result.selectedAttemptCount).toBe(1);
    expect(result.conflictingDuplicateAttempts).toEqual([]);
    expect(result.repeatedCases).toEqual([]);
  });

  it('treats conflicting duplicate roster entries as unresolved and incomplete', () => {
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      rosterComplete: true,
      associations: [makeAssociation()],
      finalAttempts: [makeFinal({ attemptId: 'attempt-1' }), makeFinal({ attemptId: 'attempt-2' })],
      results: [
        makeAttempt({ attemptId: 'attempt-1', status: 'failed', evidenceRef: 'a1-ref' }),
        makeAttempt({ attemptId: 'attempt-2', status: 'passed', evidenceRef: 'a2-ref' }),
      ],
    });

    expect(result.complete).toBe(false);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.conflictingRosterCases).toEqual([
      {
        platform: target.platform,
        version: target.version,
        deviceProfile: target.deviceProfile,
        suite: 'checkout',
        caseId: 'submit-order',
      },
    ]);
  });

  it('marks target skipped and incomplete when the final selected case is skipped', () => {
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      rosterComplete: true,
      associations: [makeAssociation()],
      finalAttempts: [makeFinal({ attemptId: 'attempt-2' })],
      results: [
        makeAttempt({ attemptId: 'attempt-1', status: 'failed', evidenceRef: 'first-fail' }),
        makeAttempt({ attemptId: 'attempt-2', status: 'skipped', evidenceRef: 'final-skip' }),
      ],
    });

    expect(result.complete).toBe(false);
    expect(result.skippedTargets).toEqual([target]);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('counts build failures separately without promoting findings', () => {
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      rosterComplete: true,
      associations: [makeAssociation()],
      finalAttempts: [makeFinal({ attemptId: 'attempt-2' })],
      results: [
        makeAttempt({
          attemptId: 'build-1',
          kind: 'build',
          status: 'failed',
          evidenceRef: 'build-fail-ref',
        }),
        makeAttempt({ attemptId: 'attempt-2', status: 'passed', evidenceRef: 'final-pass-ref' }),
      ],
    });

    expect(result.ignoredBuildFailures).toBe(1);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.complete).toBe(true);
  });

  it('does not promote when the association is unverified', () => {
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      rosterComplete: true,
      associations: [makeAssociation({ verified: false })],
      finalAttempts: [makeFinal({ attemptId: 'attempt-2' })],
      results: [
        makeAttempt({ attemptId: 'attempt-1', status: 'passed', evidenceRef: 'first-pass' }),
        makeAttempt({ attemptId: 'attempt-2', status: 'failed', evidenceRef: 'final-fail' }),
      ],
    });

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.ignoredUncorrelatedFailures).toBe(1);
  });

  it('preserves unknown availability when the roster is incomplete', () => {
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      rosterComplete: false,
      associations: [makeAssociation()],
      finalAttempts: [],
      results: [
        makeAttempt({ attemptId: 'attempt-1', status: 'failed', evidenceRef: 'unselected-fail' }),
      ],
    });

    expect(result.complete).toBe(false);
    expect(result.rosterComplete).toBe(false);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.discardedAttemptCount).toBe(1);
    expect(result.card).toContain('unknown');
  });

  it('ignores unverified roster entries and marks availability incomplete', () => {
    const result = assessPlatformEmulatorFinalCases({
      scope,
      finding,
      expectedTargets: [target],
      complete: true,
      rosterComplete: true,
      associations: [makeAssociation()],
      finalAttempts: [makeFinal({ attemptId: 'attempt-2', verified: false })],
      results: [
        makeAttempt({ attemptId: 'attempt-2', status: 'failed', evidenceRef: 'unverified-sel' }),
      ],
    });

    expect(result.complete).toBe(false);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.unverifiedSelectedAttempts).toEqual([
      {
        platform: target.platform,
        version: target.version,
        deviceProfile: target.deviceProfile,
        suite: 'checkout',
        caseId: 'submit-order',
        attemptId: 'attempt-2',
      },
    ]);
  });
});
