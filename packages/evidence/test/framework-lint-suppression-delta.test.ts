import { describe, expect, it } from 'vitest';
import {
  compareFrameworkLintSuppressions,
  SUPPRESSION_INVENTORY_MAX_ENTRIES,
  type FrameworkLintSuppressionLocation,
  type FrameworkLintSuppressionSnapshotInput,
} from '../src/framework-lint-suppression-delta.js';

const provenance = { toolName: 'eslint', toolVersion: '10.0.0', tier: 0 as const };
const ruleIds = ['react/hooks', '@scope/plugin/effect'];
const changedFiles = [{ path: 'src/a.tsx', lines: [{ start: 3, end: 10 }] }];

const message = (
  ruleId: string | null,
  line: number,
  options: { severity?: 1 | 2; fatal?: boolean; endLine?: number } = {},
) => ({
  ruleId,
  line,
  ...(options.endLine === undefined ? {} : { endLine: options.endLine }),
  severity: options.severity ?? 2,
  message: 'synthetic diagnostic',
  ...(options.fatal ? { fatal: true } : {}),
});

const file = (filePath: string, messages: ReturnType<typeof message>[]) => ({
  filePath,
  messages,
  errorCount: messages.filter((m) => (m.severity ?? 2) === 2).length,
  warningCount: messages.filter((m) => m.severity === 1).length,
  fatalErrorCount: messages.filter((m) => 'fatal' in m && m.fatal).length,
});

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));

const suppression = (
  ruleId: string,
  startLine: number,
  overrides: Partial<FrameworkLintSuppressionLocation> = {},
): FrameworkLintSuppressionLocation => ({
  path: 'src/a.tsx',
  toolVersion: provenance.toolVersion,
  ruleId,
  startLine,
  endLine: startLine,
  kind: 'directive',
  ...overrides,
});

const snapshot = (
  report: unknown,
  suppressions: readonly FrameworkLintSuppressionLocation[] = [],
  overrides: Partial<FrameworkLintSuppressionSnapshotInput> = {},
): FrameworkLintSuppressionSnapshotInput => ({
  report: bytes(report),
  changedFiles,
  provenance,
  origin: 'executed',
  ruleIds,
  suppressions,
  ...overrides,
});

