import { describe, expect, it } from 'vitest';
import { normalizeFrontendJestReport } from '../src/frontend-jest-reports.js';
import { normalizeJunit } from '../src/junit.js';
import type { ChangedFile } from '../src/changed-lines.js';
import type { TrustedToolProvenance } from '../src/sarif.js';

const scope = { installationId: 1, repositoryId: 2, headSha: 'a'.repeat(40) };
const jestProvenance = {
  reportId: 'parity-jest',
  scope,
  expectedScope: scope,
  repositoryRoot: '/repo',
  tier: 1 as const,
  toolVersion: '30.0',
};
const junitProvenance: TrustedToolProvenance = {
  toolName: 'junit-fixture',
  toolVersion: '1.0',
  tier: 1,
};
const changedFiles: ChangedFile[] = [
  { path: 'src/a.test.ts', lines: [{ start: 8, end: 8 }] },
  { path: 'src/b.test.ts', lines: [{ start: 1, end: 3 }] },
];

const assertions = [
  { file: 'src/a.test.ts', name: 'same name', status: 'failed' },
  { file: 'src/b.test.ts', name: 'same name', status: 'passed' },
  { file: 'src/a.test.ts', name: 'parameterized value 1', status: 'passed' },
  { file: 'src/a.test.ts', name: 'parameterized value 2', status: 'skipped' },
] as const;

function jestReport(
  cases: readonly {
    file: string;
    name: string;
    status: 'passed' | 'failed' | 'skipped';
    line?: number;
  }[],
  overrides: Record<string, unknown> = {},
) {
  const byFile = new Map<string, (typeof cases)[number][]>();
  for (const test of cases) byFile.set(test.file, [...(byFile.get(test.file) ?? []), test]);
  const results = [...byFile].map(([file, tests]) => {
    const failed = tests.some(({ status }) => status === 'failed');
    return {
      name: `/repo/${file}`,
      status: failed
        ? 'failed'
        : tests.every(({ status }) => status === 'skipped')
          ? 'pending'
          : 'passed',
      assertionResults: tests.map(({ name, status }) => ({
        ancestorTitles: [],
        title: name,
        status: status === 'skipped' ? 'pending' : status,
        failureMessages: status === 'failed' ? ['synthetic failure'] : [],
      })),
    };
  });
  const passed = cases.filter(({ status }) => status === 'passed').length;
  const failed = cases.filter(({ status }) => status === 'failed').length;
  const pending = cases.filter(({ status }) => status === 'skipped').length;
  return {
    success: failed === 0,
    numTotalTests: cases.length,
    numPassedTests: passed,
    numFailedTests: failed,
    numPendingTests: pending,
    numTodoTests: 0,
    numTotalTestSuites: results.length,
    numFailedTestSuites: results.filter(({ status }) => status === 'failed').length,
    numPassedTestSuites: results.filter(({ status }) => status === 'passed').length,
    numPendingTestSuites: results.filter(({ status }) => status === 'pending').length,
    testResults: results,
    ...overrides,
  };
}

function junitReport(
  cases: readonly {
    file: string;
    name: string;
    status: 'passed' | 'failed' | 'skipped';
    line?: number;
  }[],
): Uint8Array {
  const body = cases
    .map(({ file, name, status, line }) => {
      const outcome =
        status === 'failed'
          ? '<failure>synthetic failure</failure>'
          : status === 'skipped'
            ? '<skipped/>'
            : '';
      return `<testcase name="${name}" file="${file}"${line === undefined ? '' : ` line="${line}"`}>${outcome}</testcase>`;
    })
    .join('');
  return Buffer.from(`<testsuite>${body}</testsuite>`);
}

const expectedCases = [
  { path: 'src/a.test.ts', name: 'same name', status: 'failed', change: 'changed_file' },
  { path: 'src/b.test.ts', name: 'same name', status: 'passed', change: 'changed_file' },
  {
    path: 'src/a.test.ts',
    name: 'parameterized value 1',
    status: 'passed',
    change: 'changed_file',
  },
  {
    path: 'src/a.test.ts',
    name: 'parameterized value 2',
    status: 'skipped',
    change: 'changed_file',
  },
];
const byIdentity = <T extends { path: string | null; name: string }>(cases: readonly T[]) =>
  [...cases].sort((left, right) =>
    `${left.path ?? ''}\0${left.name}`.localeCompare(`${right.path ?? ''}\0${right.name}`),
  );

