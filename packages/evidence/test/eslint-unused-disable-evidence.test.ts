import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import {
  ESLINT_UNUSED_DISABLE_EVIDENCE_VERSION,
  normalizeEslintUnusedDisableEvidence,
  type EslintUnusedDisableEvidenceInput,
} from '../src/eslint-unused-disable-evidence.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';

const PROVENANCE: TrustedToolProvenance = {
  toolName: 'eslint',
  toolVersion: '9.18.0',
  tier: 0,
};

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

interface RawMessage {
  ruleId: string | null;
  severity: 1 | 2;
  message: string;
  fatal?: boolean;
  line?: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
}

interface RawFile {
  filePath: string;
  messages: RawMessage[];
  suppressedMessages?: Array<
    RawMessage & { suppressions: Array<{ kind: string; justification: string }> }
  >;
  errorCount?: number;
  warningCount?: number;
  fatalErrorCount?: number;
}

function eslintReport(files: RawFile[]): Uint8Array {
  return encode(
    files.map((file) => {
      const errorCount = file.errorCount ?? file.messages.filter((m) => m.severity === 2).length;
      const warningCount =
        file.warningCount ?? file.messages.filter((m) => m.severity === 1).length;
      const fatalErrorCount =
        file.fatalErrorCount ?? file.messages.filter((m) => m.fatal === true).length;
      return {
        ...file,
        errorCount,
        warningCount,
        fatalErrorCount,
      };
    }),
  );
}

function run(
  files: RawFile[],
  changedFiles: readonly ChangedFile[],
  overrides: Partial<EslintUnusedDisableEvidenceInput> = {},
) {
  return normalizeEslintUnusedDisableEvidence({
    report: eslintReport(files),
    provenance: PROVENANCE,
    changedFiles,
    ...overrides,
  });
}

