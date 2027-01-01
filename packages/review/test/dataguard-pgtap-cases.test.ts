import { describe, expect, it } from 'vitest';
import { assessDataGuardPgTapCases } from '../src/dataguard-pgtap-cases.js';

const scope = { installationId: 11, repositoryId: 22, headSha: 'a'.repeat(40) };
const finding = { id: 'dg-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const observation = {
  scope,
  file: 'db/tests/integrity.sql',
  ordinal: 1,
  suiteIdentity: 'schema-checks',
  tier: 1,
  outcome: 'failed',
  association: {
    scope,
    trusted: true,
    findingId: finding.id,
    file: 'db/tests/integrity.sql',
    ordinal: 1,
    suiteIdentity: 'schema-checks',
    tier: 1,
  },
  assertionText: 'private assertion SQL',
};
const base = {
  scope,
  currentScope: scope,
  finding,
  suite: { identity: 'schema-checks', planned: 1, bailed: false, truncated: false },
  observations: [observation],
};

describe('offline DataGuard pgTAP case adapter', () => {
  it('reproduces a failure only through an exact trusted case association', () => {
    const result = assessDataGuardPgTapCases(base);
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidenceRefs).toHaveLength(1);
    expect(result.evidenceRefs[0]).not.toContain('private');
    expect(result.card).toBe(result.summary);
    expect(JSON.stringify(result)).not.toContain('private assertion SQL');
  });

  it('does not reproduce a successful assertion', () => {
    const result = assessDataGuardPgTapCases({
      ...base,
      observations: [{ ...base.observations[0], outcome: 'passed' }],
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
  });

  it('binds duplicate assertion numbers to their file and suite identity', () => {
    const otherFile = {
      ...observation,
      file: 'db/tests/other.sql',
      association: {
        ...observation.association,
        file: 'db/tests/other.sql',
        findingId: 'another-finding',
      },
    };
    const result = assessDataGuardPgTapCases({
      ...base,
      suite: { ...base.suite, planned: 2 },
      observations: [base.observations[0], otherFile],
    });
    expect(result.evidenceRefs).toHaveLength(1);
  });

  it('keeps untrusted or mismatched associations inconclusive', () => {
    for (const association of [
      { ...observation.association, trusted: false },
      { ...observation.association, ordinal: 2 },
      { ...observation.association, file: 'elsewhere.sql' },
      { ...observation.association, suiteIdentity: 'stale-suite' },
      { ...observation.association, tier: 2 },
    ]) {
      const result = assessDataGuardPgTapCases({
        ...base,
        observations: [{ ...observation, association }],
      });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
    }
  });

  it('keeps plan mismatches, bailout and truncation inconclusive', () => {
    for (const change of [
      { suite: { ...base.suite, planned: 2 } },
      { suite: { ...base.suite, bailed: true } },
      { suite: { ...base.suite, truncated: true } },
    ]) {
      const result = assessDataGuardPgTapCases({ ...base, ...change });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
    }
  });

  it('does not use stale head observations', () => {
    const result = assessDataGuardPgTapCases({
      ...base,
      currentScope: { ...scope, headSha: 'b'.repeat(40) },
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toBe(result.summary);
  });

  it('reports absent evidence plainly when the current suite has no observations', () => {
    const result = assessDataGuardPgTapCases({
      ...base,
      suite: { ...base.suite, planned: 0 },
      observations: [],
    });
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceRefs).toEqual([]);
    expect(result.card).toContain('No CI evidence is available');
    expect(result.card).toBe(result.summary);
  });

  it('preserves skipped and expected-failure outcomes as non-reproducing', () => {
    for (const outcome of ['skipped', 'expected_failure'] as const) {
      const result = assessDataGuardPgTapCases({
        ...base,
        observations: [{ ...observation, outcome }],
      });
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.evidenceRefs).toEqual([]);
    }
  });
});
