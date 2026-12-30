import { describe, expect, it } from 'vitest';
import { evaluateFrontendCi } from '../src/frontend-forge-ci.js';
import {
  associateFrontendJestTests,
  normalizeFrontendJestReport,
} from '../src/frontend-jest-reports.js';
import { normalizeJunit } from '../src/junit.js';
import { NormalizationError } from '../src/sarif.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const findings = [
  { id: 'jest-linked', evidenceLevel: 'model_inferred' as const },
  { id: 'passing-sibling', evidenceLevel: 'static_tool' as const },
  { id: 'already-strong', evidenceLevel: 'runtime_verified' as const },
];

const jestInput = {
  success: false,
  numTotalTests: 3,
  numPassedTests: 1,
  numFailedTests: 1,
  numPendingTests: 1,
  numTodoTests: 0,
  numTotalTestSuites: 1,
  numFailedTestSuites: 1,
  numPassedTestSuites: 0,
  numPendingTestSuites: 0,
  testResults: [
    {
      name: '/repo/src/example.test.ts',
      status: 'failed',
      assertionResults: [
        {
          ancestorTitles: [],
          title: 'same name',
          status: 'failed',
          failureMessages: ['synthetic failure'],
        },
        {
          ancestorTitles: [],
          title: 'skip me',
          status: 'pending',
          failureMessages: [],
        },
        {
          ancestorTitles: [],
          title: 'also passes',
          status: 'passed',
          failureMessages: [],
        },
      ],
    },
  ],
};

const jestEvidence = normalizeFrontendJestReport(jestInput, {
  reportId: 'jest-current',
  scope,
  expectedScope: scope,
  repositoryRoot: '/repo',
  tier: 1,
  toolVersion: '30.0',
});
const junitEvidence = normalizeJunit(
  Buffer.from(
    '<testsuite><testcase name="same name"/><testcase name="skip me"><skipped/></testcase><testcase name="also passes"><failure message="synthetic failure"/></testcase></testsuite>',
  ),
  { toolName: 'vitest', toolVersion: '3.0', tier: 2 },
  [],
);

const reports = [
  { ...scope, id: 'jest-current', evidence: jestEvidence },
  { ...scope, id: 'junit-current', evidence: junitEvidence },
];
const matches = [
  ...associateFrontendJestTests('jest-current', jestEvidence, [
    { findingId: 'jest-linked', testCaseIndex: 0 },
  ]),
  { findingId: 'passing-sibling', reportId: 'junit-current', testCaseIndex: 0 },
  { findingId: 'already-strong', reportId: 'junit-current', testCaseIndex: 2 },
];
const evaluate = (reportSet = reports, linkSet = matches) =>
  evaluateFrontendCi({
    scope,
    complete: true,
    otherCiEvidencePresent: false,
    reports: reportSet,
    findings,
    matches: linkSet,
  });

describe('FrontendForge mixed Jest and JUnit replay', () => {
  it('uses report-scoped indexes when names and indexes collide across formats', () => {
    expect(jestEvidence.testCases.map(({ name, status }) => [name, status])).toEqual([
      ['same name', 'failed'],
      ['skip me', 'skipped'],
      ['also passes', 'passed'],
    ]);
    expect(junitEvidence.testCases.map(({ name, status }) => [name, status])).toEqual([
      ['same name', 'passed'],
      ['skip me', 'skipped'],
      ['also passes', 'failed'],
    ]);

    expect(evaluate().findings).toEqual([
      { id: 'jest-linked', evidenceLevel: 'test_reproduced' },
      { id: 'passing-sibling', evidenceLevel: 'static_tool' },
      { id: 'already-strong', evidenceLevel: 'runtime_verified' },
    ]);
  });

  it('is independent of report order and rejects a stale scoped report', () => {
    expect(evaluate([...reports].reverse()).findings).toEqual(evaluate().findings);
    expect(() => evaluate([reports[0]!, { ...reports[1]!, headSha: 'b'.repeat(40) }])).toThrow(
      NormalizationError,
    );
  });

  it('rejects duplicate report IDs and links to a skipped case', () => {
    expect(() => evaluate([reports[0]!, { ...reports[1]!, id: 'jest-current' }])).toThrow(
      NormalizationError,
    );
    expect(() =>
      associateFrontendJestTests('jest-current', jestEvidence, [
        { findingId: 'jest-linked', testCaseIndex: 1 },
      ]),
    ).toThrow(NormalizationError);
  });

  it('states the evidence status consistently for a complete empty snapshot', () => {
    expect(evaluate([], []).card).toBe('No CI evidence available.');
    expect(evaluate([], []).summary).toBe('No CI evidence available.');
  });
});
