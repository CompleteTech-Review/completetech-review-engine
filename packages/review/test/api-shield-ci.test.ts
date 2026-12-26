import { describe, expect, it } from 'vitest';
import { evaluateApiShieldCi } from '../src/api-shield-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = { id: 'finding-1', evidenceLevel: 'static_tool' as const };
const evidence = {
  ...scope,
  id: 'evidence-1',
  tool: 'schemathesis' as const,
  tier: 1 as const,
  source: 'test' as const,
  outcome: 'failed' as const,
  matchedFindingId: 'finding-1',
};

describe('APIShield CI evidence evaluation', () => {
  it('promotes only explicit matches with failed test or runtime evidence', () => {
    for (const tool of ['schemathesis', 'pact', 'newman'] as const) {
      expect(
        evaluateApiShieldCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [{ ...evidence, tool }],
        }).findings[0]?.evidenceLevel,
      ).toBe('test_reproduced');
    }
    expect(
      evaluateApiShieldCi({
        scope,
        complete: true,
        findings: [finding],
        evidence: [{ ...evidence, source: 'runtime', tier: 2 }],
      }).findings[0]?.evidenceLevel,
    ).toBe('runtime_verified');
    for (const item of [
      { ...evidence, matchedFindingId: 'other' },
      { ...evidence, outcome: 'passed' as const },
      { ...evidence, outcome: 'skipped' as const },
    ]) {
      expect(
        evaluateApiShieldCi({ scope, complete: true, findings: [finding], evidence: [item] })
          .findings[0]?.evidenceLevel,
      ).toBe('static_tool');
    }
  });
  it('reports absence in the card and summary, but does not claim absence for incomplete snapshots', () => {
    const result = evaluateApiShieldCi({
      scope,
      complete: true,
      findings: [finding],
      evidence: [],
    });
    expect(result.summary).toContain('No CI evidence');
    expect(result.findings[0]?.card).toContain('No CI evidence');
    expect(() =>
      evaluateApiShieldCi({ scope, complete: false, findings: [finding], evidence: [] } as never),
    ).toThrow();
  });
  it('rejects cross-scope records, invalid identifiers, tiers, and duplicate IDs', () => {
    for (const bad of [
      { ...evidence, headSha: 'b'.repeat(40) },
      { ...evidence, repositoryId: 3 },
      { ...evidence, installationId: 3 },
      { ...evidence, tier: 0 },
      { ...evidence, tool: 'other' },
      { ...evidence, source: 'model' },
    ])
      expect(() =>
        evaluateApiShieldCi({
          scope,
          complete: true,
          findings: [finding],
          evidence: [bad],
        } as never),
      ).toThrow();
    expect(() =>
      evaluateApiShieldCi({
        scope,
        complete: true,
        findings: [finding],
        evidence: [evidence, evidence],
      }),
    ).toThrow();
    expect(() =>
      evaluateApiShieldCi({
        scope: { ...scope, headSha: 'a' },
        complete: true,
        findings: [finding],
        evidence: [],
      }),
    ).toThrow();
  });
  it('keeps existing stronger levels and distinguishes unmatched evidence from no CI evidence', () => {
    const result = evaluateApiShieldCi({
      scope,
      complete: true,
      findings: [{ ...finding, evidenceLevel: 'runtime_verified' }],
      evidence: [{ ...evidence, matchedFindingId: 'other' }],
    });
    expect(result.findings[0]?.evidenceLevel).toBe('runtime_verified');
    expect(result.findings[0]?.card).toContain('No matching CI evidence');
    expect(result.summary).not.toContain('No CI evidence');
  });
});