describe('normalizeEslintUnusedDisableEvidence', () => {
  it('classifies unused disable directives separately from rule violations and preserves static_tool provenance', () => {
    const result = run(
      [
        {
          filePath: 'src/app.ts',
          messages: [
            {
              ruleId: null,
              severity: 1,
              line: 2,
              column: 1,
              endLine: 2,
              endColumn: 34,
              message:
                "Unused eslint-disable-next-line directive (no problems were reported from 'no-console').",
            },
            {
              ruleId: 'no-console',
              severity: 2,
              line: 5,
              column: 1,
              message: 'Unexpected console statement.',
            },
          ],
        },
      ],
      [{ path: 'src/app.ts', lines: [{ start: 2, end: 5 }] }],
    );

    expect(result.validatorVersion).toBe(ESLINT_UNUSED_DISABLE_EVIDENCE_VERSION);
    expect(result.format).toBe('eslint-json');
    expect(result.source).toBe('static_tool');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.tier).toBe(0);
    expect(result.tool).toEqual({ name: 'eslint', version: '9.18.0' });

    expect(result.unusedDisableDirectives).toEqual([
      {
        kind: 'unused_disable_directive',
        directive: 'eslint-disable-next-line',
        ruleIds: ['no-console'],
        message:
          "Unused eslint-disable-next-line directive (no problems were reported from 'no-console').",
        severity: 'medium',
        path: 'src/app.ts',
        startLine: 2,
        endLine: 2,
        change: 'changed_line',
        evidenceLevel: 'static_tool',
        source: 'static_tool',
        tier: 0,
        tool: { name: 'eslint', version: '9.18.0' },
      },
    ]);
    expect(result.outsidePatch).toEqual([]);
    expect(result.ruleViolations).toHaveLength(1);
    expect(result.ruleViolations[0]?.ruleId).toBe('no-console');
    expect(result.parseErrors).toEqual([]);
    expect(result.unclassified).toEqual([]);
    expect(result.summary).toEqual({
      unusedDisableDirectives: 1,
      outsidePatch: 0,
      ruleViolations: 1,
      parseErrors: 0,
      unclassified: 0,
      duplicatesRemoved: 0,
    });
  });

  it('handles multiple rule names on a directive, including Oxford comma and deduplicated sorting', () => {
    const result = run(
      [
        {
          filePath: 'src/multi.ts',
          messages: [
            {
              ruleId: null,
              severity: 2,
              line: 4,
              column: 1,
              message:
                "Unused eslint-disable-line directive (no problems were reported from 'no-console' or 'no-alert').",
            },
            {
              ruleId: null,
              severity: 1,
              line: 6,
              column: 1,
              message:
                "Unused eslint-disable directive (no problems were reported from 'no-debugger', 'no-alert' or '@typescript-eslint/no-unused-vars').",
            },
            {
              ruleId: null,
              severity: 1,
              line: 8,
              column: 1,
              message:
                "Unused eslint-disable directive (no problems were reported from 'b', 'a', or 'c').",
            },
          ],
        },
      ],
      [{ path: 'src/multi.ts', lines: [{ start: 4, end: 8 }] }],
    );

    expect(result.unusedDisableDirectives).toHaveLength(3);
    expect(result.unusedDisableDirectives[0]).toMatchObject({
      directive: 'eslint-disable-line',
      ruleIds: ['no-alert', 'no-console'],
      severity: 'high',
      startLine: 4,
      endLine: 4,
    });
    expect(result.unusedDisableDirectives[1]).toMatchObject({
      directive: 'eslint-disable',
      ruleIds: ['@typescript-eslint/no-unused-vars', 'no-alert', 'no-debugger'],
      severity: 'medium',
      startLine: 6,
      endLine: 6,
    });
    expect(result.unusedDisableDirectives[2]).toMatchObject({
      directive: 'eslint-disable',
      ruleIds: ['a', 'b', 'c'],
      severity: 'medium',
      startLine: 8,
      endLine: 8,
    });
  });

  it('supports whole-file blanket disable directives without rule names', () => {
    const result = run(
      [
        {
          filePath: 'src/whole-file.ts',
          messages: [
            {
              ruleId: null,
              severity: 1,
              line: 1,
              column: 1,
              endLine: 1,
              endColumn: 21,
              message: 'Unused eslint-disable directive (no problems were reported).',
            },
          ],
        },
      ],
      [{ path: 'src/whole-file.ts', lines: [{ start: 1, end: 1 }] }],
    );

    expect(result.unusedDisableDirectives).toHaveLength(1);
    expect(result.unusedDisableDirectives[0]).toMatchObject({
      directive: 'eslint-disable',
      ruleIds: [],
      path: 'src/whole-file.ts',
      startLine: 1,
      endLine: 1,
      change: 'changed_line',
    });
  });

  it('keeps parser errors, arbitrary null-rule messages, and rule-bearing messages out of unused disable classification', () => {
    const result = run(
      [
        {
          filePath: 'src/mixed.ts',
          messages: [
            {
              ruleId: null,
              fatal: true,
              severity: 2,
              line: 1,
              column: 1,
              message: 'Parsing error: Unexpected token',
            },
            {
              ruleId: null,
              fatal: true,
              severity: 2,
              line: 2,
              column: 1,
              message: 'Unused eslint-disable directive (no problems were reported).',
            },
            {
              ruleId: null,
              severity: 1,
              line: 3,
              column: 1,
              message: 'File ignored because of a matching ignore pattern.',
            },
            {
              ruleId: null,
              severity: 1,
              line: 4,
              column: 1,
              message: 'Unused eslint-disable directive.',
            },
            {
              ruleId: null,
              severity: 1,
              line: 5,
              column: 1,
              message: "Unused eslint-disable directive (no problems were reported from '').",
            },
            {
              ruleId: null,
              severity: 1,
              line: 6,
              column: 1,
              message:
                "Unused eslint-disable directive (no problems were reported from 'no-console') extra",
            },
            {
              ruleId: 'custom/rule',
              severity: 1,
              line: 7,
              column: 1,
              message:
                "Unused eslint-disable directive (no problems were reported from 'custom/rule').",
            },
          ],
        },
      ],
      [{ path: 'src/mixed.ts', lines: [{ start: 1, end: 10 }] }],
    );

    expect(result.unusedDisableDirectives).toEqual([]);
    expect(result.outsidePatch).toEqual([]);
    expect(result.parseErrors).toHaveLength(2);
    expect(result.unclassified).toHaveLength(4);
    expect(result.ruleViolations).toHaveLength(1);
    expect(result.ruleViolations[0]?.ruleId).toBe('custom/rule');
    expect(result.summary).toEqual({
      unusedDisableDirectives: 0,
      outsidePatch: 0,
      ruleViolations: 1,
      parseErrors: 2,
      unclassified: 4,
      duplicatesRemoved: 0,
    });
  });

  it('keeps stale base diagnostics and warnings outside the patch out of changed-line results', () => {
    const result = run(
      [
        {
          filePath: 'src/changed.ts',
          messages: [
            {
              ruleId: null,
              severity: 1,
              line: 3,
              column: 1,
              message:
                "Unused eslint-disable-next-line directive (no problems were reported from 'no-console').",
            },
            {
              ruleId: null,
              severity: 1,
              line: 12,
              column: 1,
              message:
                "Unused eslint-disable-next-line directive (no problems were reported from 'no-debugger').",
            },
          ],
        },
        {
          filePath: 'src/unchanged.ts',
          messages: [
            {
              ruleId: null,
              severity: 1,
              line: 1,
              column: 1,
              message: 'Unused eslint-disable directive (no problems were reported).',
            },
          ],
        },
        {
          filePath: 'src/no-line.ts',
          messages: [
            {
              ruleId: null,
              severity: 1,
              message: 'Unused eslint-disable directive (no problems were reported).',
            },
          ],
        },
      ],
      [
        { path: 'src/changed.ts', lines: [{ start: 10, end: 15 }] },
        { path: 'src/no-line.ts', lines: [{ start: 1, end: 2 }] },
      ],
    );

    expect(result.unusedDisableDirectives).toHaveLength(1);
    expect(result.unusedDisableDirectives[0]).toMatchObject({
      path: 'src/changed.ts',
      startLine: 12,
      ruleIds: ['no-debugger'],
      change: 'changed_line',
    });

    expect(result.outsidePatch).toEqual([
      expect.objectContaining({
        path: 'src/changed.ts',
        startLine: 3,
        change: 'changed_file',
        reason: 'unchanged_line',
        evidenceLevel: 'static_tool',
      }),
      expect.objectContaining({
        path: 'src/no-line.ts',
        startLine: null,
        endLine: null,
        change: 'changed_file',
        reason: 'unmapped_location',
        evidenceLevel: 'static_tool',
      }),
      expect.objectContaining({
        path: 'src/unchanged.ts',
        startLine: 1,
        change: 'unchanged_file',
        reason: 'unchanged_file',
        evidenceLevel: 'static_tool',
      }),
    ]);
  });

  it('deduplicates identical unused disable directive reports and sorts deterministically', () => {
    const duplicateMsg: RawMessage = {
      ruleId: null,
      severity: 1,
      line: 5,
      column: 1,
      message:
        "Unused eslint-disable-next-line directive (no problems were reported from 'no-console').",
    };
    const result = run(
      [
        {
          filePath: 'src/b.ts',
          messages: [
            duplicateMsg,
            {
              ...duplicateMsg,
              message:
                "Unused eslint-disable-next-line directive (no problems were reported from 'no-console').",
            },
          ],
        },
        {
          filePath: 'src/a.ts',
          messages: [
            {
              ruleId: null,
              severity: 1,
              line: 2,
              column: 1,
              message: 'Unused eslint-disable directive (no problems were reported).',
            },
            {
              ruleId: null,
              severity: 1,
              line: 2,
              column: 1,
              message: 'Unused eslint-disable directive (no problems were reported).',
            },
          ],
        },
      ],
      [
        { path: 'src/a.ts', lines: [{ start: 1, end: 5 }] },
        { path: 'src/b.ts', lines: [{ start: 1, end: 5 }] },
      ],
    );

    expect(result.unusedDisableDirectives).toHaveLength(2);
    expect(result.unusedDisableDirectives.map((d) => d.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(result.summary.duplicatesRemoved).toBe(2);
  });

  it('strips a trusted repositoryRoot and keeps results frozen', () => {
    const result = run(
      [
        {
          filePath: '/checkout/repo/src/rooted.ts',
          messages: [
            {
              ruleId: null,
              severity: 1,
              line: 2,
              column: 1,
              message:
                "Unused eslint-disable-next-line directive (no problems were reported from 'no-var').",
            },
          ],
        },
      ],
      [{ path: 'src/rooted.ts', lines: [{ start: 2, end: 2 }] }],
      { repositoryRoot: '/checkout/repo' },
    );

    expect(result.unusedDisableDirectives[0]?.path).toBe('src/rooted.ts');
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.unusedDisableDirectives)).toBe(true);
    expect(Object.isFrozen(result.unusedDisableDirectives[0])).toBe(true);
  });

  it('keeps suppressedMessages inert and does not report them as active unused directives', () => {
    const result = run(
      [
        {
          filePath: 'src/suppressed.ts',
          messages: [],
          suppressedMessages: [
            {
              ruleId: null,
              severity: 1,
              line: 1,
              column: 1,
              message: 'Unused eslint-disable directive (no problems were reported).',
              suppressions: [{ kind: 'directive', justification: 'reviewed' }],
            },
          ],
        },
      ],
      [{ path: 'src/suppressed.ts', lines: [{ start: 1, end: 5 }] }],
    );

    expect(result.unusedDisableDirectives).toEqual([]);
    expect(result.outsidePatch).toEqual([]);
    expect(result.summary.unusedDisableDirectives).toBe(0);
  });

  it('rejects malformed locations', () => {
    expect(() =>
      run(
        [
          {
            filePath: 'src/bad-loc.ts',
            messages: [
              {
                ruleId: null,
                severity: 1,
                line: 0,
                column: 1,
                message: 'Unused eslint-disable directive (no problems were reported).',
              },
            ],
          },
        ],
        [{ path: 'src/bad-loc.ts', lines: [{ start: 1, end: 2 }] }],
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      run(
        [
          {
            filePath: 'src/bad-span.ts',
            messages: [
              {
                ruleId: null,
                severity: 1,
                line: 5,
                endLine: 3,
                column: 1,
                message: 'Unused eslint-disable directive (no problems were reported).',
              },
            ],
          },
        ],
        [{ path: 'src/bad-span.ts', lines: [{ start: 1, end: 10 }] }],
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      run(
        [
          {
            filePath: 'src/col-without-line.ts',
            messages: [
              {
                ruleId: null,
                severity: 1,
                column: 4,
                message: 'Unused eslint-disable directive (no problems were reported).',
              },
            ],
          },
        ],
        [{ path: 'src/col-without-line.ts', lines: [{ start: 1, end: 10 }] }],
      ),
    ).toThrow(NormalizationError);
  });

  it('rejects paths outside the checkout and non-eslint provenance', () => {
    expect(() =>
      run(
        [
          {
            filePath: '/other/root/src/escape.ts',
            messages: [
              {
                ruleId: null,
                severity: 1,
                line: 1,
                column: 1,
                message: 'Unused eslint-disable directive (no problems were reported).',
              },
            ],
          },
        ],
        [{ path: 'src/escape.ts', lines: [{ start: 1, end: 2 }] }],
        { repositoryRoot: '/checkout/repo' },
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      run(
        [
          {
            filePath: '../outside.ts',
            messages: [
              {
                ruleId: null,
                severity: 1,
                line: 1,
                column: 1,
                message: 'Unused eslint-disable directive (no problems were reported).',
              },
            ],
          },
        ],
        [{ path: 'src/a.ts', lines: [{ start: 1, end: 2 }] }],
      ),
    ).toThrow(NormalizationError);

    expect(() =>
      run(
        [
          {
            filePath: 'src/a.ts',
            messages: [],
          },
        ],
        [{ path: 'src/a.ts', lines: [{ start: 1, end: 2 }] }],
        { provenance: { toolName: 'ruff', toolVersion: '0.9.0', tier: 0 } },
      ),
    ).toThrow(NormalizationError);
  });

  it('handles exclusive endColumn 1 on the next line by anchoring to the directive line', () => {
    const result = run(
      [
        {
          filePath: 'src/exclusive.ts',
          messages: [
            {
              ruleId: null,
              severity: 1,
              line: 3,
              column: 1,
              endLine: 4,
              endColumn: 1,
              message:
                "Unused eslint-disable-next-line directive (no problems were reported from 'no-console').",
            },
          ],
        },
      ],
      [{ path: 'src/exclusive.ts', lines: [{ start: 3, end: 3 }] }],
    );

    expect(result.unusedDisableDirectives).toHaveLength(1);
    expect(result.unusedDisableDirectives[0]).toMatchObject({
      startLine: 3,
      endLine: 3,
      change: 'changed_line',
    });
  });

  it('rejects null or malformed input', () => {
    expect(() =>
      normalizeEslintUnusedDisableEvidence(null as unknown as EslintUnusedDisableEvidenceInput),
    ).toThrow(NormalizationError);
  });
});
