import { describe, expect, it } from 'vitest';
import { evaluateTestPilotCi } from '../src/test-pilot-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'f', evidenceLevel: 'model_inferred' as const };
const record = {
  ...scope,
  id: 'e',
  kind: 'test-runs' as const,
  tier: 1 as const,
  source: 'test' as const,
  outcome: 'failed' as const,
  matchedFindingId: 'f',
};
const base = { scope, complete: true as const, findings: [finding], evidence: [record] };

describe('TestPilot CI projection', () => {
  it('rejects whitespace-only finding, evidence and matched finding identifiers', () => {
    for (const blank of [' ', '\t', '\u2003']) {
      expect(() =>
        evaluateTestPilotCi({
          ...base,
          findings: [{ ...finding, id: blank }],
        } as never),
      ).toThrow();
      expect(() =>
        evaluateTestPilotCi({ ...base, evidence: [{ ...record, id: blank }] }),
      ).toThrow();
      expect(() =>
        evaluateTestPilotCi({ ...base, evidence: [{ ...record, matchedFindingId: blank }] }),
      ).toThrow();
    }
  });
  it('correlates padded identifiers exactly without trimming', () => {
    const padded = { ...finding, id: ' f ' };
    expect(
      evaluateTestPilotCi({
        ...base,
        findings: [padded],
        evidence: [{ ...record, matchedFindingId: ' f ' }],
      }).findings[0]?.evidenceLevel,
    ).toBe('test_reproduced');
    const distinctPadding = evaluateTestPilotCi({
      ...base,
      findings: [padded],
      evidence: [{ ...record, matchedFindingId: 'f ' }],
    });
    expect(distinctPadding.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(distinctPadding.findings[0]?.card).toContain('No matching CI evidence');
  });
  it('promotes only independently matched failed test or runtime records', () => {
    for (const kind of ['test-runs', 'hypothesis', 'fast-check', 'stryker'] as const) {
      expect(
        evaluateTestPilotCi({ ...base, evidence: [{ ...record, kind }] }).findings[0]
          ?.evidenceLevel,
      ).toBe('test_reproduced');
    }
    expect(
      evaluateTestPilotCi({ ...base, evidence: [{ ...record, source: 'runtime', tier: 2 }] })
        .findings[0]?.evidenceLevel,
    ).toBe('runtime_verified');
    for (const item of [
      { ...record, matchedFindingId: null },
      { ...record, matchedFindingId: 'other' },
      { ...record, outcome: 'passed' as const },
      { ...record, outcome: 'skipped' as const },
      { ...record, kind: 'coverage' as const, source: 'context' as const },
      { ...record, kind: 'alert' as const, source: 'context' as const },
      { ...record, kind: 'check-run' as const, source: 'context' as const },
    ])
      expect(evaluateTestPilotCi({ ...base, evidence: [item] }).findings[0]?.evidenceLevel).toBe(
        'model_inferred',
      );
    expect(
      evaluateTestPilotCi({
        ...base,
        findings: [{ ...finding, evidenceLevel: 'runtime_verified' }],
      }).findings[0]?.evidenceLevel,
    ).toBe('runtime_verified');
  });
  it('states absence only for a complete snapshot and distinguishes unmatched evidence', () => {
    const absent = evaluateTestPilotCi({ ...base, evidence: [] });
    expect(absent.summary).toContain('No CI evidence');
    expect(absent.findings[0]?.card).toContain('No CI evidence');
    const unmatched = evaluateTestPilotCi({
      ...base,
      evidence: [{ ...record, matchedFindingId: null }],
    });
    expect(unmatched.summary).toContain('matches none');
    expect(unmatched.findings[0]?.card).toContain('No matching CI evidence');
    expect(() => evaluateTestPilotCi({ ...base, complete: false } as never)).toThrow();
  });
  it('keeps matched context-only coverage contextual and does not promote', () => {
    const result = evaluateTestPilotCi({
      ...base,
      evidence: [{ ...record, kind: 'coverage', source: 'context', outcome: 'failed' }],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('model_inferred');
    expect(result.findings[0]?.card).toContain('Matching CI evidence');
    expect(result.summary).toContain('matches at least one');
  });
  it('rejects bad scopes, tiers, types and duplicate identities without mutating input', () => {
    for (const bad of [
      { ...record, installationId: 3 },
      { ...record, repositoryId: 3 },
      { ...record, headSha: 'b'.repeat(40) },
      { ...record, tier: 0 },
      { ...record, kind: 'other' },
      { ...record, kind: 'coverage', source: 'test' },
      { ...record, kind: 'check-run', source: 'runtime' },
    ]) {
      const input = { ...base, evidence: [bad] };
      const before = JSON.stringify(input);
      expect(() => evaluateTestPilotCi(input as never)).toThrow();
      expect(JSON.stringify(input)).toBe(before);
    }
    expect(() => evaluateTestPilotCi({ ...base, evidence: [record, record] })).toThrow();
    expect(() => evaluateTestPilotCi({ ...base, findings: [finding, finding] })).toThrow();
    expect(() => evaluateTestPilotCi({ ...base, scope: { ...scope, headSha: 'bad' } })).toThrow();
  });
});
