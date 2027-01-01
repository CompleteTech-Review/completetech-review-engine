import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import { normalizeCoverage } from '../src/coverage.js';
import { normalizeToolJson } from '../src/json-normalizer.js';
import { normalizeJunit } from '../src/junit.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';

const root = '/synthetic/checkout';
const changedFiles: ChangedFile[] = [
  {
    path: 'src/changed.ts',
    lines: [
      { start: 10, end: 12 },
      { start: 20, end: 21 },
    ],
  },
];
const provenance: TrustedToolProvenance = {
  toolName: 'vitest',
  toolVersion: '5.1.0',
  tier: 1,
};

const locations = [
  ['first boundary', 10, 'changed_line'],
  ['first range end', 12, 'changed_line'],
  ['gap', 15, 'changed_file'],
  ['second range start', 20, 'changed_line'],
  ['second boundary', 21, 'changed_line'],
] as const;

function junit(records: string): Buffer {
  return Buffer.from(`<testsuite>${records}</testsuite>`);
}

function vitestJson(records: Array<{ name: string; assertions: unknown[]; status?: string }>) {
  const tests = records.flatMap((record) => record.assertions);
  const failed = tests.filter((test) => (test as { status: string }).status === 'failed').length;
  const passed = tests.filter((test) => (test as { status: string }).status === 'passed').length;
  const pending = tests.filter((test) => (test as { status: string }).status === 'pending').length;
  const todo = tests.filter((test) => (test as { status: string }).status === 'todo').length;
  return Buffer.from(
    JSON.stringify({
      success: failed === 0 && records.every((record) => record.status !== 'failed'),
      testResults: records.map((record) => ({
        name: record.name,
        status: record.status ?? 'passed',
        message: '',
        assertionResults: record.assertions,
      })),
      numPassedTests: passed,
      numFailedTests: failed,
      numPendingTests: pending,
      numTodoTests: todo,
      numTotalTests: passed + failed + pending + todo,
      numTotalTestSuites: records.length,
      numFailedTestSuites: records.filter((record) => record.status === 'failed').length,
      numPassedTestSuites: records.filter((record) => record.status !== 'failed').length,
      numPendingTestSuites: 0,
    }),
  );
}

describe('Tier 1 normalizer location consistency', () => {
  it('maps equivalent supported JUnit and Vitest locations across changed boundaries and gaps', () => {
    const junitCases = locations.map(
      ([label, line]) => `<testcase name="${label}" file="src/changed.ts" line="${line}"/>`,
    );
    junitCases.push('<testcase name="unchanged" file="src/steady.ts" line="10"/>');
    junitCases.push(
      '<testcase name="skip without location" file="src/changed.ts"><skipped/></testcase>',
    );
    const jUnit = normalizeJunit(junit(junitCases.join('')), provenance, changedFiles);

    const jsonRecords = [
      {
        name: 'src/changed.ts',
        assertions: [
          ...locations.map(([label, line]) => ({
            fullName: label,
            status: 'passed',
            failureMessages: [],
            location: { line },
          })),
          { fullName: 'skip without location', status: 'pending', failureMessages: [] },
        ],
      },
      {
        name: 'src/steady.ts',
        assertions: [
          { fullName: 'unchanged', status: 'passed', failureMessages: [], location: { line: 10 } },
        ],
      },
    ];
    const json = normalizeToolJson(vitestJson(jsonRecords), provenance, changedFiles, {
      format: 'vitest-json',
      origin: 'executed',
    });

    const expected = [
      ...locations.map(([label, line, change]) => ({
        name: label,
        path: 'src/changed.ts',
        line,
        change,
      })),
      { name: 'unchanged', path: 'src/steady.ts', line: 10, change: 'unchanged_file' },
      { name: 'skip without location', path: 'src/changed.ts', line: null, change: 'changed_file' },
    ];
    expect(jUnit.testCases).toMatchObject(
      expected.map(({ name, path, line, change }) => ({ name, path, line, change })),
    );
    const jsonExpected = [
      ...expected.slice(0, locations.length),
      expected[locations.length + 1]!,
      expected[locations.length]!,
    ];
    expect(json.results).toMatchObject(
      jsonExpected.map(({ name, path, line, change }) => ({
        name,
        path,
        startLine: line,
        change,
      })),
    );
  });

  it('keeps test outcome distinct from covered and uninstrumented coverage spans', () => {
    const report = normalizeJunit(
      junit(
        '<testcase name="fails on covered line" file="src/changed.ts" line="10"><failure>expected value</failure></testcase>',
      ),
      provenance,
      changedFiles,
    );
    const coverage = normalizeCoverage(
      Buffer.from(`SF:${root}/src/changed.ts\nDA:10,1\nDA:12,0\nend_of_record\n`),
      { toolName: 'coverage', toolVersion: '1.0', tier: 1 },
      changedFiles,
      { format: 'lcov', repositoryRoot: root },
    );

    expect(report.testCases[0]).toMatchObject({
      status: 'failed',
      line: 10,
      change: 'changed_line',
    });
    expect(coverage.files).toEqual([
      {
        path: 'src/changed.ts',
        reported: true,
        covered: [{ start: 10, end: 10 }],
        uncovered: [{ start: 12, end: 12 }],
        notInstrumented: [
          { start: 11, end: 11 },
          { start: 20, end: 21 },
        ],
      },
    ]);
  });

  it('rejects absolute paths outside the checkout in each adapter', () => {
    expect(() =>
      normalizeJunit(
        junit('<testcase name="outside" file="/other/checkout/src/changed.ts" line="10"/>'),
        provenance,
        changedFiles,
        { repositoryRoot: root },
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      normalizeToolJson(
        vitestJson([
          {
            name: '/other/checkout/src/changed.ts',
            assertions: [
              {
                fullName: 'outside',
                status: 'passed',
                failureMessages: [],
                location: { line: 10 },
              },
            ],
          },
        ]),
        provenance,
        changedFiles,
        { format: 'vitest-json', origin: 'executed', repositoryRoot: root },
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      normalizeCoverage(
        Buffer.from('SF:/other/checkout/src/changed.ts\nDA:10,1\nend_of_record\n'),
        { toolName: 'coverage', toolVersion: '1.0', tier: 1 },
        changedFiles,
        { format: 'lcov', repositoryRoot: root },
      ),
    ).toThrow(NormalizationError);
  });
});
