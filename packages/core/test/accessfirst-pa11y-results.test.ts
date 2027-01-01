import { describe, expect, it } from 'vitest';
import { evaluateAccessFirstPa11yResults } from '../src/accessfirst-pa11y-results.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  ...scope,
  page: 'fixture:checkout',
  rule: 'button-name',
  target: '#submit',
  findingType: 'focus' as const,
  evidenceLevel: 'model_inferred' as const,
  evidence: { source: 'model' as const, tier: 0 as const },
};
const provenance = {
  ...scope,
  runnerRevision: 'pa11y-9.0.0',
  executedPages: ['fixture:checkout', 'fixture:profile'],
};
const mappings = [
  {
    runnerRevision: provenance.runnerRevision,
    code: 'WCAG2A.Principle4.Guideline4_1_2',
    rule: finding.rule,
  },
];
const result = {
  page: finding.page,
  code: mappings[0]!.code,
  target: finding.target,
  outcome: 'failed' as const,
  kind: 'error' as const,
  complete: true,
};

describe('AccessFirst Pa11y results', () => {
  it('reproduces only an exact attested page, mapped rule and target match', () => {
    const evaluated = evaluateAccessFirstPa11yResults(scope, finding, provenance, mappings, [
      result,
    ]);
    expect(evaluated.evidenceLevel).toBe('test_reproduced');
    expect(evaluated.evidence).toEqual({ source: 'test', tier: 1 });
    expect(JSON.stringify(evaluated)).not.toContain('fixture:checkout');
  });

  it('keeps repeated selectors on different pages and multiple rules on one target independent', () => {
    const sameSelectorOtherPage = { ...result, page: 'fixture:profile' };
    const otherRuleSameTarget = { ...result, code: 'WCAG2A.Principle1.Guideline1_1_1' };
    expect(
      evaluateAccessFirstPa11yResults(scope, finding, provenance, mappings, [sameSelectorOtherPage])
        .evidenceLevel,
    ).toBe('model_inferred');
    expect(
      evaluateAccessFirstPa11yResults(scope, finding, provenance, mappings, [otherRuleSameTarget])
        .evidenceLevel,
    ).toBe('model_inferred');
  });

  it('does not promote warnings, notices, incomplete scans, passed checks, unmapped or ambiguous codes', () => {
    const unsafe = [
      { ...result, kind: 'warning' as const },
      { ...result, kind: 'notice' as const },
      { ...result, complete: false },
      { ...result, outcome: 'passed' as const },
      { ...result, code: 'unknown-rule' },
    ];
    for (const item of unsafe) {
      expect(
        evaluateAccessFirstPa11yResults(scope, finding, provenance, mappings, [item]).evidenceLevel,
      ).toBe('model_inferred');
    }
    const ambiguous = [
      ...mappings,
      { runnerRevision: provenance.runnerRevision, code: result.code, rule: 'different-rule' },
    ];
    expect(
      evaluateAccessFirstPa11yResults(scope, finding, provenance, ambiguous, [result])
        .evidenceLevel,
    ).toBe('model_inferred');
  });

  it('does not replace a stronger existing finding', () => {
    const stronger = {
      ...finding,
      findingType: 'semantics' as const,
      evidenceLevel: 'static_tool' as const,
      evidence: { source: 'static_tool' as const, tier: 0 as const },
    };
    expect(
      evaluateAccessFirstPa11yResults(scope, stronger, provenance, mappings, [result]),
    ).toMatchObject({ evidenceLevel: 'static_tool', evidence: stronger.evidence });
  });

  it('rejects stale heads, wrong repositories and pages absent from the execution attestation', () => {
    expect(() =>
      evaluateAccessFirstPa11yResults(
        scope,
        finding,
        { ...provenance, headSha: 'b'.repeat(40) },
        mappings,
        [result],
      ),
    ).toThrow();
    expect(() =>
      evaluateAccessFirstPa11yResults(
        scope,
        finding,
        { ...provenance, repositoryId: 3 },
        mappings,
        [result],
      ),
    ).toThrow();
    expect(
      evaluateAccessFirstPa11yResults(
        scope,
        finding,
        { ...provenance, executedPages: ['fixture:profile'] },
        mappings,
        [result],
      ).evidenceLevel,
    ).toBe('model_inferred');
  });

  it('uses the core empty evidence messaging and ignores mappings for another runner revision', () => {
    const empty = evaluateAccessFirstPa11yResults(scope, finding, provenance, mappings, []);
    expect(empty.card).toContain('No CI evidence');
    expect(empty.summary).toContain('No CI evidence');
    expect(
      evaluateAccessFirstPa11yResults(
        scope,
        finding,
        { ...provenance, runnerRevision: 'pa11y-10.0.0' },
        mappings,
        [result],
      ).evidenceLevel,
    ).toBe('model_inferred');
  });
});
