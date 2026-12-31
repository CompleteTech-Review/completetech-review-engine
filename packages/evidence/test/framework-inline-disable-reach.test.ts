import { describe, expect, it } from 'vitest';
import {
  compareFrameworkInlineDisableReach,
  INLINE_DISABLE_REACH_MAX_ENTRIES,
  type FrameworkInlineDirective,
  type FrameworkInlineDisableReachSnapshotInput,
  type FrameworkInlineSuppressionObservation,
  type FrameworkStatementLocation,
} from '../src/framework-inline-disable-reach.js';

const provenance = { toolName: 'eslint', toolVersion: '10.0.0', tier: 0 as const };
const ruleIds = ['react/hooks', '@scope/plugin/effect'];
const changedFiles = [{ path: 'src/a.tsx', lines: [{ start: 1, end: 40 }] }];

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

const directive = (
  directiveId: string,
  coveredStartLine: number,
  coveredEndLine: number,
  overrides: Partial<FrameworkInlineDirective> = {},
): FrameworkInlineDirective => ({
  directiveId,
  path: 'src/a.tsx',
  toolVersion: provenance.toolVersion,
  kind: 'block_disable',
  disableLine: coveredStartLine,
  enableLine: coveredEndLine,
  coveredStartLine,
  coveredEndLine,
  ruleScope: { kind: 'rules', ruleIds: ['react/hooks'] },
  ...overrides,
});

const statement = (
  statementId: string,
  startLine: number,
  endLine = startLine,
  overrides: Partial<FrameworkStatementLocation> = {},
): FrameworkStatementLocation => ({
  statementId,
  path: 'src/a.tsx',
  toolVersion: provenance.toolVersion,
  startLine,
  endLine,
  ...overrides,
});

