import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { evaluateFrontendCi } from '../src/frontend-forge-ci.js';
import { NormalizationError } from '../src/sarif.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const report = normalizeJunit(
  Buffer.from(
    '<testsuite><testcase name="bad"><failure/></testcase><testcase name="good"/></testsuite>',
  ),
  { toolName: 'vitest', toolVersion: '1', tier: 1 },
  [],
);
const jestReport = normalizeJunit(
  Buffer.from(
    '<testsuite><testcase name="shared name"/><testcase name="bad"><error/></testcase></testsuite>',
  ),
  { toolName: 'jest', toolVersion: '1', tier: 2 },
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
  it('uses exact nonblank string IDs and rejects malformed match entries predictably', () => {
    const current = input();
    for (const badId of ['', ' \t\n', 7, null]) {
      expect(() =>
        evaluateFrontendCi({
          ...current,
          reports: [{ ...current.reports[0]!, id: badId as unknown as string }],
        }),
      ).toThrow(NormalizationError);
      expect(() =>
        evaluateFrontendCi({
          ...current,
          findings: [{ ...findings[0]!, id: badId as unknown as string }],
          matches: [],
        }),
      ).toThrow(NormalizationError);
    }
    for (const malformed of [
      null,
      {},
      { findingId: 7, reportId: 'report', testCaseIndex: 0 },
      { findingId: 'one', reportId: ' \n ', testCaseIndex: 0 },
      { findingId: ' \t ', reportId: 'report', testCaseIndex: 0 },
    ]) {
      expect(() => evaluateFrontendCi({ ...current, matches: [malformed] as never })).toThrow(
        NormalizationError,
      );
    }
    expect(
      evaluateFrontendCi({
        ...current,
        reports: [{ ...current.reports[0]!, id: ' report ' }],
        matches: [{ findingId: 'one', reportId: ' report ', testCaseIndex: 0 }],
      }).findings[0]?.evidenceLevel,
    ).toBe('test_reproduced');
    expect(() =>
      evaluateFrontendCi({
        ...current,
        reports: [{ ...current.reports[0]!, id: ' report ' }],
        matches: [{ findingId: 'one', reportId: 'report', testCaseIndex: 0 }],
      }),
    ).toThrow(NormalizationError);
  });
  it('attributes same-name Vitest and Jest cases only by report ID and index', () => {
    const current = input();
    const vitest = normalizeJunit(
      Buffer.from(
        '<testsuite><testcase name="shared name"/><testcase name="bad"><failure/></testcase></testsuite>',
      ),
      { toolName: 'vitest', toolVersion: '1', tier: 1 },
      [],
    );
    const reports = [
      { ...scope, id: 'vitest-current', evidence: vitest },
      { ...scope, id: 'jest-current', evidence: jestReport },
    ];
    expect(vitest.testCases.map(({ name, status }) => ({ name, status }))).toEqual([
      { name: 'shared name', status: 'passed' },
      { name: 'bad', status: 'failed' },
    ]);
    expect(jestReport.testCases.map(({ name, status }) => ({ name, status }))).toEqual([
      { name: 'shared name', status: 'passed' },
      { name: 'bad', status: 'error' },
    ]);
    const result = evaluateFrontendCi({
      ...current,
      reports,
      findings: [
        { id: 'vitest-linked', evidenceLevel: 'model_inferred' },
        { id: 'jest-linked', evidenceLevel: 'static_tool' },
        { id: 'namesake-only', evidenceLevel: 'model_inferred' },
        { id: 'build-only', evidenceLevel: 'static_tool' },
        { id: 'already-strong', evidenceLevel: 'runtime_verified' },
      ],
      otherCiEvidencePresent: true,
      matches: [
        { findingId: 'vitest-linked', reportId: 'vitest-current', testCaseIndex: 1 },
        { findingId: 'jest-linked', reportId: 'jest-current', testCaseIndex: 1 },
        { findingId: 'namesake-only', reportId: 'vitest-current', testCaseIndex: 0 },
      ],
    });
    expect(result.findings).toEqual([
      { id: 'vitest-linked', evidenceLevel: 'test_reproduced' },
      { id: 'jest-linked', evidenceLevel: 'test_reproduced' },
      { id: 'namesake-only', evidenceLevel: 'model_inferred' },
      { id: 'build-only', evidenceLevel: 'static_tool' },
      { id: 'already-strong', evidenceLevel: 'runtime_verified' },
    ]);
    expect(() =>
      evaluateFrontendCi({
        ...current,
        reports,
        matches: [{ findingId: 'one', reportId: 'stale-report', testCaseIndex: 1 }],
      }),
    ).toThrow(NormalizationError);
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
