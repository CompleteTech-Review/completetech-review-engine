import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareEslintCleanCodeDelta } from '../src/eslint-clean-code-delta.js';

const same = { baseRepositoryId: '42', headRepositoryId: '42' };
const fork = { baseRepositoryId: '42', headRepositoryId: '43' };
const provenance = { toolName: 'eslint', toolVersion: '10.0.0', tier: 0 as const };
const file = (messages: readonly { ruleId: string | null; line: number; message?: string }[]) => ({
  filePath: 'src/a.ts',
  messages: messages.map((message) => ({
    severity: 2,
    message: message.message ?? 'lint',
    ...message,
  })),
  errorCount: messages.length,
  warningCount: 0,
});
const report = (messages: Parameters<typeof file>[0]) =>
  Buffer.from(JSON.stringify([file(messages)]));
const config = (ref = 'rules-v1') => ({
  snapshot: same,
  repositoryConfigRef: ref,
  platformConfigRef: 'platform-v1',
});
const input = (
  before: Parameters<typeof file>[0],
  after: Parameters<typeof file>[0],
  extra = {},
) => ({
  beforeConfiguration: config(),
  afterConfiguration: config(),
  before: { report: report(before), provenance },
  after: { report: report(after), provenance },
  changedFiles: [{ path: 'src/a.ts', lines: [{ start: 11, end: 11 }] }],
  lineCorrespondence: [{ path: 'src/a.ts', beforeLine: 10, afterLine: 11 }],
  ...extra,
});

