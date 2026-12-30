import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { normalizeToolJson, type NormalizedToolJson } from '../src/json-normalizer.js';
import { evaluateFrontendCi } from '../src/frontend-forge-ci.js';
import { NormalizationError } from '../src/sarif.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const junit = normalizeJunit(
  Buffer.from(
    '<testsuite><testcase name="bad"><failure/></testcase><testcase name="good"/></testsuite>',
  ),
  { toolName: 'vitest', toolVersion: '1', tier: 1 },
  [],
);
const jestJunit = normalizeJunit(
  Buffer.from(
    '<testsuite><testcase name="same name"/><testcase name="errored"><error/></testcase></testsuite>',
  ),
  { toolName: 'jest', toolVersion: '1', tier: 2 },
  [],
);
const vitestBytes = Buffer.from(
  JSON.stringify({
    success: false,
    numTotalTestSuites: 2,
    numPassedTestSuites: 1,
    numFailedTestSuites: 1,
    numPendingTestSuites: 0,
    numTotalTests: 5,
    numPassedTests: 1,
    numFailedTests: 2,
    numPendingTests: 1,
    numTodoTests: 1,
    testResults: [
      {
        name: 'src/first.test.ts',
        status: 'failed',
        message: '',
        assertionResults: [
          { fullName: 'same test name', status: 'failed', failureMessages: ['assertion failed'] },
          { fullName: 'unrelated failure', status: 'failed', failureMessages: ['other failure'] },
          { fullName: 'skipped case', status: 'skipped', failureMessages: [] },
        ],
      },
      {
        name: 'src/second.test.ts',
        status: 'passed',
        message: '',
        assertionResults: [
          { fullName: 'same test name', status: 'passed', failureMessages: [] },
          { fullName: 'todo case', status: 'todo', failureMessages: [] },
        ],
      },
    ],
  }),
);
const vitest = (tier: 0 | 1 | 2 = 1, origin: 'executed' | 'caller_claimed' = 'executed') =>
  normalizeToolJson(vitestBytes, { toolName: 'vitest', toolVersion: '5.1.0', tier }, [], {
    format: 'vitest-json',
    origin,
  });
const findings = [
  { id: 'one', evidenceLevel: 'model_inferred' as const },
  { id: 'two', evidenceLevel: 'static_tool' as const },
];
type Input<E> = {
  scope: typeof scope;
  complete: true;
  otherCiEvidencePresent: boolean;
  reports: [
    { installationId: number; repositoryId: number; headSha: string; id: string; evidence: E },
  ];
  findings: typeof findings;
  matches: { findingId: string; reportId: string; testCaseIndex: number }[];
};
function input(): Input<NormalizedToolJson>;
function input(evidence: NormalizedToolJson): Input<NormalizedToolJson>;
function input(evidence: typeof junit): Input<typeof junit>;
function input(evidence: NormalizedToolJson | typeof junit = vitest()) {
  return {
    scope,
    complete: true as const,
    otherCiEvidencePresent: false,
    reports: [{ ...scope, id: 'report', evidence }],
    findings,
    matches: [{ findingId: 'one', reportId: 'report', testCaseIndex: 0 }],
  };
}

