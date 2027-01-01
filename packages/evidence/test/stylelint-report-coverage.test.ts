import { describe, expect, it } from 'vitest';
import {
  STYLELINT_REPORT_COVERAGE_VERSION,
  mapStylelintReportCoverage,
  type StylelintFileResult,
} from '../src/stylelint-report-coverage.js';

const execution = {
  status: 'executed' as const,
  tier: 0 as const,
  tool: 'stylelint' as const,
  toolVersion: '16.14.1',
};

const inventory = {
  complete: true,
  files: ['src/a.css', 'src/nested/b.css'],
};

const changed = [
  { path: 'src/a.css', lines: [{ start: 8, end: 10 }] },
  { path: 'src/nested/b.css', lines: [{ start: 20, end: 20 }] },
];

const warning = (
  rule: string,
  path: string,
  line: number,
  options?: { column?: number; endLine?: number; endColumn?: number },
) => ({
  rule,
  location: {
    path,
    line,
    ...(options?.column === undefined ? {} : { column: options.column }),
    ...(options?.endLine === undefined ? {} : { endLine: options.endLine }),
    ...(options?.endColumn === undefined ? {} : { endColumn: options.endColumn }),
  },
  message: 'raw CSS diagnostic prose must not leak',
  text: 'another prose field must not leak',
});

const fileResult = (
  path: string,
  outcome: StylelintFileResult['outcome'],
  warnings: StylelintFileResult['warnings'] = [],
) => ({
  path,
  outcome,
  warnings,
  config: { extends: ['stylelint-config-standard'], rules: { 'color-no-hex': true } },
  deprecations: [{ text: 'deprecated rule prose' }],
  parseErrors: [{ text: 'raw parse error prose' }],
});