describe('offline CleanCode ESLint delta', () => {
  it('normalizes absolute fixture paths when a repository root is supplied', () => {
    const absoluteReport = readFileSync(
      new URL('./fixtures/eslint-10.15.0-suppressed.json', import.meta.url),
    );
    const reportValue = JSON.parse(absoluteReport.toString('utf8')) as Array<{
      filePath: string;
    }>;
    const repositoryRoot = reportValue[0]!.filePath.slice(0, -'/lint/b.js'.length);
    const result = compareEslintCleanCodeDelta(
      input([], [], {
        before: { report: absoluteReport, provenance },
        after: { report: absoluteReport, provenance },
        changedFiles: [{ path: 'lint/b.js', lines: [{ start: 7, end: 7 }] }],
        lineCorrespondence: [{ path: 'lint/b.js', beforeLine: 7, afterLine: 7 }],
        repositoryRoot,
      }),
    );
    expect(result).toMatchObject({
      status: 'compared',
      existing: [{ path: 'lint/b.js', ruleId: 'no-unused-vars', startLine: 7 }],
      newlyObserved: [],
    });
  });

  it('normalizes each report against its own trusted checkout root', () => {
    const beforeRoot = '/work/base';
    const afterRoot = '/work/head';
    const absolute = (root: string, line: number) =>
      Buffer.from(
        JSON.stringify([
          { ...file([{ ruleId: 'no-debugger', line }]), filePath: `${root}/src/a.ts` },
        ]),
      );
    const result = compareEslintCleanCodeDelta(
      input([{ ruleId: 'no-debugger', line: 10 }], [{ ruleId: 'no-debugger', line: 11 }], {
        before: { report: absolute(beforeRoot, 10), provenance, repositoryRoot: beforeRoot },
        after: { report: absolute(afterRoot, 11), provenance, repositoryRoot: afterRoot },
      }),
    );
    expect(result).toMatchObject({ status: 'compared', existing: [{ path: 'src/a.ts' }] });
  });

  it('makes reports with absolute paths unavailable when no repository root is supplied', () => {
    const absoluteReport = readFileSync(
      new URL('./fixtures/eslint-10.15.0-suppressed.json', import.meta.url),
    );
    expect(
      compareEslintCleanCodeDelta(
        input([], [], {
          before: { report: absoluteReport, provenance },
          after: { report: absoluteReport, provenance },
        }),
      ),
    ).toEqual({ status: 'unavailable', reason: 'report_invalid_json' });
  });

  it('uses explicit shifted line correspondence to separate existing and new diagnostics', () => {
    const result = compareEslintCleanCodeDelta(
      input([{ ruleId: 'no-debugger', line: 10 }], [{ ruleId: 'no-debugger', line: 11 }]),
    );
    expect(result).toMatchObject({
      status: 'compared',
      existing: [{ ruleId: 'no-debugger', startLine: 11, change: 'changed_line' }],
      newlyObserved: [],
      uncertain: [],
    });
  });

  it('keeps after diagnostics uncertain when the before file has a fatal parse error', () => {
    const beforeParseError = Buffer.from(
      JSON.stringify([
        {
          filePath: 'src/a.ts',
          messages: [
            { ruleId: null, severity: 2, message: 'Parsing error', line: 10, fatal: true },
          ],
          errorCount: 1,
          warningCount: 0,
          fatalErrorCount: 1,
        },
      ]),
    );
    const result = compareEslintCleanCodeDelta(
      input([], [{ ruleId: 'no-debugger', line: 11 }], {
        before: { report: beforeParseError, provenance },
      }),
    );
    expect(result).toMatchObject({
      status: 'compared',
      newlyObserved: [],
      uncertain: [
        { side: 'after', reason: 'before_parse_error', result: { ruleId: 'no-debugger' } },
        { side: 'before', reason: 'parse_error' },
      ],
    });
  });

  it('keeps two rules at one mapped location distinct', () => {
    const result = compareEslintCleanCodeDelta(
      input(
        [{ ruleId: 'no-debugger', line: 10 }],
        [
          { ruleId: 'no-debugger', line: 11 },
          { ruleId: 'no-alert', line: 11 },
        ],
      ),
    );
    expect(result).toMatchObject({
      existing: [{ ruleId: 'no-debugger' }],
      newlyObserved: [{ ruleId: 'no-alert' }],
    });
  });

  it('makes the comparison unavailable when either report fails normalization', () => {
    const valid = report([{ ruleId: 'no-debugger', line: 11 }]);
    const invalid = Buffer.from('not json');
    expect(
      compareEslintCleanCodeDelta(
        input([], [{ ruleId: 'no-debugger', line: 11 }], {
          before: { report: invalid, provenance },
          after: { report: valid, provenance },
        }),
      ),
    ).toEqual({ status: 'unavailable', reason: 'report_invalid_input' });
    expect(
      compareEslintCleanCodeDelta(
        input([], [{ ruleId: 'no-debugger', line: 11 }], {
          before: { report: report([]), provenance },
          after: { report: invalid, provenance },
        }),
      ),
    ).toEqual({ status: 'unavailable', reason: 'report_invalid_input' });
  });

  it('does not compare reports with different selected configurations or versions', () => {
    const configurationMismatch = input([], [], { afterConfiguration: config('rules-v2') });
    expect(compareEslintCleanCodeDelta(configurationMismatch)).toEqual({
      status: 'unavailable',
      reason: 'configuration_mismatch',
    });
    const versionMismatch = input([], [], {
      after: { report: report([]), provenance: { ...provenance, toolVersion: '10.1.0' } },
    });
    expect(compareEslintCleanCodeDelta(versionMismatch)).toEqual({
      status: 'unavailable',
      reason: 'tool_version_mismatch',
    });
  });

  it('keeps fatal parse diagnostics and absent line mappings visible as uncertain', () => {
    const fatal = [{ ruleId: null, line: 11, message: 'Parsing error' }];
    const parseError = Buffer.from(
      JSON.stringify([
        {
          filePath: 'src/a.ts',
          messages: [
            { ...file(fatal).messages[0], fatal: true },
            ...file([{ ruleId: 'no-debugger', line: 11 }]).messages,
          ],
          errorCount: 2,
          warningCount: 0,
          fatalErrorCount: 1,
        },
      ]),
    );
    const result = compareEslintCleanCodeDelta(
      input([], [{ ruleId: 'no-debugger', line: 11 }], {
        after: { report: parseError, provenance },
        lineCorrespondence: [],
      }),
    );
    expect(result).toMatchObject({
      status: 'compared',
      newlyObserved: [],
      uncertain: [
        { side: 'after', reason: 'parse_error', result: { status: 'error' } },
        { side: 'after', reason: 'unmapped_line', result: { ruleId: 'no-debugger' } },
      ],
    });
  });

  it('requires trusted platform configuration on forks and reports unavailable platform config', () => {
    const forkConfig = {
      snapshot: fork,
      repositoryConfigRef: 'attacker-rules',
      platformConfigRef: 'platform-v1',
    };
    expect(
      compareEslintCleanCodeDelta(
        input([], [], { beforeConfiguration: forkConfig, afterConfiguration: forkConfig }),
      ),
    ).toMatchObject({
      status: 'compared',
      configuration: { source: 'platform', configurationRef: 'platform-v1' },
    });
    const unavailable = { snapshot: fork, repositoryConfigRef: 'attacker-rules' };
    expect(
      compareEslintCleanCodeDelta(
        input([], [], { beforeConfiguration: unavailable, afterConfiguration: unavailable }),
      ),
    ).toEqual({ status: 'unavailable', reason: 'platform_config_unavailable' });
  });
});
