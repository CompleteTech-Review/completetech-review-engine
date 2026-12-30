import { describe, expect, it } from 'vitest';
import { assessAccessFirstPlaywrightJunit } from '../src/accessfirst-playwright-junit.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const finding = {
  ...scope,
  rule: 'keyboard/no-trap',
  target: 'src/dialog.tsx:dialog',
  findingType: 'keyboard' as const,
  evidenceLevel: 'model_inferred' as const,
  evidence: { source: 'model' as const, tier: 0 as const },
};
const report = {
  id: 'report-1',
  ...scope,
  cases: [
    { index: 0, outcome: 'failed' as const, failureText: 'RAW PRIVATE ASSERTION DETAILS' },
    { index: 1, outcome: 'passed' as const },
    { index: 2, outcome: 'skipped' as const },
  ],
};
const association = {
  reportId: report.id,
  caseIndex: 0,
  rule: finding.rule,
  target: finding.target,
  verified: true as const,
};
const assess = (options: Record<string, unknown> = {}) =>
  assessAccessFirstPlaywrightJunit({
    scope,
    finding,
    complete: true,
    reports: [report],
    associations: [association],
    ...options,
  });

describe('AccessFirst normalized Playwright JUnit adapter', () => {
  it('promotes a uniquely linked failed keyboard case and omits raw failure text', () => {
    const result = assess();
    expect(result.evidenceLevel).toBe('test_reproduced');
    expect(result.evidence).toEqual({ source: 'test', tier: 1 });
    expect(result.card).not.toContain('RAW PRIVATE ASSERTION DETAILS');
    expect(result.summary).not.toContain('RAW PRIVATE ASSERTION DETAILS');
  });

  it('requires exact target matching and a unique report and case association', () => {
    expect(
      assess({ associations: [{ ...association, target: 'src/other.tsx:dialog' }] }).evidenceLevel,
    ).toBe('model_inferred');
    expect(
      assess({ associations: [association, { ...association, target: 'other' }] }).evidenceLevel,
    ).toBe('model_inferred');
    expect(assess({ reports: [report, { ...report }] }).evidenceLevel).toBe('model_inferred');
    expect(
      assess({ reports: [{ ...report, cases: [...report.cases, { ...report.cases[0] }] }] })
        .evidenceLevel,
    ).toBe('model_inferred');
  });

  it('does not promote passing or skipped cases', () => {
    for (const caseIndex of [1, 2]) {
      expect(assess({ associations: [{ ...association, caseIndex }] }).evidenceLevel).toBe(
        'model_inferred',
      );
    }
  });

  it('keeps AccessFirst semantics and ARIA ceilings and stronger existing evidence', () => {
    for (const findingType of ['semantics', 'aria'] as const) {
      expect(assess({ finding: { ...finding, findingType } }).evidenceLevel).toBe('model_inferred');
    }
    const existing = {
      ...finding,
      evidenceLevel: 'test_reproduced' as const,
      evidence: { source: 'test' as const, tier: 1 as const },
    };
    expect(assess({ finding: existing }).evidenceLevel).toBe('test_reproduced');
  });

  it('rejects stale report or finding heads and mismatched scopes', () => {
    expect(() => assess({ reports: [{ ...report, headSha: 'b'.repeat(40) }] })).toThrow(
      'AccessFirst Playwright JUnit scope mismatch',
    );
    expect(() => assess({ finding: { ...finding, headSha: 'b'.repeat(40) } })).toThrow(
      'AccessFirst Playwright JUnit scope mismatch',
    );
    expect(() => assess({ reports: [{ ...report, repositoryId: 9 }] })).toThrow(
      'AccessFirst Playwright JUnit scope mismatch',
    );
  });

  it('distinguishes an incomplete collection from a complete empty snapshot', () => {
    const complete = assess({ reports: [], associations: [] });
    const incomplete = assess({ reports: [], associations: [], complete: false });
    expect(complete.card).toContain('No Playwright CI evidence');
    expect(incomplete.card).toContain('availability is unknown');
    expect(incomplete.summary).toBe(incomplete.card);
  });
});