const suppression = (
  ruleId: string,
  startLine: number,
  overrides: Partial<FrameworkInlineSuppressionObservation> = {},
): FrameworkInlineSuppressionObservation => ({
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
  options: {
    suppressions?: readonly FrameworkInlineSuppressionObservation[];
    directives?: readonly FrameworkInlineDirective[];
    statements?: readonly FrameworkStatementLocation[];
  } = {},
  overrides: Partial<FrameworkInlineDisableReachSnapshotInput> = {},
): FrameworkInlineDisableReachSnapshotInput => ({
  report: bytes(report),
  changedFiles,
  provenance,
  origin: 'executed',
  ruleIds,
  suppressions: options.suppressions ?? [],
  directives: options.directives ?? [],
  statements: options.statements ?? [],
  ...overrides,
});

describe('framework inline disable reach', () => {
  it('explains a newly suppressed diagnostic caused by earlier disable placement', () => {
    const result = compareFrameworkInlineDisableReach({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 5, { endLine: 6 })])], {
        directives: [directive('dir-1', 8, 12)],
        statements: [statement('stmt-1', 5, 6)],
      }),
      head: snapshot([file('src/a.tsx', [])], {
        suppressions: [suppression('react/hooks', 5, { endLine: 6, statementId: 'stmt-1' })],
        directives: [directive('dir-1', 4, 12)],
        statements: [statement('stmt-1', 5, 6)],
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.source).toBe('static_tool');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.explainedByExpandedDirective).toEqual([
      {
        path: 'src/a.tsx',
        toolVersion: '10.0.0',
        ruleId: 'react/hooks',
        severity: 'high',
        change: 'changed_line',
        suppressionKind: 'directive',
        statementId: 'stmt-1',
        expansionReason: 'earlier_disable_placement',
        baselineDiagnostic: { startLine: 5, endLine: 6 },
        headSuppression: { startLine: 5, endLine: 6 },
        baselineStatement: { startLine: 5, endLine: 6 },
        headStatement: { startLine: 5, endLine: 6 },
        baselineDirective: {
          directiveId: 'dir-1',
          kind: 'block_disable',
          disableLine: 8,
          disableEndLine: 8,
          enableLine: 12,
          coveredStartLine: 8,
          coveredEndLine: 12,
          ruleScope: { kind: 'rules', ruleIds: ['react/hooks'] },
        },
        headDirective: {
          directiveId: 'dir-1',
          kind: 'block_disable',
          disableLine: 4,
          disableEndLine: 4,
          enableLine: 12,
          coveredStartLine: 4,
          coveredEndLine: 12,
          ruleScope: { kind: 'rules', ruleIds: ['react/hooks'] },
        },
      },
    ]);
    expect(result.unexplained).toEqual([]);
    expect(result.ambiguous).toEqual([]);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.explainedByExpandedDirective)).toBe(true);
  });

  it('explains a newly suppressed diagnostic caused by a moved enable boundary', () => {
    const result = compareFrameworkInlineDisableReach({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 9, { severity: 1 })])], {
        directives: [directive('dir-1', 4, 6)],
        statements: [statement('stmt-2', 9, 10)],
      }),
      head: snapshot([file('src/a.tsx', [])], {
        suppressions: [suppression('react/hooks', 9, { endLine: 9, statementId: 'stmt-2' })],
        directives: [directive('dir-1', 4, 12)],
        statements: [statement('stmt-2', 9, 10)],
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.explainedByExpandedDirective).toHaveLength(1);
    expect(result.explainedByExpandedDirective[0]).toMatchObject({
      path: 'src/a.tsx',
      ruleId: 'react/hooks',
      severity: 'medium',
      statementId: 'stmt-2',
      expansionReason: 'moved_enable_boundary',
      baselineDirective: { disableLine: 4, enableLine: 6, coveredStartLine: 4, coveredEndLine: 6 },
      headDirective: { disableLine: 4, enableLine: 12, coveredStartLine: 4, coveredEndLine: 12 },
    });
  });

  it('explains a multi-line retained statement engulfed by both boundaries expanding', () => {
    const result = compareFrameworkInlineDisableReach({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 7, { endLine: 10 })])], {
        directives: [directive('dir-1', 8, 9)],
        statements: [statement('stmt-multi', 6, 12)],
      }),
      head: snapshot([file('src/a.tsx', [])], {
        suppressions: [suppression('react/hooks', 7, { endLine: 10 })],
        directives: [directive('dir-1', 5, 13)],
        statements: [statement('stmt-multi', 6, 12)],
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.explainedByExpandedDirective).toHaveLength(1);
    expect(result.explainedByExpandedDirective[0]?.expansionReason).toBe(
      'both_boundaries_expanded',
    );
  });

  it('handles overlapping scopes: disjoint rules resolve separately, overlapping rules stay ambiguous', () => {
    const disjointResult = compareFrameworkInlineDisableReach({
      baseline: snapshot(
        [file('src/a.tsx', [message('react/hooks', 9), message('@scope/plugin/effect', 9)])],
        {
          directives: [
            directive('dir-hooks', 2, 5, {
              ruleScope: { kind: 'rules', ruleIds: ['react/hooks'] },
            }),
            directive('dir-effect', 3, 6, {
              ruleScope: { kind: 'rules', ruleIds: ['@scope/plugin/effect'] },
            }),
          ],
          statements: [statement('stmt-1', 9, 9)],
        },
      ),
      head: snapshot([file('src/a.tsx', [])], {
        suppressions: [suppression('react/hooks', 9), suppression('@scope/plugin/effect', 9)],
        directives: [
          directive('dir-hooks', 2, 12, {
            ruleScope: { kind: 'rules', ruleIds: ['react/hooks'] },
          }),
          directive('dir-effect', 3, 14, {
            ruleScope: { kind: 'rules', ruleIds: ['@scope/plugin/effect'] },
          }),
        ],
        statements: [statement('stmt-1', 9, 9)],
      }),
    });

    expect(disjointResult.status).toBe('compared');
    if (disjointResult.status !== 'compared') return;
    expect(disjointResult.ambiguous).toEqual([]);
    expect(
      disjointResult.explainedByExpandedDirective.map((e) => ({
        ruleId: e.ruleId,
        directiveId: e.headDirective.directiveId,
      })),
    ).toEqual([
      { ruleId: '@scope/plugin/effect', directiveId: 'dir-effect' },
      { ruleId: 'react/hooks', directiveId: 'dir-hooks' },
    ]);

    const overlappingResult = compareFrameworkInlineDisableReach({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 9)])], {
        directives: [
          directive('dir-b', 2, 5, { ruleScope: { kind: 'all' } }),
          directive('dir-a', 3, 6, { ruleScope: { kind: 'rules', ruleIds: ['react/hooks'] } }),
        ],
        statements: [statement('stmt-1', 9, 9)],
      }),
      head: snapshot([file('src/a.tsx', [])], {
        suppressions: [suppression('react/hooks', 9)],
        directives: [
          directive('dir-b', 2, 12, { ruleScope: { kind: 'all' } }),
          directive('dir-a', 3, 14, { ruleScope: { kind: 'rules', ruleIds: ['react/hooks'] } }),
        ],
        statements: [statement('stmt-1', 9, 9)],
      }),
    });

    expect(overlappingResult.status).toBe('compared');
    if (overlappingResult.status !== 'compared') return;
    expect(overlappingResult.explainedByExpandedDirective).toEqual([]);
    expect(overlappingResult.ambiguous).toEqual([
      {
        path: 'src/a.tsx',
        toolVersion: '10.0.0',
        ruleId: 'react/hooks',
        reason: 'overlapping_directive_scopes',
        startLine: 9,
        endLine: 9,
        statementId: 'stmt-1',
        candidateDirectiveIds: ['dir-a', 'dir-b'],
      },
    ]);
  });

  it('ignores pure line shifts with no semantic change and normalizes rule scopes order-independently', () => {
    const result = compareFrameworkInlineDisableReach({
      baseline: snapshot([], {
        suppressions: [suppression('react/hooks', 6)],
        directives: [
          directive('dir-covered', 4, 8, {
            ruleScope: { kind: 'rules', ruleIds: ['@scope/plugin/effect', 'react/hooks'] },
          }),
          directive('dir-other', 10, 12),
        ],
        statements: [statement('stmt-in', 6, 6), statement('stmt-out', 15, 15)],
      }),
      head: snapshot([], {
        suppressions: [suppression('react/hooks', 16)],
        directives: [
          directive('dir-covered', 14, 18, {
            ruleScope: { kind: 'rules', ruleIds: ['react/hooks', '@scope/plugin/effect'] },
          }),
          directive('dir-other', 20, 22),
        ],
        statements: [statement('stmt-in', 16, 16), statement('stmt-out', 25, 25)],
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.explainedByExpandedDirective).toEqual([]);
    expect(result.unexplained).toEqual([]);
    expect(result.ambiguous).toEqual([]);
  });

  it('tracks retained statements shifted into a disable-next-line directive and preserves null enableLine', () => {
    const result = compareFrameworkInlineDisableReach({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 10)])], {
        directives: [
          directive('dir-next', 5, 5, {
            kind: 'disable_next_line',
            disableLine: 4,
            enableLine: undefined,
            coveredStartLine: 5,
            coveredEndLine: 5,
          }),
        ],
        statements: [statement('stmt-1', 10, 10)],
      }),
      head: snapshot([file('src/a.tsx', [])], {
        suppressions: [suppression('react/hooks', 5)],
        directives: [
          directive('dir-next', 5, 5, {
            kind: 'disable_next_line',
            disableLine: 4,
            enableLine: undefined,
            coveredStartLine: 5,
            coveredEndLine: 5,
          }),
        ],
        statements: [statement('stmt-1', 5, 5)],
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.explainedByExpandedDirective).toHaveLength(1);
    expect(result.explainedByExpandedDirective[0]).toMatchObject({
      statementId: 'stmt-1',
      expansionReason: 'moved_enable_boundary',
      baselineDiagnostic: { startLine: 10, endLine: 10 },
      headSuppression: { startLine: 5, endLine: 5 },
      baselineDirective: {
        directiveId: 'dir-next',
        kind: 'disable_next_line',
        disableLine: 4,
        enableLine: null,
        coveredStartLine: 5,
        coveredEndLine: 5,
      },
      headDirective: {
        directiveId: 'dir-next',
        kind: 'disable_next_line',
        disableLine: 4,
        enableLine: null,
        coveredStartLine: 5,
        coveredEndLine: 5,
      },
    });
  });

  it('keeps unparseable files separate from explained or suppressed results', () => {
    const result = compareFrameworkInlineDisableReach({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 5)])], {
        directives: [directive('dir-1', 8, 12)],
        statements: [statement('stmt-1', 5, 5)],
      }),
      head: snapshot([file('src/a.tsx', [message(null, 5, { fatal: true })])], {
        suppressions: [suppression('react/hooks', 5)],
        directives: [directive('dir-1', 4, 12)],
        statements: [statement('stmt-1', 5, 5)],
      }),
    });

    expect(result.status).toBe('parse_errors');
    if (result.status === 'parse_errors') {
      expect(result.headParseErrors).toHaveLength(1);
      expect(result.baselineParseErrors).toHaveLength(0);
    }
  });

  it('does not guess causes for unexplained suppressions, scope changes, missing evidence, or version mismatches', () => {
    const report = [file('src/a.tsx', [message('react/hooks', 5)])];
    expect(
      compareFrameworkInlineDisableReach({
        baseline: { ...snapshot(report), directives: undefined },
        head: snapshot([]),
      }),
    ).toEqual({ status: 'missing_evidence', reason: 'baseline_directives_missing' });

    expect(
      compareFrameworkInlineDisableReach({
        baseline: snapshot(report),
        head: { ...snapshot([]), statements: undefined },
      }),
    ).toEqual({ status: 'missing_evidence', reason: 'head_statements_missing' });

    expect(
      compareFrameworkInlineDisableReach({
        baseline: snapshot(report, {}, { provenance: { ...provenance, toolVersion: '9.0.0' } }),
        head: snapshot([]),
      }),
    ).toEqual({
      status: 'tool_version_mismatch',
      baselineToolVersion: '9.0.0',
      headToolVersion: '10.0.0',
    });

    expect(
      compareFrameworkInlineDisableReach({
        baseline: snapshot(report, {}, { ruleIds: ['react/hooks'] }),
        head: snapshot([], {}, { ruleIds: ['@scope/plugin/effect'] }),
      }),
    ).toEqual({
      status: 'rule_selection_changed',
      baselineRuleIds: ['react/hooks'],
      headRuleIds: ['@scope/plugin/effect'],
    });

    const unexplained = compareFrameworkInlineDisableReach({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 5)])], {
        statements: [statement('stmt-1', 5, 5)],
      }),
      head: snapshot([file('src/a.tsx', [])], {
        suppressions: [suppression('react/hooks', 5)],
        statements: [statement('stmt-1', 5, 5)],
      }),
    });
    expect(unexplained.status).toBe('compared');
    if (unexplained.status !== 'compared') return;
    expect(unexplained.explainedByExpandedDirective).toEqual([]);
    expect(unexplained.unexplained).toEqual([
      {
        path: 'src/a.tsx',
        toolVersion: '10.0.0',
        ruleId: 'react/hooks',
        reason: 'no_matching_expanded_directive',
        baselineDiagnostic: { startLine: 5, endLine: 5 },
        headSuppression: { startLine: 5, endLine: 5 },
        statementId: 'stmt-1',
      },
    ]);

    const scopeChanged = compareFrameworkInlineDisableReach({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 5)])], {
        directives: [
          directive('dir-1', 8, 12, {
            ruleScope: { kind: 'rules', ruleIds: ['@scope/plugin/effect'] },
          }),
        ],
        statements: [statement('stmt-1', 5, 5)],
      }),
      head: snapshot([file('src/a.tsx', [])], {
        suppressions: [suppression('react/hooks', 5)],
        directives: [
          directive('dir-1', 4, 12, {
            ruleScope: { kind: 'rules', ruleIds: ['react/hooks'] },
          }),
        ],
        statements: [statement('stmt-1', 5, 5)],
      }),
    });
    expect(scopeChanged.status).toBe('compared');
    if (scopeChanged.status !== 'compared') return;
    expect(scopeChanged.explainedByExpandedDirective).toEqual([]);
    expect(scopeChanged.ambiguous).toContainEqual({
      path: 'src/a.tsx',
      toolVersion: '10.0.0',
      ruleId: 'react/hooks',
      reason: 'directive_scope_changed',
      startLine: 4,
      endLine: 12,
      statementId: null,
      candidateDirectiveIds: ['dir-1'],
    });
  });

  it('keeps duplicate directive and statement IDs ambiguous and preserves model_inferred origin', () => {
    const result = compareFrameworkInlineDisableReach({
      baseline: snapshot(
        [file('src/a.tsx', [message('react/hooks', 5)])],
        {
          directives: [directive('dup-dir', 8, 12), directive('dup-dir', 14, 16)],
          statements: [statement('dup-stmt', 5, 5), statement('dup-stmt', 6, 6)],
        },
        { origin: 'caller_claimed' },
      ),
      head: snapshot([file('src/a.tsx', [])], {
        suppressions: [suppression('react/hooks', 5)],
        directives: [directive('dup-dir', 4, 12)],
        statements: [statement('dup-stmt', 5, 5)],
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.source).toBe('model');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.explainedByExpandedDirective).toEqual([]);
    expect(result.ambiguous.map((entry) => entry.reason)).toEqual([
      'duplicate_statement_id',
      'duplicate_directive_id',
    ]);
  });

  it('excludes extra justification text, enforces bounds, and rejects invalid directive geometry', () => {
    const result = compareFrameworkInlineDisableReach({
      baseline: snapshot([file('src/a.tsx', [message('react/hooks', 5)])], {
        directives: [
          {
            ...directive('dir-1', 8, 12),
            justification: 'secret comment text',
          } as FrameworkInlineDirective,
        ],
        statements: [
          {
            ...statement('stmt-1', 5, 5),
            sourceText: 'secret source line',
          } as FrameworkStatementLocation,
        ],
      }),
      head: snapshot([file('src/a.tsx', [])], {
        suppressions: [
          {
            ...suppression('react/hooks', 5),
            justification: 'secret suppression reason',
          } as FrameworkInlineSuppressionObservation,
        ],
        directives: [directive('dir-1', 4, 12)],
        statements: [statement('stmt-1', 5, 5)],
      }),
    });

    expect(result.status).toBe('compared');
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret comment text');
    expect(serialized).not.toContain('secret source line');
    expect(serialized).not.toContain('secret suppression reason');

    expect(() =>
      compareFrameworkInlineDisableReach({
        baseline: snapshot([]),
        head: snapshot([], {
          directives: Array.from({ length: INLINE_DISABLE_REACH_MAX_ENTRIES + 1 }, (_, i) =>
            directive(`dir-${i}`, 1, 2),
          ),
        }),
      }),
    ).toThrow('size_limit');

    expect(() =>
      compareFrameworkInlineDisableReach({
        baseline: snapshot([]),
        head: snapshot([], {
          directives: [directive('bad-path', 1, 2, { path: '../outside.tsx' })],
        }),
      }),
    ).toThrow('invalid_input');

    expect(() =>
      compareFrameworkInlineDisableReach({
        baseline: snapshot([]),
        head: snapshot([], {
          directives: [
            directive('bad-next', 5, 5, {
              kind: 'disable_next_line',
              disableLine: 4,
              enableLine: 6,
              coveredStartLine: 5,
              coveredEndLine: 5,
            }),
          ],
        }),
      }),
    ).toThrow('invalid_input');
  });
});
