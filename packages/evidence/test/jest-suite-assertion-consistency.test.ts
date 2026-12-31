import { describe, expect, it } from 'vitest';
import {
  associateFrontendJestTests,
  normalizeFrontendJestReport,
} from '../src/frontend-jest-reports.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const provenance = {
  reportId: 'jest-consistency',
  scope,
  expectedScope: scope,
  repositoryRoot: '/repo',
  tier: 1 as const,
  toolVersion: '30.0',
};

type AssertionStatus = 'passed' | 'failed' | 'pending' | 'todo';
type FileStatus = 'passed' | 'failed' | 'pending';
interface FixtureAssertion {
  title: string;
  status: AssertionStatus;
}
interface FixtureFile {
  name: string;
  status: FileStatus;
  assertionResults: FixtureAssertion[];
}

/** Creates a fixture whose report-wide counters match its file and assertion rows. */
function fixture(files: FixtureFile[], success = false) {
  const assertions = files.flatMap(({ assertionResults }) => assertionResults);
  return {
    success,
    numTotalTests: assertions.length,
    numPassedTests: assertions.filter(({ status }) => status === 'passed').length,
    numFailedTests: assertions.filter(({ status }) => status === 'failed').length,
    numPendingTests: assertions.filter(({ status }) => status === 'pending').length,
    numTodoTests: assertions.filter(({ status }) => status === 'todo').length,
    numTotalTestSuites: files.length,
    numFailedTestSuites: files.filter(({ status }) => status === 'failed').length,
    numPassedTestSuites: files.filter(({ status }) => status === 'passed').length,
    numPendingTestSuites: files.filter(({ status }) => status === 'pending').length,
    testResults: files.map((file) => ({
      ...file,
      assertionResults: file.assertionResults.map((assertion) => ({
        title: assertion.title,
        ancestorTitles: ['shared suite'],
        status: assertion.status,
        failureMessages: assertion.status === 'failed' ? ['assertion failed'] : [],
      })),
    })),
  };
}

const passedWithFailure: FixtureFile = {
  name: '/repo/src/a.test.ts',
  status: 'passed',
  assertionResults: [{ title: 'same title', status: 'failed' }],
};
const failedWithFailure: FixtureFile = {
  name: '/repo/src/b.test.ts',
  status: 'failed',
  assertionResults: [{ title: 'same title', status: 'failed' }],
};

function noUsableAssociations(input: unknown): unknown[] {
  try {
    const normalized = normalizeFrontendJestReport(input, provenance);
    return associateFrontendJestTests(provenance.reportId, normalized, [
      { testCaseIndex: 0, findingId: 'finding' },
    ]);
  } catch {
    return [];
  }
}

describe('Jest suite and assertion consistency', () => {
  it.each([
    [passedWithFailure, failedWithFailure],
    [failedWithFailure, passedWithFailure],
  ])('rejects a passed file with a failed assertion regardless of file order', (...files) => {
    const input = fixture(files as FixtureFile[]);
    expect(() => normalizeFrontendJestReport(input, provenance)).toThrow();
    expect(noUsableAssociations(input)).toEqual([]);
  });

  it.each<AssertionStatus>(['passed', 'failed'])(
    'rejects %s assertions in a pending suite',
    (status) => {
      const input = fixture([
        {
          name: '/repo/src/pending.test.ts',
          status: 'pending',
          assertionResults: [{ title: 'not pending', status }],
        },
      ]);
      expect(() => normalizeFrontendJestReport(input, provenance)).toThrow();
      expect(noUsableAssociations(input)).toEqual([]);
    },
  );

  it('preserves setup failures without failed assertions and pending/todo counts in valid mixed suites', () => {
    const input = fixture([
      {
        name: '/repo/src/setup.test.ts',
        status: 'failed',
        assertionResults: [],
      },
      {
        name: '/repo/src/a.test.ts',
        status: 'failed',
        assertionResults: [{ title: 'same title', status: 'failed' }],
      },
      {
        name: '/repo/src/b.test.ts',
        status: 'failed',
        assertionResults: [
          { title: 'same title', status: 'failed' },
          { title: 'other passing case', status: 'passed' },
          { title: 'pending case', status: 'pending' },
        ],
      },
      {
        name: '/repo/src/skipped.test.ts',
        status: 'passed',
        assertionResults: [{ title: 'todo case', status: 'todo' }],
      },
      {
        name: '/repo/src/pending.test.ts',
        status: 'pending',
        assertionResults: [
          { title: 'pending case', status: 'pending' },
          { title: 'todo in pending suite', status: 'todo' },
        ],
      },
    ]);
    const normalized = normalizeFrontendJestReport(input, provenance);
    expect(normalized.summary).toMatchObject({ tests: 7, passed: 1, failed: 2, skipped: 4 });
    const linked = associateFrontendJestTests(provenance.reportId, normalized, [
      { testCaseIndex: 0, findingId: 'failed-a' },
      { testCaseIndex: 1, findingId: 'failed-b' },
    ]);
    expect(linked).toEqual([
      { findingId: 'failed-a', reportId: provenance.reportId, testCaseIndex: 0 },
      { findingId: 'failed-b', reportId: provenance.reportId, testCaseIndex: 1 },
    ]);
  });
});
