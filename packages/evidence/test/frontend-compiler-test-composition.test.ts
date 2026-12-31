import { describe, expect, it } from 'vitest';
import { evaluateFrontendCompilerTestComposition } from '../src/frontend-compiler-test-composition.js';
import {
  normalizeFrontendJestReport,
  associateFrontendJestTests,
} from '../src/frontend-jest-reports.js';

const scope = { installationId: 7, repositoryId: 8, headSha: 'c'.repeat(40) };
const compilerProject = (id = 'web', changes: Record<string, unknown> = {}) => ({
  ...scope,
  id,
  status: 'succeeded' as const,
  pinnedVersion: '5.9.3',
  executedVersion: '5.9.3',
  configPath: 'tsconfig.json',
  diagnostics: [{ code: 2304, category: 'error' as const, path: 'src/page.tsx' }],
  ...changes,
});
const rawJest = {
  success: false,
  numTotalTests: 2,
  numPassedTests: 1,
  numFailedTests: 1,
  numPendingTests: 0,
  numTodoTests: 0,
  numTotalTestSuites: 1,
  numFailedTestSuites: 1,
  numPassedTestSuites: 0,
  numPendingTestSuites: 0,
  testResults: [
    {
      name: '/repo/src/page.test.tsx',
      status: 'failed',
      assertionResults: [
        {
          ancestorTitles: ['Page'],
          title: 'renders title',
          status: 'failed',
          failureMessages: ['expected title'],
        },
        { ancestorTitles: ['Page'], title: 'has a link', status: 'passed', failureMessages: [] },
      ],
    },
  ],
};
const normalizedJest = normalizeFrontendJestReport(rawJest, {
  reportId: 'jest-current',
  scope,
  expectedScope: scope,
  repositoryRoot: '/repo',
  tier: 1,
  toolVersion: '30.0',
});
const matches = associateFrontendJestTests('jest-current', normalizedJest, [
  { testCaseIndex: 0, findingId: 'shared' },
]);
const findings = [
  { id: 'shared', evidenceLevel: 'model_inferred' as const },
  { id: 'compiler-only', evidenceLevel: 'model_inferred' as const },
  { id: 'test-only', evidenceLevel: 'static_tool' as const },
  { id: 'strong', evidenceLevel: 'runtime_verified' as const },
];
const base = {
  scope,
  complete: true as const,
  otherCiEvidencePresent: false,
  projects: [compilerProject()],
  findings,
  diagnosticLinks: [
    { findingId: 'shared', projectId: 'web', diagnosticIndex: 0, verified: true as const },
    { findingId: 'compiler-only', projectId: 'web', diagnosticIndex: 0, verified: true as const },
  ],
  reports: [{ ...scope, id: 'jest-current', evidence: normalizedJest }],
  testMatches: matches,
};

describe('FrontendForge compiler and test evidence composition', () => {
  it('combines a compiler error and normalized failed Jest assertion without duplicate findings', () => {
    const result = evaluateFrontendCompilerTestComposition(base);
    expect(result.findings).toEqual([
      { id: 'shared', evidenceLevel: 'test_reproduced' },
      { id: 'compiler-only', evidenceLevel: 'static_tool' },
      { id: 'test-only', evidenceLevel: 'static_tool' },
      { id: 'strong', evidenceLevel: 'runtime_verified' },
    ]);
    expect(result.findings).toHaveLength(findings.length);
    expect(result.availability.typescript).toBe('TypeScript diagnostics available.');
    expect(result.availability.tests).toBe('CI evidence available.');
  });

  it('keeps compiler setup partial, compiler-only evidence, and passing builds from elevating tests', () => {
    const partial = evaluateFrontendCompilerTestComposition({
      ...base,
      projects: [compilerProject('web', { status: 'partial' })],
      reports: [],
      testMatches: [],
    });
    expect(partial.findings.find(({ id }) => id === 'compiler-only')?.evidenceLevel).toBe(
      'model_inferred',
    );
    expect(partial.availability.typescript).toBe(
      'TypeScript diagnostics availability is incomplete.',
    );
    expect(partial.availability.tests).toBe('Jest/Vitest reports unavailable.');
    const failedSetup = evaluateFrontendCompilerTestComposition({
      ...base,
      projects: [compilerProject('web', { status: 'failed', diagnostics: [] })],
      reports: [],
      testMatches: [],
      diagnosticLinks: [],
    });
    expect(failedSetup.availability.typescript).toBe(
      'TypeScript diagnostics unavailable: compiler setup failed.',
    );
    const passing = normalizeFrontendJestReport(
      {
        ...rawJest,
        success: true,
        numTotalTests: 1,
        numPassedTests: 1,
        numFailedTests: 0,
        numFailedTestSuites: 0,
        numPassedTestSuites: 1,
        testResults: [
          {
            name: '/repo/src/page.test.tsx',
            status: 'passed',
            assertionResults: [
              {
                ancestorTitles: ['Page'],
                title: 'renders title',
                status: 'passed',
                failureMessages: [],
              },
            ],
          },
        ],
      },
      {
        reportId: 'passing',
        scope,
        expectedScope: scope,
        repositoryRoot: '/repo',
        tier: 1,
        toolVersion: '30.0',
      },
    );
    const passResult = evaluateFrontendCompilerTestComposition({
      ...base,
      projects: [compilerProject('web', { diagnostics: [] })],
      reports: [{ ...scope, id: 'passing', evidence: passing }],
      testMatches: [],
      diagnosticLinks: [],
    });
    expect(passResult.findings).toEqual(findings);
    expect(passResult.availability.typescript).toBe(
      'TypeScript compilation succeeded with no diagnostics.',
    );
  });

  it('rejects stale reports and invalid associations, independent of source input order', () => {
    expect(() =>
      evaluateFrontendCompilerTestComposition({
        ...base,
        reports: [{ ...scope, headSha: 'd'.repeat(40), id: 'stale', evidence: normalizedJest }],
      }),
    ).toThrow();
    expect(() =>
      evaluateFrontendCompilerTestComposition({
        ...base,
        testMatches: [{ findingId: 'shared', reportId: 'jest-current', testCaseIndex: 4 }],
      }),
    ).toThrow();
    const first = evaluateFrontendCompilerTestComposition(base);
    const reversed = evaluateFrontendCompilerTestComposition({
      ...base,
      projects: [...base.projects].reverse(),
      findings: [...base.findings].reverse(),
      diagnosticLinks: [...base.diagnosticLinks].reverse(),
      reports: [...base.reports].reverse(),
      testMatches: [...base.testMatches].reverse(),
    });
    expect(reversed.findings).toEqual([...first.findings].reverse());
  });

  it('retains source availability and does not report globally absent evidence when one source is present', () => {
    const compilerOnly = evaluateFrontendCompilerTestComposition({
      ...base,
      reports: [],
      testMatches: [],
      diagnosticLinks: [],
    });
    expect(compilerOnly.availability.typescript).toBe('TypeScript diagnostics available.');
    expect(compilerOnly.card).toContain('TypeScript diagnostics available.');
    expect(compilerOnly.card).not.toBe('No CI evidence available.');
  });
});