describe('Tier 1 Jest and JUnit normalization parity', () => {
  it('matches the independent outcome and file-identity oracle for a paired run', () => {
    const jest = normalizeFrontendJestReport(jestReport(assertions), {
      ...jestProvenance,
      changedFiles,
    });
    const junit = normalizeJunit(junitReport(assertions), junitProvenance, changedFiles);

    // These expectations are deliberately independent of either adapter's output.
    const project = (cases: typeof jest.testCases) =>
      cases.map(({ path, name, status, change }) => ({ path, name, status, change }));
    expect(byIdentity(project(jest.testCases))).toEqual(byIdentity(expectedCases));
    expect(byIdentity(project(junit.testCases))).toEqual(byIdentity(expectedCases));
    expect(jest.summary).toMatchObject({
      tests: 4,
      passed: 2,
      failed: 1,
      error: 0,
      skipped: 1,
      failingOnChangedLines: 0,
    });
    expect(junit.summary).toMatchObject({
      tests: 4,
      passed: 2,
      failed: 1,
      error: 0,
      skipped: 1,
      failingOnChangedLines: 0,
    });
    const duplicateNames = jest.testCases.filter(({ name }) => name === 'same name');
    expect(duplicateNames.map(({ path }) => path)).toEqual(['src/a.test.ts', 'src/b.test.ts']);
  });

  it('uses JUnit line evidence only when that adapter receives a line', () => {
    const withLine = assertions.map((test) =>
      test.name === 'same name' && test.file === 'src/a.test.ts' ? { ...test, line: 8 } : test,
    );
    const jest = normalizeFrontendJestReport(jestReport(withLine), {
      ...jestProvenance,
      changedFiles,
    });
    const junit = normalizeJunit(junitReport(withLine), junitProvenance, changedFiles);
    expect(jest.testCases[0]).toMatchObject({
      path: 'src/a.test.ts',
      line: null,
      change: 'changed_file',
    });
    expect(junit.testCases[0]).toMatchObject({
      path: 'src/a.test.ts',
      line: 8,
      change: 'changed_line',
    });
    expect(jest.summary.failingOnChangedLines).toBe(0);
    expect(junit.summary.failingOnChangedLines).toBe(1);
  });

  it('records skipped-only runs and documents adapter-specific non-execution representations', () => {
    const skipped = [{ file: 'src/a.test.ts', name: 'pending case', status: 'skipped' as const }];
    const jestSkipped = normalizeFrontendJestReport(jestReport(skipped), jestProvenance);
    const junitSkipped = normalizeJunit(junitReport(skipped), junitProvenance, []);
    expect(jestSkipped.summary).toMatchObject({ tests: 1, passed: 0, failed: 0, skipped: 1 });
    expect(junitSkipped.summary).toMatchObject({ tests: 1, passed: 0, failed: 0, skipped: 1 });

    const emptyJest = jestReport([]);
    expect(normalizeFrontendJestReport(emptyJest, jestProvenance).testCases).toEqual([]);
    expect(() => normalizeJunit(Buffer.from('<testsuite/>'), junitProvenance, [])).toThrow();

    const startupFailure = jestReport([], {
      numTotalTestSuites: 1,
      numFailedTestSuites: 1,
      numPassedTestSuites: 0,
      numPendingTestSuites: 0,
      success: false,
      testResults: [{ name: '/repo/src/a.test.ts', status: 'failed', assertionResults: [] }],
    });
    expect(normalizeFrontendJestReport(startupFailure, jestProvenance).testCases).toEqual([]);
  });

  it('rejects contradictory totals independently in both report formats', () => {
    expect(() =>
      normalizeFrontendJestReport(jestReport(assertions, { numFailedTests: 2 }), jestProvenance),
    ).toThrow();
    const contradictory = Buffer.from('<testsuite tests="2"><testcase name="only"/></testsuite>');
    expect(() => normalizeJunit(contradictory, junitProvenance, [])).toThrow();
  });
});
