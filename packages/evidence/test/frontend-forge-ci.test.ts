import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateFrontendCi } from '../src/frontend-forge-ci.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const report = normalizeJunit(
  Buffer.from(
    '<testsuite><testcase name="bad"><failure/></testcase><testcase name="good"/></testsuite>',
  ),
  { toolName: 'vitest', toolVersion: '1', tier: 1 },
  [],
);
const findings = [
  { id: 'one', evidenceLevel: 'model_inferred' as const },
  { id: 'two', evidenceLevel: 'static_tool' as const },
];
const input = () => ({
  scope,
  complete: true as const,
  otherCiEvidencePresent: false,
  reports: [{ ...scope, id: 'report', evidence: report }],
  findings,
  matches: [{ findingId: 'one', reportId: 'report', testCaseIndex: 0 }],
});

describe('FrontendForge CI evidence projection', () => {
  it('promotes only an explicitly matched failing test and preserves other findings', () => {
    expect(evaluateFrontendCi(input()).findings).toEqual([
      { id: 'one', evidenceLevel: 'test_reproduced' },
      findings[1],
    ]);
    expect(evaluateFrontendCi({ ...input(), matches: [] }).findings).toEqual(findings);
    expect(
      evaluateFrontendCi({
        ...input(),
        matches: [{ findingId: 'one', reportId: 'report', testCaseIndex: 1 }],
      }).findings,
    ).toEqual(findings);
  });
  it('rejects a cross-installation, repository or head report and tier zero', () => {
    for (const change of [
      { installationId: 3 },
      { repositoryId: 3 },
      { headSha: 'b'.repeat(40) },
      { evidence: { ...report, tier: 0 as const } },
    ]) {
      expect(() =>
        evaluateFrontendCi({ ...input(), reports: [{ ...input().reports[0]!, ...change }] }),
      ).toThrow();
    }
  });
  it('rejects incomplete snapshots and invalid or ambiguous links', () => {
    expect(() => evaluateFrontendCi({ ...input(), complete: false as true })).toThrow();
    for (const matches of [
      [{ findingId: 'missing', reportId: 'report', testCaseIndex: 0 }],
      [{ findingId: 'one', reportId: 'report', testCaseIndex: 4 }],
      [{ findingId: 'one', reportId: 'missing', testCaseIndex: 0 }],
    ])
      expect(() => evaluateFrontendCi({ ...input(), matches })).toThrow();
    expect(() =>
      evaluateFrontendCi({ ...input(), reports: [input().reports[0]!, input().reports[0]!] }),
    ).toThrow();
  });
  it('makes absence explicit in both card and summary, without asserting absence for present reports', () => {
    const empty = evaluateFrontendCi({ ...input(), reports: [], matches: [] });
    expect(empty.card).toBe('No CI evidence available.');
    expect(empty.summary).toBe('No CI evidence available.');
    expect(evaluateFrontendCi(input()).card).not.toContain('No CI evidence');
    expect(
      evaluateFrontendCi({ ...input(), reports: [], matches: [], otherCiEvidencePresent: true })
        .card,
    ).toBe('CI evidence available.');
  });
});