describe('framework lint suppression delta', () => {
  it('flags a newly suppressed framework diagnostic separately from a resolved warning on the same line', () => {
    const result = compareFrameworkLintSuppressions({
      baseline: snapshot([
        file('src/a.tsx', [
          message('react/hooks', 3, { severity: 2 }),
          message('@scope/plugin/effect', 3, { severity: 1 }),
        ]),
      ]),
      head: snapshot([file('src/a.tsx', [])], [suppression('react/hooks', 3)]),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.source).toBe('static_tool');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.newlySuppressed).toEqual([
      {
        path: 'src/a.tsx',
        toolVersion: '10.0.0',
        ruleId: 'react/hooks',
        startLine: 3,
        endLine: 3,
        severity: 'high',
        kind: 'directive',
        change: 'changed_line',
      },
    ]);
    expect(result.resolvedWithoutSuppression).toEqual([
      {
        path: 'src/a.tsx',
        toolVersion: '10.0.0',
        ruleId: '@scope/plugin/effect',
        startLine: 3,
        endLine: 3,
        severity: 'medium',
        change: 'changed_line',
      },
    ]);
    expect(result.unchangedSuppressions).toEqual([]);
    expect(result.ambiguous).toEqual([]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.newlySuppressed)).toBe(true);
  });

  it('keeps duplicate suppression rows in ambiguous rather than silently deduplicating', () => {
    const result = compareFrameworkLintSuppressions({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 4)])]),
      head: snapshot(
        [file('src/a.tsx', [])],
        [suppression('react/hooks', 4), suppression('react/hooks', 4)],
      ),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.newlySuppressed).toEqual([]);
    expect(result.resolvedWithoutSuppression).toEqual([]);
    expect(result.ambiguous).toEqual([
      {
        path: 'src/a.tsx',
        toolVersion: '10.0.0',
        ruleId: 'react/hooks',
        startLine: 4,
        endLine: 4,
        reason: 'duplicate_suppression_rows',
        baselineActiveCount: 1,
        headActiveCount: 0,
        baselineSuppressionCount: 0,
        headSuppressionCount: 2,
      },
    ]);
  });

  it('reports a baseline suppression without a head row as ambiguous', () => {
    const result = compareFrameworkLintSuppressions({
      baseline: snapshot(
        [file('src/a.tsx', [message('react/hooks', 3)])],
        [suppression('react/hooks', 3)],
      ),
      head: snapshot([file('src/a.tsx', [])]),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.newlySuppressed).toEqual([]);
    expect(result.resolvedWithoutSuppression).toEqual([]);
    expect(result.unchangedSuppressions).toEqual([]);
    expect(result.ambiguous).toEqual([
      {
        path: 'src/a.tsx',
        toolVersion: '10.0.0',
        ruleId: 'react/hooks',
        startLine: 3,
        endLine: 3,
        reason: 'baseline_suppression_without_head_row',
        baselineActiveCount: 1,
        headActiveCount: 0,
        baselineSuppressionCount: 1,
        headSuppressionCount: 0,
      },
    ]);
  });

  it('ignores unrelated rules and stale tool versions in diagnostics and suppression inventory', () => {
    const result = compareFrameworkLintSuppressions({
      baseline: snapshot([
        file('src/a.tsx', [message('no-console', 5), message('react/hooks', 6)]),
      ]),
      head: snapshot(
        [file('src/a.tsx', [])],
        [suppression('no-console', 5), suppression('react/hooks', 6, { toolVersion: '9.0.0' })],
      ),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.newlySuppressed).toEqual([]);
    expect(result.unchangedSuppressions).toEqual([]);
    expect(result.ambiguous).toEqual([]);
    expect(result.resolvedWithoutSuppression).toEqual([
      {
        path: 'src/a.tsx',
        toolVersion: '10.0.0',
        ruleId: 'react/hooks',
        startLine: 6,
        endLine: 6,
        severity: 'high',
        change: 'changed_line',
      },
    ]);
  });

  it('reports unchanged suppressions separately from newly suppressed diagnostics', () => {
    const result = compareFrameworkLintSuppressions({
      baseline: snapshot([file('src/a.tsx', [])], [suppression('react/hooks', 7)]),
      head: snapshot([file('src/a.tsx', [])], [suppression('react/hooks', 7)]),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.newlySuppressed).toEqual([]);
    expect(result.resolvedWithoutSuppression).toEqual([]);
    expect(result.ambiguous).toEqual([]);
    expect(result.unchangedSuppressions).toEqual([
      {
        path: 'src/a.tsx',
        toolVersion: '10.0.0',
        ruleId: 'react/hooks',
        startLine: 7,
        endLine: 7,
        kind: 'directive',
      },
    ]);
  });

  it('keeps missing evidence separate from resolved diagnostics', () => {
    const report = [file('src/a.tsx', [message('react/hooks', 3)])];
    expect(
      compareFrameworkLintSuppressions({
        baseline: { ...snapshot(report), report: undefined },
        head: snapshot([]),
      }),
    ).toEqual({ status: 'missing_evidence', reason: 'baseline_report_missing' });

    expect(
      compareFrameworkLintSuppressions({
        baseline: snapshot(report),
        head: { ...snapshot([]), report: undefined },
      }),
    ).toEqual({ status: 'missing_evidence', reason: 'head_report_missing' });

    expect(
      compareFrameworkLintSuppressions({
        baseline: { ...snapshot(report), suppressions: undefined },
        head: snapshot([]),
      }),
    ).toEqual({ status: 'missing_evidence', reason: 'baseline_suppressions_missing' });

    expect(
      compareFrameworkLintSuppressions({
        baseline: snapshot(report),
        head: { ...snapshot([]), suppressions: undefined },
      }),
    ).toEqual({ status: 'missing_evidence', reason: 'head_suppressions_missing' });
  });

  it('keeps parse errors, changed rule selections, and tool version mismatches separate', () => {
    const parseResult = compareFrameworkLintSuppressions({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 3)])]),
      head: snapshot([file('src/a.tsx', [message(null, 3, { fatal: true })])]),
    });
    expect(parseResult.status).toBe('parse_errors');
    if (parseResult.status === 'parse_errors') {
      expect(parseResult.headParseErrors).toHaveLength(1);
    }

    const selectionResult = compareFrameworkLintSuppressions({
      baseline: snapshot([file('src/a.tsx', [])], [], { ruleIds: ['react/hooks'] }),
      head: snapshot([file('src/a.tsx', [])], [], { ruleIds: ['@scope/plugin/effect'] }),
    });
    expect(selectionResult).toEqual({
      status: 'rule_selection_changed',
      baselineRuleIds: ['react/hooks'],
      headRuleIds: ['@scope/plugin/effect'],
    });

    const versionResult = compareFrameworkLintSuppressions({
      baseline: snapshot([file('src/a.tsx', [])], [], {
        provenance: { ...provenance, toolVersion: '9.0.0' },
      }),
      head: snapshot([file('src/a.tsx', [])], [], {
        provenance: { ...provenance, toolVersion: '10.0.0' },
      }),
    });
    expect(versionResult).toEqual({
      status: 'tool_version_mismatch',
      baselineToolVersion: '9.0.0',
      headToolVersion: '10.0.0',
    });
  });

  it('treats rule selection comparison as order-independent and preserves model_inferred origin', () => {
    const result = compareFrameworkLintSuppressions({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 3)])], [], {
        origin: 'caller_claimed',
        ruleIds: ['@scope/plugin/effect', 'react/hooks'],
      }),
      head: snapshot([file('src/a.tsx', [])], [suppression('react/hooks', 3)], {
        origin: 'executed',
        ruleIds: ['react/hooks', '@scope/plugin/effect'],
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.source).toBe('model');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.newlySuppressed).toHaveLength(1);
  });

  it('flags missing line locations and multiple active diagnostics as ambiguous', () => {
    const noLine = {
      ruleId: 'react/hooks',
      severity: 2,
      message: 'synthetic diagnostic',
    };
    const result = compareFrameworkLintSuppressions({
      baseline: snapshot([
        {
          filePath: 'src/a.tsx',
          messages: [noLine, message('react/hooks', 8), message('react/hooks', 8)],
          errorCount: 3,
          warningCount: 0,
          fatalErrorCount: 0,
        },
      ]),
      head: snapshot([file('src/a.tsx', [])], [suppression('react/hooks', 8)]),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.newlySuppressed).toEqual([]);
    expect(result.resolvedWithoutSuppression).toEqual([]);
    expect(result.ambiguous.map((entry) => entry.reason)).toEqual([
      'missing_location',
      'multiple_active_diagnostics',
    ]);
  });

  it('excludes extra justification text from output and enforces inventory bounds', () => {
    const withJustification = {
      ...suppression('react/hooks', 3),
      justification: 'private justification text that must not appear',
    } as FrameworkLintSuppressionLocation;
    const result = compareFrameworkLintSuppressions({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 3)])]),
      head: snapshot([file('src/a.tsx', [])], [withJustification]),
    });

    expect(result.status).toBe('compared');
    expect(JSON.stringify(result)).not.toContain('private justification text');

    expect(() =>
      compareFrameworkLintSuppressions({
        baseline: snapshot([file('src/a.tsx', [])]),
        head: snapshot(
          [file('src/a.tsx', [])],
          Array(SUPPRESSION_INVENTORY_MAX_ENTRIES + 1).fill(suppression('react/hooks', 3)),
        ),
      }),
    ).toThrow('size_limit');

    expect(() =>
      compareFrameworkLintSuppressions({
        baseline: snapshot([file('src/a.tsx', [])]),
        head: snapshot(
          [file('src/a.tsx', [])],
          [suppression('react/hooks', 3, { path: '../outside.tsx' })],
        ),
      }),
    ).toThrow('invalid_input');
  });
});