describe('Stylelint per-file report coverage', () => {
  it('treats explicit empty linted results on every inventoried file as complete clean coverage', () => {
    const result = mapStylelintReportCoverage(execution, inventory, changed, {
      files: [fileResult('src/a.css', 'linted'), fileResult('src/nested/b.css', 'linted')],
    });
    expect(result).toEqual({
      validatorVersion: STYLELINT_REPORT_COVERAGE_VERSION,
      status: 'complete',
      coverageStatus: 'complete',
      projectedStatus: 'complete',
      tool: { name: 'stylelint', version: '16.14.1', tier: 0 },
      coverage: {
        status: 'complete',
        complete: true,
        expectedFiles: 2,
        lintedFiles: 2,
        cleanFiles: 2,
        warningFiles: 0,
        parseFailureFiles: 0,
        skippedFiles: 0,
        missingFiles: 0,
      },
      files: [
        { path: 'src/a.css', outcome: 'linted', warningCount: 0 },
        { path: 'src/nested/b.css', outcome: 'linted', warningCount: 0 },
      ],
      diagnostics: [],
    });
  });

  it('distinguishes skipped files from explicit clean results and preserves partial coverage as unknown', () => {
    const result = mapStylelintReportCoverage(execution, inventory, changed, {
      files: [fileResult('src/a.css', 'linted'), fileResult('src/nested/b.css', 'skipped')],
    });
    expect(result.status).toBe('unknown');
    expect(result.coverageStatus).toBe('unknown');
    expect(result.projectedStatus).toBe('incomplete');
    expect(result.coverage).toEqual({
      status: 'unknown',
      complete: false,
      expectedFiles: 2,
      lintedFiles: 1,
      cleanFiles: 1,
      warningFiles: 0,
      parseFailureFiles: 0,
      skippedFiles: 1,
      missingFiles: 0,
    });
    expect(result.files).toEqual([
      { path: 'src/a.css', outcome: 'linted', warningCount: 0 },
      { path: 'src/nested/b.css', outcome: 'skipped', warningCount: 0 },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('records missing inventoried files and preserves partial coverage as unknown', () => {
    const result = mapStylelintReportCoverage(execution, inventory, changed, {
      files: [fileResult('src/a.css', 'linted', [warning('color-no-hex', 'src/a.css', 9)])],
    });
    expect(result.status).toBe('unknown');
    expect(result.coverageStatus).toBe('unknown');
    expect(result.projectedStatus).toBe('incomplete');
    expect(result.coverage).toMatchObject({
      status: 'unknown',
      complete: false,
      expectedFiles: 2,
      lintedFiles: 1,
      cleanFiles: 0,
      warningFiles: 1,
      missingFiles: 1,
    });
    expect(result.files).toEqual([
      { path: 'src/a.css', outcome: 'linted', warningCount: 1 },
      { path: 'src/nested/b.css', outcome: 'missing', warningCount: 0 },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('handles all parse failures separately from mixed partial coverage', () => {
    const allFailed = mapStylelintReportCoverage(execution, inventory, changed, {
      files: [
        fileResult('src/a.css', 'parse_failure'),
        fileResult('src/nested/b.css', 'parse_failure'),
      ],
    });
    expect(allFailed.status).toBe('parse_failure');
    expect(allFailed.coverageStatus).toBe('unknown');
    expect(allFailed.projectedStatus).toBe('parse_failure');
    expect(allFailed.coverage).toMatchObject({
      status: 'unknown',
      complete: false,
      expectedFiles: 2,
      parseFailureFiles: 2,
    });
    expect(allFailed.diagnostics).toEqual([]);

    const mixed = mapStylelintReportCoverage(
      execution,
      { complete: true, files: ['src/a.css', 'src/nested/b.css', 'src/c.css', 'src/d.css'] },
      changed,
      {
        files: [
          fileResult('src/a.css', 'linted', [warning('color-no-hex', 'src/a.css', 9)]),
          fileResult('src/nested/b.css', 'parse_failure'),
          fileResult('src/c.css', 'skipped'),
        ],
      },
    );
    expect(mixed.status).toBe('unknown');
    expect(mixed.coverageStatus).toBe('unknown');
    expect(mixed.projectedStatus).toBe('incomplete');
    expect(mixed.coverage).toEqual({
      status: 'unknown',
      complete: false,
      expectedFiles: 4,
      lintedFiles: 1,
      cleanFiles: 0,
      warningFiles: 1,
      parseFailureFiles: 1,
      skippedFiles: 1,
      missingFiles: 1,
    });
    expect(mixed.files.map((f) => [f.path, f.outcome, f.warningCount])).toEqual([
      ['src/a.css', 'linted', 1],
      ['src/c.css', 'skipped', 0],
      ['src/d.css', 'missing', 0],
      ['src/nested/b.css', 'parse_failure', 0],
    ]);
    expect(mixed.diagnostics).toEqual([]);
  });

  it('preserves incomplete inventory as unknown even when every listed file is linted', () => {
    const result = mapStylelintReportCoverage(
      execution,
      { complete: false, files: inventory.files },
      changed,
      {
        files: [
          fileResult('src/a.css', 'linted', [warning('color-no-hex', 'src/a.css', 9)]),
          fileResult('src/nested/b.css', 'linted'),
        ],
      },
    );
    expect(result.status).toBe('unknown');
    expect(result.coverageStatus).toBe('unknown');
    expect(result.projectedStatus).toBe('incomplete');
    expect(result.coverage.complete).toBe(false);
    expect(result.diagnostics).toEqual([]);
  });

  it('projects overlapping spans and unchanged files through the existing projector', () => {
    const result = mapStylelintReportCoverage(
      execution,
      { complete: true, files: ['src/a.css', 'src/nested/b.css', 'src/unchanged.css'] },
      changed,
      {
        files: [
          fileResult('src/a.css', 'linted', [
            warning('color-no-hex', 'src/a.css', 6, { endLine: 8 }),
            warning('color-no-hex', 'src/a.css', 6, { endLine: 9 }),
            warning('color-no-hex', 'src/a.css', 6, { endLine: 8 }),
          ]),
          fileResult('src/nested/b.css', 'linted', [
            warning('declaration-no-important', 'src/nested/b.css', 20),
            warning('selector-class-pattern', 'src/nested/b.css', 18, { endLine: 19 }),
          ]),
          fileResult('src/unchanged.css', 'linted', [
            warning('color-named', 'src/unchanged.css', 4),
          ]),
        ],
      },
    );
    expect(result.status).toBe('complete');
    expect(result.coverageStatus).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        rule: 'color-no-hex',
        location: { path: 'src/a.css', line: 6, endLine: 8 },
        change: 'changed_line',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        rule: 'color-no-hex',
        location: { path: 'src/a.css', line: 6, endLine: 9 },
        change: 'changed_line',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        rule: 'selector-class-pattern',
        location: { path: 'src/nested/b.css', line: 18, endLine: 19 },
        change: 'changed_file',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        rule: 'declaration-no-important',
        location: { path: 'src/nested/b.css', line: 20 },
        change: 'changed_line',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
      {
        rule: 'color-named',
        location: { path: 'src/unchanged.css', line: 4 },
        change: 'unchanged_file',
        evidenceLevel: 'static_tool',
        evidence: { source: 'static_tool', tier: 0 },
      },
    ]);
  });

  it('produces identical deterministic output for equivalent shuffled inputs', () => {
    const w1 = warning('color-no-hex', 'src/a.css', 6, { endLine: 8 });
    const w2 = warning('color-no-hex', 'src/a.css', 6, { endLine: 9 });
    const w3 = warning('declaration-no-important', 'src/nested/b.css', 20);
    const left = mapStylelintReportCoverage(
      execution,
      { complete: true, files: ['src/nested/b.css', 'src/a.css'] },
      [changed[1]!, changed[0]!],
      {
        files: [
          fileResult('src/nested/b.css', 'linted', [w3]),
          fileResult('src/a.css', 'linted', [w2, w1, w1]),
        ],
      },
    );
    const right = mapStylelintReportCoverage(
      execution,
      { complete: true, files: ['src/a.css', 'src/nested/b.css'] },
      changed,
      {
        files: [
          fileResult('src/a.css', 'linted', [w1, w2]),
          fileResult('src/nested/b.css', 'linted', [w3, w3]),
        ],
      },
    );
    expect(left).toEqual(right);
  });

  it('excludes diagnostic prose and repository configuration from the output', () => {
    const result = mapStylelintReportCoverage(execution, inventory, changed, {
      config: { repositoryConfig: 'secret-rule-config', rules: { 'color-no-hex': true } },
      cwd: '/workspace/repo',
      files: [
        fileResult('src/a.css', 'linted', [warning('color-no-hex', 'src/a.css', 9)]),
        fileResult('src/nested/b.css', 'linted'),
      ],
    } as never);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('raw CSS diagnostic prose');
    expect(serialized).not.toContain('another prose field');
    expect(serialized).not.toContain('stylelint-config-standard');
    expect(serialized).not.toContain('secret-rule-config');
    expect(serialized).not.toContain('deprecated rule prose');
    expect(serialized).not.toContain('raw parse error prose');
    expect(serialized).not.toContain('/workspace/repo');
  });

  it('rejects duplicate file entries, extra uninventoried files, and cross-file warnings', () => {
    expect(() =>
      mapStylelintReportCoverage(execution, inventory, changed, {
        files: [
          fileResult('src/a.css', 'linted'),
          fileResult('src/a.css', 'linted'),
          fileResult('src/nested/b.css', 'linted'),
        ],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      mapStylelintReportCoverage(
        execution,
        { complete: true, files: ['src/a.css', 'src/a.css'] },
        changed,
        { files: [fileResult('src/a.css', 'linted')] },
      ),
    ).toThrow('invalid normalized input');

    expect(() =>
      mapStylelintReportCoverage(execution, inventory, changed, {
        files: [
          fileResult('src/a.css', 'linted'),
          fileResult('src/nested/b.css', 'linted'),
          fileResult('src/extra.css', 'linted'),
        ],
      }),
    ).toThrow('invalid normalized input');

    expect(() =>
      mapStylelintReportCoverage(execution, inventory, changed, {
        files: [
          fileResult('src/a.css', 'linted', [warning('color-no-hex', 'src/nested/b.css', 20)]),
          fileResult('src/nested/b.css', 'linted'),
        ],
      }),
    ).toThrow('invalid normalized input');
  });

  it('requires unambiguous canonical paths everywhere', () => {
    for (const badPath of [
      './src/a.css',
      'src//a.css',
      '../a.css',
      '/tmp/a.css',
      'src\\a.css',
      'C:/a.css',
      'src/a.css/',
      '',
    ]) {
      expect(() =>
        mapStylelintReportCoverage(execution, { complete: true, files: [badPath] }, [], {
          files: [],
        }),
      ).toThrow('invalid normalized input');
      expect(() =>
        mapStylelintReportCoverage(execution, inventory, changed, {
          files: [
            fileResult('src/a.css', 'linted', [warning('color-no-hex', badPath, 9)]),
            fileResult('src/nested/b.css', 'linted'),
          ],
        }),
      ).toThrow('invalid normalized input');
    }
  });

  it('rejects warnings on skipped or parse-failure entries, bad provenance, and oversized inputs', () => {
    expect(() =>
      mapStylelintReportCoverage(execution, inventory, changed, {
        files: [
          fileResult('src/a.css', 'skipped', [warning('color-no-hex', 'src/a.css', 9)]),
          fileResult('src/nested/b.css', 'linted'),
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      mapStylelintReportCoverage(execution, inventory, changed, {
        files: [
          fileResult('src/a.css', 'parse_failure', [warning('color-no-hex', 'src/a.css', 9)]),
          fileResult('src/nested/b.css', 'linted'),
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      mapStylelintReportCoverage({ ...execution, tier: 1 } as never, inventory, changed, {
        files: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      mapStylelintReportCoverage(execution, inventory, changed, {
        files: [
          fileResult(
            'src/a.css',
            'linted',
            Array.from({ length: 1001 }, () => warning('color-no-hex', 'src/a.css', 9)),
          ),
          fileResult('src/nested/b.css', 'linted'),
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      mapStylelintReportCoverage(execution, inventory, changed, {
        files: [
          fileResult(
            'src/a.css',
            'linted',
            Array.from({ length: 600 }, () => warning('color-no-hex', 'src/a.css', 9)),
          ),
          fileResult(
            'src/nested/b.css',
            'linted',
            Array.from({ length: 401 }, () => warning('color-no-hex', 'src/nested/b.css', 20)),
          ),
        ],
      }),
    ).toThrow('invalid normalized input');
    const sparseFiles = new Array(2) as StylelintFileResult[];
    sparseFiles[0] = fileResult('src/a.css', 'linted');
    expect(() =>
      mapStylelintReportCoverage(execution, inventory, changed, { files: sparseFiles }),
    ).toThrow('invalid normalized input');
  });

  it('handles an empty complete inventory as clean empty coverage', () => {
    const result = mapStylelintReportCoverage(execution, { complete: true, files: [] }, [], {
      files: [],
    });
    expect(result.status).toBe('complete');
    expect(result.coverageStatus).toBe('complete');
    expect(result.coverage.expectedFiles).toBe(0);
    expect(result.files).toEqual([]);
    expect(result.diagnostics).toEqual([]);
  });
});
