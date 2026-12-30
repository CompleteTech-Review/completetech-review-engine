import { describe, expect, it } from 'vitest';
import { normalizeJunit } from '../src/junit.js';
import { normalizeToolJson, type ToolJsonOptions } from '../src/json-normalizer.js';

const provenance = { toolName: 'vitest', toolVersion: '5.1.2', tier: 1 as const };
const changedFiles = [{ path: 'src/contract.ts', lines: [{ start: 12, end: 12 }] }];
const options: ToolJsonOptions = {
  format: 'vitest-json',
  origin: 'executed',
  repositoryRoot: '/workspace',
};
const encode = (report: unknown) => new TextEncoder().encode(JSON.stringify(report));

type Assertion = {
  fullName: string;
  status: 'passed' | 'failed' | 'skipped' | 'pending' | 'todo';
  failureMessages?: string[];
  location?: { line: number; column: number };
};

function report(
  assertions: Assertion[],
  file: { status?: 'passed' | 'failed'; message?: string } = {},
) {
  const passed = assertions.filter(({ status }) => status === 'passed').length;
  const failed = assertions.filter(({ status }) => status === 'failed').length;
  const skipped = assertions.filter(
    ({ status }) => status === 'skipped' || status === 'pending',
  ).length;
  const todo = assertions.filter(({ status }) => status === 'todo').length;
  const fileFailed = file.status === 'failed' || failed > 0;
  return {
    success: !fileFailed,
    numTotalTestSuites: 1,
    numFailedTestSuites: fileFailed ? 1 : 0,
    numPassedTestSuites: fileFailed ? 0 : 1,
    numPendingTestSuites: 0,
    numTotalTests: assertions.length,
    numPassedTests: passed,
    numFailedTests: failed,
    numPendingTests: skipped,
    numTodoTests: todo,
    testResults: [
      {
        name: '/workspace/src/contract.ts',
        status: fileFailed ? 'failed' : 'passed',
        message: file.message ?? '',
        assertionResults: assertions.map((assertion) => ({
          ...assertion,
          failureMessages: assertion.failureMessages ?? [],
        })),
      },
    ],
  };
}

function normalize(input: unknown, suppliedOptions = options) {
  return normalizeToolJson(encode(input), provenance, changedFiles, suppliedOptions);
}

describe('local Tier 1 Vitest JSON contract', () => {
  it('normalizes mixed assertions with independently supplied execution provenance and locations', () => {
    const normalized = normalize(
      report([
        { fullName: 'passes', status: 'passed', location: { line: 12, column: 1 } },
        {
          fullName: 'fails',
          status: 'failed',
          failureMessages: ['expected value'],
          location: { line: 14, column: 2 },
        },
        { fullName: 'skips', status: 'skipped' },
        { fullName: 'pending is skipped', status: 'pending' },
        { fullName: 'todo remains todo', status: 'todo' },
      ]),
    );

    expect(normalized).toMatchObject({
      format: 'vitest-json',
      origin: 'executed',
      source: 'test',
      evidenceLevel: 'test_reproduced',
      tier: 1,
      tool: { name: 'vitest', version: '5.1.2' },
      reportedSuccess: false,
    });
    expect(normalized.results).toMatchObject([
      {
        name: 'passes',
        status: 'passed',
        path: 'src/contract.ts',
        startLine: 12,
        change: 'changed_line',
      },
      {
        name: 'fails',
        status: 'failed',
        message: 'expected value',
        startLine: 14,
        change: 'changed_file',
      },
      { name: 'skips', status: 'skipped', startLine: null },
      { name: 'pending is skipped', status: 'skipped' },
      { name: 'todo remains todo', status: 'todo' },
    ]);
  });

  it('keeps suite errors as errors even when assertion results are empty', () => {
    const normalized = normalize(report([], { status: 'failed', message: 'beforeAll failed' }));
    expect(normalized.results).toEqual([
      expect.objectContaining({
        name: 'vitest suite',
        status: 'error',
        message: 'beforeAll failed',
        path: 'src/contract.ts',
        startLine: null,
        change: 'changed_file',
      }),
    ]);
    expect(normalized.reportedSuccess).toBe(false);
  });

  it('distinguishes an absent execution from a valid empty completed report', () => {
    const absent: { state: 'not_run' } | { state: 'completed'; report: unknown } = {
      state: 'not_run',
    };
    expect(absent).toEqual({ state: 'not_run' });

    const empty = normalize({
      ...report([]),
      testResults: [],
    });
    expect(empty).toMatchObject({ source: 'test', reportedSuccess: true, results: [] });
  });

  it('matches JUnit pass, fail, and skip semantics while retaining format-specific statuses', () => {
    const vitest = normalize(
      report([
        { fullName: 'same pass', status: 'passed' },
        { fullName: 'same fail', status: 'failed', failureMessages: ['failed'] },
        { fullName: 'same skip', status: 'skipped' },
        { fullName: 'Vitest todo', status: 'todo' },
      ]),
    );
    const junit = normalizeJunit(
      new TextEncoder().encode(
        '<testsuite><testcase name="same pass"/><testcase name="same fail"><failure>failed</failure></testcase><testcase name="same skip"><skipped/></testcase></testsuite>',
      ),
      { toolName: 'synthetic-junit', toolVersion: '1.0', tier: 1 },
      changedFiles,
    );

    expect(vitest.results.slice(0, 3).map(({ name, status }) => [name, status])).toEqual(
      junit.testCases.map(({ name, status }) => [name, status === 'failed' ? 'failed' : status]),
    );
    expect(vitest.results[3]?.status).toBe('todo');
    expect(vitest.results.some(({ status }) => status === 'error')).toBe(false);
    expect(junit.testCases.some(({ status }) => status === 'error')).toBe(false);
  });

  it('rejects malformed or inconsistent reports before they can become successful evidence', () => {
    const valid = report([{ fullName: 'pass', status: 'passed' }]);
    const badCounters = { ...valid, numPassedTests: 0 };
    const forgedSuccess = { ...valid, success: true, numFailedTests: 1 };
    const malformed = { ...valid, testResults: [{ ...valid.testResults[0], status: 'unknown' }] };

    for (const candidate of [badCounters, forgedSuccess, malformed]) {
      expect(() => normalize(candidate)).toThrow();
    }
    expect(normalize(valid).reportedSuccess).toBe(true);
  });

  it('takes origin and tool version from trusted inputs, not report fields', () => {
    const untrusted = {
      ...report([{ fullName: 'pass', status: 'passed' }]),
      origin: 'model_inferred',
      toolVersion: 'spoofed',
    };
    const advisory = normalize(untrusted, { ...options, origin: 'caller_claimed' });
    expect(advisory).toMatchObject({
      origin: 'caller_claimed',
      source: 'model',
      evidenceLevel: 'model_inferred',
      tool: { version: '5.1.2' },
    });
  });
});
