import { describe, expect, it } from 'vitest';
import { projectRaceWatchLoomOutcomes } from '../src/racewatch-loom-outcomes.js';

const scope = { installationId: 7, repositoryId: 11, headSha: 'a'.repeat(40) };
const findings = [
  { fingerprint: 'fp-one', headSha: scope.headSha, evidenceLevel: 'static_tool' as const },
  { fingerprint: 'fp-two', headSha: scope.headSha, evidenceLevel: 'runtime_verified' as const },
];
const association = {
  ...scope,
  testRevision: scope.headSha,
  suite: 'suite-a',
  caseName: 'repeats',
  findingFingerprint: 'fp-one',
};
const outcome = {
  testRevision: scope.headSha,
  suite: 'suite-a',
  caseName: 'repeats',
  outcome: 'counterexample' as const,
  reference: 'loom:opaque-1',
};

describe('RaceWatch Loom outcome projection', () => {
  it('promotes only a matching counterexample and retains only its opaque reference', () => {
    const result = projectRaceWatchLoomOutcomes(scope, findings, [association], [outcome], true);
    expect(result.findings.map((finding) => finding.evidenceLevel)).toEqual([
      'test_reproduced',
      'runtime_verified',
    ]);
    expect(result.references).toEqual(['loom:opaque-1']);
    expect(result.card).toBe('RaceWatch observations available.');
  });

  it('keys repeated case names by suite and leaves unassociated results unpromoted', () => {
    const secondAssociation = { ...association, suite: 'suite-b', findingFingerprint: 'fp-two' };
    const secondOutcome = { ...outcome, suite: 'suite-b', reference: 'loom:opaque-2' };
    const result = projectRaceWatchLoomOutcomes(
      scope,
      findings,
      [association, secondAssociation],
      [outcome, secondOutcome],
      true,
    );
    expect(result.findings.map((finding) => finding.evidenceLevel)).toEqual([
      'test_reproduced',
      'runtime_verified',
    ]);
    expect(result.references).toEqual(['loom:opaque-1', 'loom:opaque-2']);
    expect(result.card).toBe('RaceWatch observations available.');
  });

  it('keeps availability unknown when a current result has no trusted association', () => {
    const unassociated = { ...outcome, suite: 'unmapped-suite' };
    const result = projectRaceWatchLoomOutcomes(
      scope,
      findings,
      [association],
      [unassociated],
      true,
    );
    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(result.card).toBe('RaceWatch observation availability is unknown.');
  });

  it('ignores stale revisions and does not promote from a successful bounded exploration', () => {
    const stale = { ...outcome, testRevision: 'b'.repeat(40) };
    const bounded = { ...outcome, outcome: 'bounded_exploration' as const };
    const result = projectRaceWatchLoomOutcomes(
      scope,
      findings,
      [association],
      [stale, bounded],
      true,
    );
    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(result.references).toEqual([]);
  });

  it.each(['budget_exhausted', 'harness_error'] as const)('does not promote on %s', (kind) => {
    const result = projectRaceWatchLoomOutcomes(
      scope,
      findings,
      [association],
      [{ ...outcome, outcome: kind }],
      true,
    );
    expect(result.findings[0]?.evidenceLevel).toBe('static_tool');
  });

  it('keeps incomplete and conflicting collections unknown', () => {
    const incomplete = projectRaceWatchLoomOutcomes(
      scope,
      findings,
      [association],
      [outcome],
      false,
    );
    expect(incomplete.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(incomplete.card).toBe('RaceWatch observation availability is unknown.');

    const conflict = projectRaceWatchLoomOutcomes(
      scope,
      findings,
      [association],
      [outcome, { ...outcome, outcome: 'harness_error' }],
      true,
    );
    expect(conflict.findings[0]?.evidenceLevel).toBe('static_tool');
    expect(conflict.card).toBe('RaceWatch observation availability is unknown.');
    expect(conflict.references).toEqual([]);
  });

  it('rejects ambiguous trusted associations and non-opaque references', () => {
    expect(() =>
      projectRaceWatchLoomOutcomes(
        scope,
        findings,
        [association, { ...association, findingFingerprint: 'fp-two' }],
        [outcome],
        true,
      ),
    ).toThrow();
    expect(() =>
      projectRaceWatchLoomOutcomes(
        scope,
        findings,
        [association],
        [{ ...outcome, reference: 'thread trace: raw program state' }],
        true,
      ),
    ).toThrow();
  });
});