describe('FrontendForge CI evidence projection', () => {
  it('promotes an explicitly linked failed Vitest assertion and preserves stronger levels', () => {
    const result = evaluateFrontendCi({
      ...input(),
      findings: [...findings, { id: 'strong', evidenceLevel: 'runtime_verified' as const }],
      matches: [
        { findingId: 'one', reportId: 'report', testCaseIndex: 0 },
        { findingId: 'two', reportId: 'report', testCaseIndex: 2 },
        { findingId: 'strong', reportId: 'report', testCaseIndex: 0 },
      ],
    });
    expect(result.findings).toEqual([
      { id: 'one', evidenceLevel: 'test_reproduced' },
      findings[1],
      { id: 'strong', evidenceLevel: 'runtime_verified' },
    ]);
  });

  it('keeps same named assertions in different files distinct and ignores unrelated, skipped and todo cases', () => {
    const result = evaluateFrontendCi({
      ...input(),
      findings: [
        { id: 'failed', evidenceLevel: 'model_inferred' },
        { id: 'same-name', evidenceLevel: 'static_tool' },
        { id: 'skipped', evidenceLevel: 'model_inferred' },
        { id: 'todo', evidenceLevel: 'model_inferred' },
      ],
      matches: [
        { findingId: 'failed', reportId: 'report', testCaseIndex: 0 },
        { findingId: 'same-name', reportId: 'report', testCaseIndex: 3 },
        { findingId: 'skipped', reportId: 'report', testCaseIndex: 2 },
        { findingId: 'todo', reportId: 'report', testCaseIndex: 4 },
      ],
    });
    expect(result.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'test_reproduced',
      'static_tool',
      'model_inferred',
      'model_inferred',
    ]);
  });

  it('accepts executed Tier 1 and 2 JSON and refuses nonexecuted, Tier 0 or stale scope', () => {
    for (const report of [vitest(1), vitest(2)]) {
      expect(evaluateFrontendCi(input(report)).findings[0]?.evidenceLevel).toBe('test_reproduced');
    }
    for (const report of [vitest(0), vitest(1, 'caller_claimed')])
      expect(() => evaluateFrontendCi(input(report))).toThrow(NormalizationError);
    for (const change of [{ installationId: 3 }, { repositoryId: 3 }, { headSha: 'b'.repeat(40) }])
      expect(() =>
        evaluateFrontendCi({
          ...input(),
          reports: [{ ...input().reports[0]!, ...change }],
        }),
      ).toThrow(NormalizationError);
  });

  it('rejects malformed or missing links and incomplete snapshots', () => {
    expect(() => evaluateFrontendCi({ ...input(), complete: false as true })).toThrow();
    for (const matches of [
      [{ findingId: 'missing', reportId: 'report', testCaseIndex: 0 }],
      [{ findingId: 'one', reportId: 'missing', testCaseIndex: 0 }],
      [{ findingId: 'one', reportId: 'report', testCaseIndex: 99 }],
      [{ findingId: 'one', reportId: 'report', testCaseIndex: -1 }],
      [null],
    ])
      expect(() => evaluateFrontendCi({ ...input(), matches: matches as never })).toThrow(
        NormalizationError,
      );
    expect(() =>
      evaluateFrontendCi({
        ...input(),
        reports: [input().reports[0]!, input().reports[0]!],
      }),
    ).toThrow(NormalizationError);
  });

  it('keeps JUnit behavior and reports complete absence in both card and summary', () => {
    expect(evaluateFrontendCi(input(junit)).findings[0]?.evidenceLevel).toBe('test_reproduced');
    expect(() => evaluateFrontendCi(input({ ...junit, tier: 0 } as typeof junit))).toThrow(
      NormalizationError,
    );
    const empty = evaluateFrontendCi({ ...input(), reports: [], matches: [] });
    expect(empty.card).toBe('No CI evidence available.');
    expect(empty.summary).toBe('No CI evidence available.');
    expect(evaluateFrontendCi({ ...input(), otherCiEvidencePresent: true }).card).toBe(
      'CI evidence available.',
    );
    expect(evaluateFrontendCi(input(junit)).card).not.toContain('No CI evidence');
    expect(() =>
      evaluateFrontendCi({
        ...input(),
        reports: [
          {
            ...scope,
            id: 'bad',
            evidence: { ...vitest(), results: null } as never,
          },
        ],
      }),
    ).toThrow(NormalizationError);
  });

  it('uses exact nonblank IDs and rejects malformed match entries', () => {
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

  it('attributes same-name Vitest and Jest cases by report ID and index, including JUnit errors', () => {
    const vitestReport = normalizeJunit(
      Buffer.from(
        '<testsuite><testcase name="same name"/><testcase name="failed"><failure/></testcase></testsuite>',
      ),
      { toolName: 'vitest', toolVersion: '1', tier: 1 },
      [],
    );
    const reports = [
      { ...scope, id: 'vitest-current', evidence: vitestReport },
      { ...scope, id: 'jest-current', evidence: jestJunit },
    ];
    const result = evaluateFrontendCi({
      ...input(),
      reports,
      findings: [
        { id: 'vitest-linked', evidenceLevel: 'model_inferred' as const },
        { id: 'jest-linked', evidenceLevel: 'static_tool' as const },
        { id: 'namesake-only', evidenceLevel: 'model_inferred' as const },
      ],
      matches: [
        { findingId: 'vitest-linked', reportId: 'vitest-current', testCaseIndex: 1 },
        { findingId: 'jest-linked', reportId: 'jest-current', testCaseIndex: 1 },
        { findingId: 'namesake-only', reportId: 'vitest-current', testCaseIndex: 0 },
      ],
    });
    expect(result.findings.map(({ evidenceLevel }) => evidenceLevel)).toEqual([
      'test_reproduced',
      'test_reproduced',
      'model_inferred',
    ]);
  });
});
