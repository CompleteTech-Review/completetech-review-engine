import { describe, expect, it } from 'vitest';
import {
  normalizeToolJson,
  TOOL_JSON_MAX_BYTES,
  TOOL_JSON_MAX_DEPTH,
  TOOL_JSON_MAX_ITEMS,
  TOOL_JSON_MAX_RESULTS,
  type ToolJsonOptions,
} from '../src/json-normalizer.js';
import { NormalizationError } from '../src/sarif.js';

const options: ToolJsonOptions = {
  format: 'eslint-json',
  origin: 'executed',
  repositoryRoot: '/repo',
};
const provenance = { toolName: 'eslint', toolVersion: '10.15.0', tier: 0 as const };
const changes = [{ path: 'src/a.ts', lines: [{ start: 8, end: 10 }] }];
const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));
const diagnostic = () => ({
  ruleId: 'no-eval',
  severity: 2,
  message: 'Avoid eval',
  line: 7,
  endLine: 8,
  column: 1,
  endColumn: 3,
});
const eslint = () => [
  {
    filePath: '/repo/src/a.ts',
    messages: [diagnostic()],
    errorCount: 1,
    warningCount: 0,
    suppressedMessages: [],
  },
];
const assertion = (status = 'failed') => ({
  fullName: 'suite test',
  status,
  failureMessages: status === 'failed' ? ['expected true'] : [],
  location: { line: 8, column: 2 },
});
const vitest = () => ({
  numTotalTestSuites: 1,
  numFailedTestSuites: 1,
  numPassedTestSuites: 0,
  numPendingTestSuites: 0,
  success: false,
  numTotalTests: 1,
  numPassedTests: 0,
  numFailedTests: 1,
  numPendingTests: 0,
  numTodoTests: 0,
  testResults: [
    { name: '/repo/src/a.ts', status: 'failed', message: '', assertionResults: [assertion()] },
  ],
});
const vitestOptions: ToolJsonOptions = { ...options, format: 'vitest-json' };
function normalize(value: unknown, opts = options) {
  return normalizeToolJson(
    bytes(value),
    { ...provenance, toolName: opts.format === 'vitest-json' ? 'vitest' : 'eslint' },
    changes,
    opts,
  );
}
function rejects(value: unknown, opts = options, reason = 'invalid_json') {
  expect(() => normalize(value, opts)).toThrow(`Evidence normalization ${reason}`);
}

