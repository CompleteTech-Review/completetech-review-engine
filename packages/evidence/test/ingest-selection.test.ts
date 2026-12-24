import { describe, expect, it } from 'vitest';
import { selectIngest, selectedReport } from '../src/ingest-selection.js';
import { normalizeJunit } from '../src/junit.js';
import { normalizeCoverage } from '../src/coverage.js';
import { normalizeToolJson } from '../src/json-normalizer.js';

const changes = [{ path: 'src/example.ts', lines: [{ start: 7, end: 7 }] }];
const tool = { toolName: 'example', toolVersion: '1', tier: 0 as const };

describe('operator report selection', () => {
  it('keeps the existing SARIF invocation', () => {
    expect(selectIngest([]).kind).toBe('sarif');
  });
  it('selects JUnit and LCOV with explicit changed lines', () => {
    const junit = selectIngest(['junit', 'changes.json']);
    if (junit.kind !== 'junit') throw new Error('wrong selection');
    const j = selectedReport(
      junit,
      Buffer.from(
        '<testsuite><testcase name="addition" file="src/example.ts" line="7"><failure message="mismatch"/></testcase></testsuite>',
      ),
      changes,
    );
    if (j.kind !== 'junit') throw new Error('wrong report');
    expect(normalizeJunit(j.bytes, tool, j.changedFiles).summary.failingOnChangedLines).toBe(1);
    const coverage = selectIngest(['lcov', 'changes.json']);
    if (coverage.kind !== 'coverage') throw new Error('wrong selection');
    const c = selectedReport(
      coverage,
      Buffer.from('SF:src/example.ts\nDA:7,1\nend_of_record\n'),
      changes,
    );
    if (c.kind !== 'coverage') throw new Error('wrong report');
    expect(
      normalizeCoverage(c.bytes, tool, c.changedFiles, c.options).summary.changedLinesCovered,
    ).toBe(1);
  });
  it('preserves explicit JSON origin and format', () => {
    const selection = selectIngest(['eslint-json', 'changes.json', 'caller_claimed']);
    if (selection.kind !== 'tool-json') throw new Error('wrong selection');
    const report = selectedReport(
      selection,
      Buffer.from(
        JSON.stringify([
          {
            filePath: 'src/example.ts',
            messages: [{ ruleId: 'example', severity: 1, message: 'notice', line: 7, column: 1 }],
            errorCount: 0,
            warningCount: 1,
            suppressedMessages: [],
          },
        ]),
      ),
      changes,
    );
    if (report.kind !== 'tool-json') throw new Error('wrong report');
    const normalized = normalizeToolJson(
      report.bytes,
      { ...tool, toolName: 'eslint' },
      report.changedFiles,
      report.options,
    );
    expect(normalized).toMatchObject({
      origin: 'caller_claimed',
      results: [{ change: 'changed_line' }],
    });
  });
  it('selects Cobertura and maps covered changed lines', () => {
    const selection = selectIngest(['cobertura-xml', 'changes.json']);
    if (selection.kind !== 'coverage') throw new Error('wrong selection');
    const report = selectedReport(
      selection,
      Buffer.from(
        '<coverage><packages><package name="example"><classes><class name="example" filename="src/example.ts"><lines><line number="7" hits="1"/></lines></class></classes></package></packages></coverage>',
      ),
      changes,
    );
    if (report.kind !== 'coverage') throw new Error('wrong report');
    expect(
      normalizeCoverage(report.bytes, tool, report.changedFiles, report.options),
    ).toMatchObject({
      format: 'cobertura-xml',
      summary: { changedLines: 1, changedLinesCovered: 1 },
    });
  });
  it('selects Vitest JSON with the declared origin and changed line', () => {
    const selection = selectIngest(['vitest-json', 'changes.json', 'caller_claimed']);
    if (selection.kind !== 'tool-json') throw new Error('wrong selection');
    const report = selectedReport(
      selection,
      Buffer.from(
        JSON.stringify({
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
            {
              name: 'src/example.ts',
              status: 'failed',
              message: '',
              assertionResults: [
                {
                  fullName: 'addition',
                  status: 'failed',
                  failureMessages: ['mismatch'],
                  location: { line: 7, column: 1 },
                },
              ],
            },
          ],
        }),
      ),
      changes,
    );
    if (report.kind !== 'tool-json') throw new Error('wrong report');
    expect(
      normalizeToolJson(
        report.bytes,
        { ...tool, toolName: 'vitest' },
        report.changedFiles,
        report.options,
      ),
    ).toMatchObject({
      format: 'vitest-json',
      origin: 'caller_claimed',
      results: [{ change: 'changed_line', status: 'failed' }],
    });
  });
  it('requires an explicit origin for JSON and rejects extra arguments', () => {
    expect(() => selectIngest(['eslint-json', 'changes.json'])).toThrow();
    expect(() => selectIngest(['junit', 'changes.json', 'executed'])).toThrow();
  });
});
