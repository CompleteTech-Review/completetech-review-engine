import { describe, expect, it } from 'vitest';
import {
  normalizeFrontendJestReport,
  associateFrontendJestTests,
} from '../src/frontend-jest-reports.js';
import { evaluateFrontendCi } from '../src/frontend-forge-ci.js';
import { NormalizationError } from '../src/sarif.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const provenance = {
  reportId: 'jest-current',
  scope,
  expectedScope: scope,
  repositoryRoot: '/repo',
  tier: 1 as const,
  toolVersion: '30.0',
};
const report = (overrides: Record<string, unknown> = {}) => ({
  success: false,
  numTotalTests: 3,
  numPassedTests: 0,
  numFailedTests: 2,
  numPendingTests: 1,
  numTodoTests: 0,
  numTotalTestSuites: 2,
  numFailedTestSuites: 2,
  numPassedTestSuites: 0,
  numPendingTestSuites: 0,
  testResults: [
    {
      name: '/repo/src/a.test.ts',
      status: 'failed',
      assertionResults: [
        {
          ancestorTitles: ['suite'],
          title: 'same',
          fullName: 'suite same',
          status: 'failed',
          failureMessages: ['boom'],
        },
        {
          ancestorTitles: ['suite'],
          title: 'renders parameter 1',
          fullName: 'suite renders parameter 1',
          status: 'pending',
          failureMessages: [],
        },
      ],
    },
    {
      name: '/repo/src/b.test.ts',
      status: 'failed',
      assertionResults: [
        {
          ancestorTitles: ['other'],
          title: 'same',
          fullName: 'other same',
          status: 'failed',
          failureMessages: ['boom2'],
        },
      ],
    },
  ],
  ...overrides,
});

describe('FrontendForge Jest report adapter', () => {
  it('maps file-scoped duplicate names and parameterized assertions with verified scope', () => {
    const normalized = normalizeFrontendJestReport(report(), provenance);
    expect(normalized.testCases.map(({ path, name, status }) => [path, name, status])).toEqual([
      ['src/a.test.ts', 'suite same', 'failed'],
      ['src/a.test.ts', 'suite renders parameter 1', 'skipped'],
      ['src/b.test.ts', 'other same', 'failed'],
    ]);
    const matches = associateFrontendJestTests(provenance.reportId, normalized, [
      { testCaseIndex: 0, findingId: 'one' },
      { testCaseIndex: 2, findingId: 'two' },
    ]);
    expect(
      evaluateFrontendCi({
        scope,
        complete: true,
        otherCiEvidencePresent: false,
        reports: [{ ...scope, id: provenance.reportId, evidence: normalized }],
        findings: [
          { id: 'one', evidenceLevel: 'model_inferred' },
          { id: 'two', evidenceLevel: 'static_tool' },
        ],
        matches,
      }).findings.map(({ evidenceLevel }) => evidenceLevel),
    ).toEqual(['test_reproduced', 'test_reproduced']);
  });

  it('rejects contradictory totals, malformed or stale paths and provenance', () => {
    expect(() => normalizeFrontendJestReport(report({ numTotalTests: 2 }), provenance)).toThrow(
      NormalizationError,
    );
    for (const name of ['/elsewhere/a.test.ts', '/repo/../secret.test.ts', '../secret.test.ts'])
      expect(() =>
        normalizeFrontendJestReport(
          report({
            testResults: [{ name, status: 'passed', assertionResults: [] }],
            numTotalTests: 0,
            numPassedTests: 0,
            numFailedTests: 0,
            numPendingTests: 0,
            numTodoTests: 0,
            numTotalTestSuites: 1,
            numFailedTestSuites: 0,
            numPassedTestSuites: 1,
            numPendingTestSuites: 0,
            success: true,
          }),
          provenance,
        ),
      ).toThrow();
    expect(() =>
      normalizeFrontendJestReport(report(), {
        ...provenance,
        scope: { ...scope, headSha: 'b'.repeat(40) },
      }),
    ).toThrow();
  });

  it('does not turn suite startup failures, skipped results or empty runs into test evidence', () => {
    const startup = report({
      testResults: [{ name: '/repo/a.test.ts', status: 'failed', assertionResults: [] }],
      numTotalTests: 0,
      numPassedTests: 0,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      numTotalTestSuites: 1,
      numFailedTestSuites: 1,
      numPassedTestSuites: 0,
      numPendingTestSuites: 0,
    });
    expect(normalizeFrontendJestReport(startup, provenance).testCases).toEqual([]);
    const empty = report({
      testResults: [],
      numTotalTests: 0,
      numPassedTests: 0,
      numFailedTests: 0,
      numPendingTests: 0,
      numTodoTests: 0,
      numTotalTestSuites: 0,
      numFailedTestSuites: 0,
      numPassedTestSuites: 0,
      numPendingTestSuites: 0,
      success: true,
    });
    expect(normalizeFrontendJestReport(empty, provenance).testCases).toEqual([]);
    expect(
      associateFrontendJestTests(
        provenance.reportId,
        normalizeFrontendJestReport(empty, provenance),
        [],
      ),
    ).toEqual([]);
    expect(() =>
      associateFrontendJestTests(
        provenance.reportId,
        normalizeFrontendJestReport(report(), provenance),
        [
          { testCaseIndex: 0, findingId: 'one' },
          { testCaseIndex: 0, findingId: 'two' },
        ],
      ),
    ).toThrow();
  });
});