describe('bounded tool-specific JSON', () => {
  it('normalizes ESLint and matches any changed line in an inclusive diagnostic span', () => {
    expect(normalize(eslint())).toEqual({
      format: 'eslint-json',
      origin: 'executed',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      tool: { name: 'eslint', version: '10.15.0' },
      reportedSuccess: null,
      results: [
        {
          name: 'no-eval',
          message: 'Avoid eval',
          status: 'diagnostic',
          severity: 'high',
          path: 'src/a.ts',
          startLine: 7,
          endLine: 8,
          change: 'changed_line',
        },
      ],
    });
  });
  it('converts the exclusive ESLint end column before matching changed lines', () => {
    const report = eslint();
    Object.assign(report[0]!.messages[0]!, { line: 3, endLine: 5, endColumn: 1 });
    const output = normalizeToolJson(
      bytes(report),
      provenance,
      [{ path: 'src/a.ts', lines: [{ start: 5, end: 5 }] }],
      options,
    );
    expect(output.results[0]).toMatchObject({
      startLine: 3,
      endLine: 4,
      change: 'changed_file',
    });
  });
  it.each([
    { line: 7, endLine: 8, endColumn: 1, expectedEnd: 7, change: 'changed_file' },
    { line: 7, endLine: 8, endColumn: 2, expectedEnd: 8, change: 'changed_line' },
    { line: 7, endLine: 8, endColumn: undefined, expectedEnd: 8, change: 'changed_line' },
    { line: 8, endLine: 8, endColumn: 1, expectedEnd: 8, change: 'changed_line' },
    { line: 1, endLine: 2, endColumn: 1, expectedEnd: 1, change: 'changed_file' },
    {
      line: 1,
      endLine: Number.MAX_SAFE_INTEGER,
      endColumn: 1,
      expectedEnd: Number.MAX_SAFE_INTEGER - 1,
      change: 'changed_line',
    },
  ])('safely maps ESLint endpoint edge case %s', ({ expectedEnd, change, ...fields }) => {
    const report = eslint();
    Object.assign(report[0]!.messages[0]!, fields);
    expect(normalize(report).results[0]).toMatchObject({ endLine: expectedEnd, change });
  });
  it('preserves file-only diagnostics, warnings, null rule IDs and unchanged locations', () => {
    const file = eslint()[0]!;
    Object.assign(file.messages[0]!, {
      ruleId: null,
      severity: 1,
      line: undefined,
      endLine: undefined,
      column: undefined,
      endColumn: undefined,
    });
    Object.assign(file, { errorCount: 0, warningCount: 1 });
    expect(normalize([file]).results[0]).toMatchObject({
      name: 'eslint',
      severity: 'medium',
      startLine: null,
      change: 'changed_file',
    });
    file.filePath = './other.ts';
    expect(normalize([file]).results[0]!.change).toBe('unchanged_file');
  });
  it('retains fatal parser errors without treating them as rule findings', () => {
    const report = eslint();
    Object.assign(report[0]!.messages[0]!, { fatal: true, ruleId: null });
    Object.assign(report[0]!, { fatalErrorCount: 1 });
    expect(normalize(report).results[0]).toMatchObject({ status: 'error', name: 'eslint' });
  });
  it.each(['caller_claimed', 'model_inferred'] as const)(
    'keeps %s reports advisory despite forged authority fields',
    (origin) => {
      const report = vitest();
      Object.assign(report, {
        origin: 'executed',
        source: 'runtime',
        evidenceLevel: 'runtime_verified',
        tier: 2,
      });
      Object.assign(report.testResults[0]!.assertionResults[0]!, {
        evidenceLevel: 'test_reproduced',
      });
      const result = normalize(report, { ...vitestOptions, origin });
      expect(result).toMatchObject({
        source: 'model',
        evidenceLevel: 'model_inferred',
        origin,
        tier: 0,
      });
      expect(result.results[0]).not.toHaveProperty('evidenceLevel');
    },
  );
  it('only the separate trusted execution attestation changes source and level', () => {
    const report = vitest();
    expect(normalize(report, vitestOptions)).toMatchObject({
      source: 'test',
      evidenceLevel: 'test_reproduced',
    });
    expect(normalize(report, { ...vitestOptions, origin: 'caller_claimed' })).toMatchObject({
      source: 'model',
      evidenceLevel: 'model_inferred',
    });
  });
  it.each(['passed', 'skipped', 'pending', 'todo'])(
    'preserves Vitest %s status and validates assertion accounting',
    (status) => {
      const report = vitest();
      report.success = true;
      report.numFailedTestSuites = 0;
      report.numPassedTestSuites = 1;
      Object.assign(report, {
        numFailedTests: 0,
        numPassedTests: status === 'passed' ? 1 : 0,
        numPendingTests: ['skipped', 'pending'].includes(status) ? 1 : 0,
        numTodoTests: status === 'todo' ? 1 : 0,
      });
      report.testResults[0]!.status = 'passed';
      report.testResults[0]!.assertionResults = [assertion(status)];
      expect(normalize(report, vitestOptions).results[0]!.status).toBe(
        status === 'pending' ? 'skipped' : status,
      );
    },
  );
  it('preserves a failed file when nested hook errors are absent from flat Vitest JSON', () => {
    // Vitest 5.1.0: nested describe afterAll throws after its only assertion passes.
    const report = vitest();
    Object.assign(report, {
      numTotalTestSuites: 2,
      numFailedTestSuites: 2,
      numPassedTests: 1,
      numFailedTests: 0,
    });
    report.testResults[0]!.assertionResults = [assertion('passed')];
    expect(normalize(report, vitestOptions)).toMatchObject({
      reportedSuccess: false,
      results: [
        { status: 'passed', severity: 'info', message: null },
        {
          name: 'vitest suite',
          status: 'error',
          severity: 'high',
          path: 'src/a.ts',
          startLine: null,
          endLine: null,
          change: 'changed_file',
          message: null,
        },
      ],
    });
    rejects({ ...report, success: true }, vitestOptions);
  });
  it('preserves final passed retry status while validating historical failure messages', () => {
    const report = vitest();
    Object.assign(report, {
      success: true,
      numFailedTestSuites: 0,
      numPassedTestSuites: 1,
      numFailedTests: 0,
      numPassedTests: 1,
    });
    report.testResults[0]!.status = 'passed';
    const retry = assertion('passed');
    retry.failureMessages = ['Error: synthetic retry failure'];
    report.testResults[0]!.assertionResults = [retry];
    expect(normalize(report, vitestOptions)).toMatchObject({
      reportedSuccess: true,
      results: [{ status: 'passed', severity: 'info', message: null }],
    });
    retry.failureMessages = ['x'.repeat(2000)];
    expect(normalize(report, vitestOptions).results[0]).toMatchObject({
      status: 'passed',
      message: null,
    });
    retry.failureMessages = Array.from({ length: 100 }, () => 'bounded historical error');
    expect(normalize(report, vitestOptions).results).toHaveLength(1);
    retry.failureMessages.push('too many');
    rejects(report, vitestOptions, 'size_limit');
    retry.failureMessages = ['x'.repeat(2001)];
    rejects(report, vitestOptions);
    retry.failureMessages = [1] as unknown as string[];
    rejects(report, vitestOptions);
    retry.failureMessages = [''];
    rejects(report, vitestOptions);
  });
  it('keeps the existing Vitest location span separate from ESLint exclusive endpoints', () => {
    const report = vitest();
    Object.assign(report.testResults[0]!.assertionResults[0]!.location, {
      line: 7,
      column: 1,
      endLine: 8,
      endColumn: 1,
    });
    expect(normalize(report, vitestOptions).results[0]).toMatchObject({
      startLine: 7,
      endLine: 8,
      change: 'changed_line',
    });
  });
  it('preserves an unexplained failed empty Vitest file as a file error', () => {
    const report = vitest();
    report.numTotalTests = report.numFailedTests = 0;
    report.testResults[0]!.assertionResults = [];
    expect(normalize(report, vitestOptions).results).toEqual([
      {
        name: 'vitest suite',
        status: 'error',
        severity: 'high',
        path: 'src/a.ts',
        startLine: null,
        endLine: null,
        change: 'changed_file',
        message: null,
      },
    ]);
  });
  it('preserves suite collection errors with no assertions', () => {
    const report = vitest();
    report.numTotalTests = report.numFailedTests = 0;
    report.testResults[0]!.assertionResults = [];
    report.testResults[0]!.message = 'setup failed';
    expect(normalize(report, vitestOptions).results[0]).toMatchObject({
      status: 'error',
      startLine: null,
      change: 'changed_file',
      message: 'setup failed',
    });
  });
  it('retains a suite error alongside failed assertions and rejects contradictory suite totals', () => {
    const report = vitest();
    report.testResults[0]!.message = 'afterAll failed';
    expect(normalize(report, vitestOptions).results.map((result) => result.status)).toEqual([
      'failed',
      'error',
    ]);
    rejects({ ...report, numTotalTestSuites: 2 }, vitestOptions);
    rejects({ ...report, success: true }, vitestOptions);
  });
  it('accepts reports with no findings without inventing an execution success', () => {
    expect(normalize([])).toMatchObject({ reportedSuccess: null, results: [] });
    expect(
      normalize(
        { ...vitest(), numTotalTests: 0, numFailedTests: 0, testResults: [] },
        vitestOptions,
      ),
    ).toMatchObject({ reportedSuccess: false, results: [] });
  });
  it.each([
    '/other/a.ts',
    '/repository/a.ts',
    '../a.ts',
    'a/../b.ts',
    'a//b.ts',
    'C:/a.ts',
    'a\\b.ts',
    'file:///a.ts',
    'a/\ud800.ts',
    'a/\u0000.ts',
  ])('rejects unsafe path %s', (path) => {
    const report = eslint();
    report[0]!.filePath = path;
    rejects(report);
    const tests = vitest();
    tests.testResults[0]!.name = path;
    rejects(tests, vitestOptions);
  });
  it.each([0, -1, 1.5, '8', null, Number.MAX_SAFE_INTEGER + 1])(
    'rejects invalid line %s',
    (line) => {
      const report = eslint();
      Object.assign(report[0]!.messages[0]!, { line });
      rejects(report);
    },
  );
  it.each([
    { endLine: 6 },
    { endColumn: 0 },
    { line: undefined },
    { column: undefined },
    { endLine: 7, endColumn: 0 },
  ])('rejects incomplete/reversed locations %s', (fields) => {
    const report = eslint();
    Object.assign(report[0]!.messages[0]!, fields);
    rejects(report);
  });
  it.each([
    { severity: 0 },
    { severity: '2' },
    { ruleId: '' },
    { message: '' },
    { fatal: 'true' },
    { fatal: true, severity: 1 },
  ])('schema-validates diagnostic fields %s', (fields) => {
    const report = eslint();
    Object.assign(report[0]!.messages[0]!, fields);
    rejects(report);
  });
  it.each([
    { errorCount: 0 },
    { warningCount: 1 },
    { fatalErrorCount: 1 },
    { suppressedMessages: [{}] },
    { messages: null },
  ])('rejects inconsistent/unsupported ESLint semantics %s', (fields) => {
    const report = eslint();
    Object.assign(report[0]!, fields);
    rejects(report);
  });
  it.each([
    'success',
    'numTotalTests',
    'numFailedTests',
    'numPassedTests',
    'numPendingTests',
    'numTodoTests',
    'testResults',
  ])('requires and validates Vitest %s', (field) => {
    const report = vitest();
    Reflect.deleteProperty(report, field);
    rejects(report, vitestOptions);
  });
  it('rejects forged success, counter contradictions and failed assertions in passed files', () => {
    rejects({ ...vitest(), success: true }, vitestOptions);
    rejects({ ...vitest(), numFailedTests: 0 }, vitestOptions);
    const report = vitest();
    report.testResults[0]!.status = 'passed';
    rejects(report, vitestOptions);
  });
  it.each([
    { status: 'unknown' },
    { failureMessages: [1] },
    { location: {} },
    { location: { column: 1 } },
  ])('schema-validates Vitest assertion %s', (fields) => {
    const report = vitest();
    Object.assign(report.testResults[0]!.assertionResults[0]!, fields);
    rejects(report, vitestOptions);
  });
  it('rejects duplicate canonical file paths across report records', () => {
    const report = eslint();
    report.push({ ...report[0]!, filePath: './src/a.ts' });
    rejects(report);
  });
  it.each([
    '{"testResults":[],"testResults":[]}',
    '{"x":1,"\\u0078":2}',
    '[{"x":{"line":1,"line":2}}]',
  ])('rejects duplicate decoded keys everywhere: %s', (source) => {
    expect(() => normalizeToolJson(Buffer.from(source), provenance, changes, options)).toThrow(
      'invalid_json',
    );
  });
  it.each(['', '{', '[null]', '[{}]', 'null', '{"secret":"not-for-errors",}'])(
    'rejects malformed/unsupported documents with fixed diagnostics: %s',
    (source) => {
      try {
        normalizeToolJson(Buffer.from(source), provenance, changes, options);
        expect.fail();
      } catch (error) {
        expect(error).toBeInstanceOf(NormalizationError);
        expect((error as Error).message).not.toContain('not-for-errors');
        expect((error as Error).cause).toBeUndefined();
      }
    },
  );
  it('rejects invalid UTF-8, oversized bytes, depth and total item counts', () => {
    for (const [input, reason] of [
      [new Uint8Array([0xc3, 0x28]), 'invalid_input'],
      [new Uint8Array(TOOL_JSON_MAX_BYTES + 1), 'size_limit'],
      [
        Buffer.from(
          '['.repeat(TOOL_JSON_MAX_DEPTH + 1) + '0' + ']'.repeat(TOOL_JSON_MAX_DEPTH + 1),
        ),
        'depth_limit',
      ],
      [Buffer.from('[' + '0,'.repeat(TOOL_JSON_MAX_ITEMS) + '0]'), 'size_limit'],
    ] as const)
      expect(() => normalizeToolJson(input, provenance, changes, options)).toThrow(reason);
  });
  it('accepts exact byte/depth/result limits and ignores delimiters inside strings', () => {
    const report = eslint();
    Object.assign(report[0]!, {
      metadata: JSON.parse(
        '['.repeat(TOOL_JSON_MAX_DEPTH - 2) + '0' + ']'.repeat(TOOL_JSON_MAX_DEPTH - 2),
      ) as unknown,
    });
    report[0]!.messages[0]!.message = '\\"{[,:'.repeat(20);
    const padded = Buffer.alloc(TOOL_JSON_MAX_BYTES, ' ');
    bytes(report).copy(padded);
    expect(normalizeToolJson(padded, provenance, changes, options).results).toHaveLength(1);
    report[0]!.messages = Array.from({ length: TOOL_JSON_MAX_RESULTS }, diagnostic);
    report[0]!.errorCount = TOOL_JSON_MAX_RESULTS;
    // Remove metadata to keep result bounds independent of depth bounds.
    Reflect.deleteProperty(report[0]!, 'metadata');
    expect(normalize(report).results).toHaveLength(TOOL_JSON_MAX_RESULTS);
    report[0]!.messages.push(diagnostic());
    rejects(report, options, 'size_limit');
  });
  it('validates separate caller format, provenance, origin, root and changed ranges', () => {
    rejects(
      eslint(),
      { ...options, origin: undefined } as unknown as ToolJsonOptions,
      'invalid_provenance',
    );
    rejects(
      eslint(),
      { ...options, format: 'lighthouse' } as unknown as ToolJsonOptions,
      'unsupported_format',
    );
    rejects(eslint(), { ...options, repositoryRoot: '/repo/../other' });
    expect(() =>
      normalizeToolJson(bytes(eslint()), { ...provenance, toolName: 'model' }, changes, options),
    ).toThrow('invalid_provenance');
    expect(() =>
      normalizeToolJson(
        bytes(eslint()),
        provenance,
        [{ path: 'src/a.ts', lines: [{ start: 9, end: 8 }] }],
        options,
      ),
    ).toThrow('invalid_changed_lines');
  });
  it('freezes all output records and snapshots caller provenance', () => {
    const trusted = { ...provenance };
    const output = normalizeToolJson(bytes(eslint()), trusted, changes, options);
    trusted.toolVersion = 'changed';
    expect(output.tool.version).toBe('10.15.0');
    for (const value of [output, output.tool, output.results, output.results[0]])
      expect(Object.isFrozen(value)).toBe(true);
  });
});
