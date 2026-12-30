import { describe, expect, it } from 'vitest';
import type { ChangedFile } from '../src/changed-lines.js';
import {
  normalizeRuffChangeEvidence,
  type RuffChangeEvidence,
} from '../src/ruff-change-evidence.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';
import {
  compareRuffDiagnosticRegressions,
  RUFF_REGRESSION_MAX_DIAGNOSTICS,
  RUFF_REGRESSION_MAX_FILE_MAPPINGS,
  RUFF_REGRESSION_MAX_LINE_MAPPINGS,
  type MappedFileCorrespondence,
  type RuffDiagnosticSnapshot,
  type RuffExecutionProvenance,
} from '../src/ruff-diagnostic-regressions.js';

const baseToolProvenance: TrustedToolProvenance = {
  toolName: 'ruff',
  toolVersion: '0.11.4',
  tier: 0,
};

const defaultConfigDigest =
  'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const defaultExecutionProvenance: RuffExecutionProvenance = {
  toolName: 'ruff',
  toolVersion: '0.11.4',
  tier: 0,
  configDigest: defaultConfigDigest,
  executed: true,
};

const bytes = (value: unknown) => Buffer.from(JSON.stringify(value));

const makeResult = (overrides: {
  ruleId?: string;
  level?: 'error' | 'warning' | 'note' | 'none';
  message?: string;
  path?: string;
  startLine?: number;
  endLine?: number;
}) => ({
  ruleId: overrides.ruleId ?? 'E501',
  level: overrides.level ?? 'warning',
  message: { text: overrides.message ?? 'Line too long' },
  locations: [
    {
      physicalLocation: {
        artifactLocation: { uri: overrides.path ?? 'src/app.py' },
        region: {
          startLine: overrides.startLine ?? 1,
          ...(overrides.endLine === undefined ? {} : { endLine: overrides.endLine }),
        },
      },
    },
  ],
});

const makeReport = (
  results: ReturnType<typeof makeResult>[],
  changedFiles: readonly ChangedFile[] = [],
  provenance: TrustedToolProvenance = baseToolProvenance,
): RuffChangeEvidence => {
  const sarif = {
    version: '2.1.0',
    runs: [
      {
        tool: { driver: { name: provenance.toolName, version: provenance.toolVersion } },
        results,
      },
    ],
  };
  return normalizeRuffChangeEvidence(bytes(sarif), provenance, changedFiles);
};

const makeSnapshot = (
  results: ReturnType<typeof makeResult>[],
  options: {
    changedFiles?: readonly ChangedFile[];
    status?: RuffDiagnosticSnapshot['status'];
    toolProvenance?: TrustedToolProvenance;
    executionProvenance?: Partial<RuffExecutionProvenance>;
  } = {},
): RuffDiagnosticSnapshot => ({
  report: makeReport(
    results,
    options.changedFiles ?? [],
    options.toolProvenance ?? baseToolProvenance,
  ),
  status: options.status ?? 'complete',
  provenance: {
    ...defaultExecutionProvenance,
    ...options.executionProvenance,
  },
});

const identityMapping = (path: string, endLine = 200): MappedFileCorrespondence => ({
  basePath: path,
  headPath: path,
  lineRanges: [{ baseStart: 1, baseEnd: endLine, headStart: 1, headEnd: endLine }],
});

describe('compareRuffDiagnosticRegressions', () => {
  it('separates newly introduced changed-line diagnostics from shifted pre-existing ones', () => {
    const base = makeSnapshot([
      makeResult({ ruleId: 'F401', path: 'src/app.py', startLine: 10, endLine: 10 }),
      makeResult({ ruleId: 'E501', path: 'src/app.py', startLine: 20, endLine: 22 }),
    ]);

    const head = makeSnapshot(
      [
        // Shifted down by 4 lines after inserting lines 1-4
        makeResult({ ruleId: 'F401', path: 'src/app.py', startLine: 14, endLine: 14 }),
        // Multiline shifted down by 4 lines
        makeResult({ ruleId: 'E501', path: 'src/app.py', startLine: 24, endLine: 26 }),
        // Brand new diagnostic on a changed line
        makeResult({
          ruleId: 'F841',
          level: 'error',
          message: 'Unused variable',
          path: 'src/app.py',
          startLine: 2,
          endLine: 2,
        }),
      ],
      {
        changedFiles: [
          {
            path: 'src/app.py',
            lines: [
              { start: 1, end: 4 },
              { start: 14, end: 14 },
            ],
          },
        ],
      },
    );

    const result = compareRuffDiagnosticRegressions({
      base,
      head,
      correspondence: [
        {
          basePath: 'src/app.py',
          headPath: 'src/app.py',
          lineRanges: [{ baseStart: 1, baseEnd: 100, headStart: 5, headEnd: 104 }],
        },
      ],
    });

    expect(result.comparable).toBe(true);
    if (!result.comparable) return;

    expect(result.status).toBe('compared');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.tier).toBe(0);
    expect(result.tool).toEqual({ name: 'ruff', version: '0.11.4' });
    expect(result.configDigest).toBe(defaultConfigDigest);
    expect(result).not.toHaveProperty('clean');
    expect(result).not.toHaveProperty('passed');

    expect(result.counts).toEqual({
      newlyIntroducedChangedLine: 1,
      shiftedPreExisting: 2,
      unchangedPreExisting: 0,
      newlyIntroducedOther: 0,
      unmappedHead: 0,
      resolvedFromBase: 0,
      unmappedBase: 0,
    });

    expect(result.newlyIntroducedChangedLine).toEqual([
      {
        status: 'newly_introduced_changed_line',
        ruleId: 'F841',
        severity: 'high',
        message: 'Unused variable',
        path: 'src/app.py',
        startLine: 2,
        endLine: 2,
        occurrenceIndex: 1,
        changeMatch: 'changed_line',
        overlapsChangedLines: true,
      },
    ]);

    expect(result.shiftedPreExisting).toEqual([
      {
        status: 'shifted_pre_existing',
        ruleId: 'E501',
        severity: 'medium',
        message: 'Line too long',
        path: 'src/app.py',
        startLine: 24,
        endLine: 26,
        occurrenceIndex: 1,
        changeMatch: 'changed_file',
        overlapsChangedLines: false,
        basePath: 'src/app.py',
        baseStartLine: 20,
        baseEndLine: 22,
      },
      {
        status: 'shifted_pre_existing',
        ruleId: 'F401',
        severity: 'medium',
        message: 'Line too long',
        path: 'src/app.py',
        startLine: 14,
        endLine: 14,
        occurrenceIndex: 1,
        changeMatch: 'changed_line',
        overlapsChangedLines: true,
        basePath: 'src/app.py',
        baseStartLine: 10,
        baseEndLine: 10,
      },
    ]);
  });

  it('keeps a file rename with mapped lines stable instead of reporting new regressions', () => {
    const base = makeSnapshot([
      makeResult({ ruleId: 'F401', path: 'src/old_name.py', startLine: 5, endLine: 5 }),
      makeResult({ ruleId: 'I001', path: 'src/old_name.py', startLine: 5, endLine: 5 }),
    ]);

    const head = makeSnapshot(
      [
        makeResult({ ruleId: 'F401', path: 'src/new_name.py', startLine: 8, endLine: 8 }),
        makeResult({ ruleId: 'I001', path: 'src/new_name.py', startLine: 8, endLine: 8 }),
      ],
      {
        changedFiles: [{ path: 'src/new_name.py', lines: [{ start: 1, end: 20 }] }],
      },
    );

    const result = compareRuffDiagnosticRegressions({
      base,
      head,
      correspondence: [
        {
          basePath: 'src/old_name.py',
          headPath: 'src/new_name.py',
          lineRanges: [{ baseStart: 1, baseEnd: 20, headStart: 4, headEnd: 23 }],
        },
      ],
    });

    expect(result.comparable).toBe(true);
    if (!result.comparable) return;

    expect(result.counts.newlyIntroducedChangedLine).toBe(0);
    expect(result.counts.shiftedPreExisting).toBe(2);
    expect(result.counts.resolvedFromBase).toBe(0);
    expect(
      result.shiftedPreExisting.map((entry) => [
        entry.basePath,
        entry.path,
        entry.ruleId,
        entry.baseStartLine,
        entry.startLine,
      ]),
    ).toEqual([
      ['src/old_name.py', 'src/new_name.py', 'F401', 5, 8],
      ['src/old_name.py', 'src/new_name.py', 'I001', 5, 8],
    ]);
  });

  it('counts an added duplicate once while preserving multiple violations at one location', () => {
    const base = makeSnapshot([
      makeResult({ ruleId: 'E501', path: 'src/app.py', startLine: 10, endLine: 10 }),
      makeResult({ ruleId: 'I001', path: 'src/app.py', startLine: 10, endLine: 10 }),
    ]);

    const head = makeSnapshot(
      [
        // Two identical E501 diagnostics at mapped line 12 (one pre-existing, one added duplicate)
        makeResult({ ruleId: 'E501', path: 'src/app.py', startLine: 12, endLine: 12 }),
        makeResult({ ruleId: 'E501', path: 'src/app.py', startLine: 12, endLine: 12 }),
        // Different rule at the same location stays distinct and pre-existing
        makeResult({ ruleId: 'I001', path: 'src/app.py', startLine: 12, endLine: 12 }),
      ],
      {
        changedFiles: [{ path: 'src/app.py', lines: [{ start: 12, end: 12 }] }],
      },
    );

    const result = compareRuffDiagnosticRegressions({
      base,
      head,
      correspondence: [
        {
          basePath: 'src/app.py',
          headPath: 'src/app.py',
          lineRanges: [{ baseStart: 1, baseEnd: 50, headStart: 3, headEnd: 52 }],
        },
      ],
    });

    expect(result.comparable).toBe(true);
    if (!result.comparable) return;

    expect(result.counts).toEqual({
      newlyIntroducedChangedLine: 1,
      shiftedPreExisting: 2,
      unchangedPreExisting: 0,
      newlyIntroducedOther: 0,
      unmappedHead: 0,
      resolvedFromBase: 0,
      unmappedBase: 0,
    });
    expect(result.newlyIntroducedChangedLine).toHaveLength(1);
    expect(result.newlyIntroducedChangedLine[0]).toMatchObject({
      ruleId: 'E501',
      path: 'src/app.py',
      startLine: 12,
      endLine: 12,
      occurrenceIndex: 2,
    });
    expect(result.shiftedPreExisting.map((entry) => [entry.ruleId, entry.occurrenceIndex])).toEqual(
      [
        ['E501', 1],
        ['I001', 1],
      ],
    );
  });

  it('produces deterministic output regardless of input ordering', () => {
    const baseA = makeSnapshot([
      makeResult({ ruleId: 'Z001', path: 'src/b.py', startLine: 2 }),
      makeResult({ ruleId: 'A001', path: 'src/a.py', startLine: 5 }),
      makeResult({ ruleId: 'A001', path: 'src/a.py', startLine: 5, message: 'First' }),
    ]);
    const baseB = makeSnapshot([
      makeResult({ ruleId: 'A001', path: 'src/a.py', startLine: 5, message: 'First' }),
      makeResult({ ruleId: 'Z001', path: 'src/b.py', startLine: 2 }),
      makeResult({ ruleId: 'A001', path: 'src/a.py', startLine: 5 }),
    ]);

    const headA = makeSnapshot(
      [
        makeResult({ ruleId: 'Z001', path: 'src/b.py', startLine: 2 }),
        makeResult({ ruleId: 'B001', path: 'src/a.py', startLine: 9 }),
        makeResult({ ruleId: 'A001', path: 'src/a.py', startLine: 5 }),
      ],
      { changedFiles: [{ path: 'src/a.py', lines: [{ start: 9, end: 9 }] }] },
    );
    const headB = makeSnapshot(
      [
        makeResult({ ruleId: 'A001', path: 'src/a.py', startLine: 5 }),
        makeResult({ ruleId: 'Z001', path: 'src/b.py', startLine: 2 }),
        makeResult({ ruleId: 'B001', path: 'src/a.py', startLine: 9 }),
      ],
      { changedFiles: [{ path: 'src/a.py', lines: [{ start: 9, end: 9 }] }] },
    );

    const first = compareRuffDiagnosticRegressions({
      base: baseA,
      head: headA,
      correspondence: [identityMapping('src/b.py'), identityMapping('src/a.py')],
    });
    const second = compareRuffDiagnosticRegressions({
      base: baseB,
      head: headB,
      correspondence: [identityMapping('src/a.py'), identityMapping('src/b.py')],
    });

    expect(first).toEqual(second);
  });

  it('tracks unchanged pre-existing, resolved base, non-changed-line new, and unmapped diagnostics separately', () => {
    const base = makeSnapshot([
      makeResult({ ruleId: 'F401', path: 'src/a.py', startLine: 3 }),
      makeResult({ ruleId: 'E501', path: 'src/a.py', startLine: 8 }),
      makeResult({ ruleId: 'W291', path: 'src/unmapped_base.py', startLine: 1 }),
    ]);

    const head = makeSnapshot(
      [
        makeResult({ ruleId: 'F401', path: 'src/a.py', startLine: 3 }),
        makeResult({ ruleId: 'B006', path: 'src/a.py', startLine: 15 }),
        makeResult({ ruleId: 'C901', path: 'src/other.py', startLine: 4 }),
      ],
      { changedFiles: [{ path: 'src/a.py', lines: [{ start: 20, end: 25 }] }] },
    );

    const result = compareRuffDiagnosticRegressions({
      base,
      head,
      correspondence: [identityMapping('src/a.py')],
    });

    expect(result.comparable).toBe(true);
    if (!result.comparable) return;

    expect(result.counts).toEqual({
      newlyIntroducedChangedLine: 0,
      shiftedPreExisting: 0,
      unchangedPreExisting: 1,
      newlyIntroducedOther: 2,
      unmappedHead: 0,
      resolvedFromBase: 1,
      unmappedBase: 1,
    });
    expect(result.resolvedFromBase[0]).toMatchObject({
      ruleId: 'E501',
      path: 'src/a.py',
      startLine: 8,
    });
    expect(result.unmappedBase[0]).toMatchObject({
      ruleId: 'W291',
      path: 'src/unmapped_base.py',
      startLine: 1,
    });
  });

  it.each([
    [
      'base failed',
      { baseStatus: 'failed' as const, headStatus: 'complete' as const },
      'failed_report',
    ],
    [
      'head failed',
      { baseStatus: 'complete' as const, headStatus: 'failed' as const },
      'failed_report',
    ],
    [
      'base partial',
      { baseStatus: 'partial' as const, headStatus: 'complete' as const },
      'partial_report',
    ],
    [
      'head partial',
      { baseStatus: 'complete' as const, headStatus: 'partial' as const },
      'partial_report',
    ],
    [
      'failed overrides partial',
      { baseStatus: 'partial' as const, headStatus: 'failed' as const },
      'failed_report',
    ],
  ])('refuses clean or regression claim when %s', (_label, statuses, expectedReason) => {
    const base = makeSnapshot([], { status: statuses.baseStatus });
    const head = makeSnapshot([], { status: statuses.headStatus });

    const result = compareRuffDiagnosticRegressions({
      base,
      head,
      correspondence: [identityMapping('src/app.py')],
    });

    expect(result.comparable).toBe(false);
    if (result.comparable) return;

    expect(result.status).toBe('inconclusive');
    expect(result.reason).toBe(expectedReason);
    expect(result.evidenceLevel).toBeNull();
    expect(result).not.toHaveProperty('clean');
    expect(result).not.toHaveProperty('passed');
    expect(result.newlyIntroducedChangedLine).toEqual([]);
  });

  it.each([
    ['base not executed', { executed: false }, {}],
    ['head not executed', {}, { executed: false }],
  ])('refuses static_tool regression claim when %s', (_label, baseOverride, headOverride) => {
    const base = makeSnapshot([], { executionProvenance: baseOverride });
    const head = makeSnapshot([], { executionProvenance: headOverride });

    const result = compareRuffDiagnosticRegressions({
      base,
      head,
      correspondence: [],
    });

    expect(result).toMatchObject({
      comparable: false,
      status: 'inconclusive',
      reason: 'not_executed',
      evidenceLevel: null,
    });
  });

  it('refuses comparison when tool version or config digest differs between base and head', () => {
    const base = makeSnapshot([]);
    const headVersionMismatch = makeSnapshot([], {
      toolProvenance: { toolName: 'ruff', toolVersion: '0.11.5', tier: 0 },
      executionProvenance: { toolVersion: '0.11.5' },
    });
    const headConfigMismatch = makeSnapshot([], {
      executionProvenance: {
        configDigest: 'sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
      },
    });

    expect(
      compareRuffDiagnosticRegressions({ base, head: headVersionMismatch, correspondence: [] }),
    ).toMatchObject({
      comparable: false,
      status: 'inconclusive',
      reason: 'provenance_mismatch',
      evidenceLevel: null,
    });

    expect(
      compareRuffDiagnosticRegressions({ base, head: headConfigMismatch, correspondence: [] }),
    ).toMatchObject({
      comparable: false,
      status: 'inconclusive',
      reason: 'provenance_mismatch',
      evidenceLevel: null,
    });
  });

  it('refuses comparison when execution provenance disagrees with normalized report tool version', () => {
    const base = makeSnapshot([], {
      executionProvenance: { toolVersion: '0.11.9' },
    });
    const head = makeSnapshot([]);

    expect(compareRuffDiagnosticRegressions({ base, head, correspondence: [] })).toMatchObject({
      comparable: false,
      status: 'inconclusive',
      reason: 'report_provenance_mismatch',
      evidenceLevel: null,
    });
  });

  it('never retains unexpected source text or snippet properties and returns frozen outputs', () => {
    const base = makeSnapshot([makeResult({ ruleId: 'E501', path: 'src/app.py', startLine: 1 })]);
    const head = makeSnapshot([makeResult({ ruleId: 'F401', path: 'src/app.py', startLine: 2 })], {
      changedFiles: [{ path: 'src/app.py', lines: [{ start: 2, end: 2 }] }],
    });

    // Simulate an extra property attached to an observation at runtime
    const headWithExtra: RuffDiagnosticSnapshot = {
      ...head,
      report: {
        ...head.report,
        observations: [
          {
            ...head.report.observations[0]!,
            snippet: 'SECRET_SOURCE_TEXT = 123',
            source: 'import os # secret',
          } as RuffChangeEvidence['observations'][number],
        ],
      },
    };

    const result = compareRuffDiagnosticRegressions({
      base,
      head: headWithExtra,
      correspondence: [identityMapping('src/app.py')],
    });

    expect(JSON.stringify(result)).not.toContain('SECRET_SOURCE_TEXT');
    expect(JSON.stringify(result)).not.toContain('import os # secret');
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.counts)).toBe(true);
    expect(Object.isFrozen(result.newlyIntroducedChangedLine)).toBe(true);
    if (result.comparable) {
      expect(Object.isFrozen(result.tool)).toBe(true);
      expect(Object.isFrozen(result.newlyIntroducedChangedLine[0])).toBe(true);
    }
  });

  it('does not treat a diagnostic spanning across separate line mappings as mapped', () => {
    const base = makeSnapshot([
      makeResult({ ruleId: 'C901', path: 'src/app.py', startLine: 10, endLine: 20 }),
    ]);
    const head = makeSnapshot(
      [makeResult({ ruleId: 'C901', path: 'src/app.py', startLine: 10, endLine: 20 })],
      { changedFiles: [{ path: 'src/app.py', lines: [{ start: 15, end: 15 }] }] },
    );

    const result = compareRuffDiagnosticRegressions({
      base,
      head,
      correspondence: [
        {
          basePath: 'src/app.py',
          headPath: 'src/app.py',
          lineRanges: [
            { baseStart: 1, baseEnd: 12, headStart: 1, headEnd: 12 },
            { baseStart: 13, baseEnd: 30, headStart: 13, headEnd: 30 },
          ],
        },
      ],
    });

    expect(result.comparable).toBe(true);
    if (!result.comparable) return;

    expect(result.counts.unmappedBase).toBe(1);
    expect(result.counts.newlyIntroducedChangedLine).toBe(1);
  });

  it('rejects malformed correspondence and mismatched range lengths', () => {
    const base = makeSnapshot([]);
    const head = makeSnapshot([]);

    const badCases: MappedFileCorrespondence[][] = [
      [{ basePath: '../secret.py', headPath: 'src/a.py', lineRanges: [] }],
      [
        {
          basePath: 'src/a.py',
          headPath: 'src/a.py',
          lineRanges: [{ baseStart: 1, baseEnd: 5, headStart: 1, headEnd: 6 }],
        },
      ],
      [
        {
          basePath: 'src/a.py',
          headPath: 'src/a.py',
          lineRanges: [
            { baseStart: 1, baseEnd: 5, headStart: 1, headEnd: 5 },
            { baseStart: 5, baseEnd: 8, headStart: 6, headEnd: 9 },
          ],
        },
      ],
      [
        {
          basePath: 'src/a.py',
          headPath: 'src/b.py',
          lineRanges: [{ baseStart: 1, baseEnd: 5, headStart: 1, headEnd: 5 }],
        },
        {
          basePath: 'src/c.py',
          headPath: 'src/b.py',
          lineRanges: [{ baseStart: 1, baseEnd: 5, headStart: 1, headEnd: 5 }],
        },
      ],
    ];

    for (const correspondence of badCases) {
      expect(() => compareRuffDiagnosticRegressions({ base, head, correspondence })).toThrow(
        NormalizationError,
      );
    }
  });

  it('enforces bounded limits on diagnostics, file mappings, and line mappings', () => {
    const base = makeSnapshot([]);
    const head = makeSnapshot([]);

    const tooManyFiles: MappedFileCorrespondence[] = Array.from(
      { length: RUFF_REGRESSION_MAX_FILE_MAPPINGS + 1 },
      (_, i) => identityMapping(`src/f${i}.py`, 1),
    );
    expect(() =>
      compareRuffDiagnosticRegressions({ base, head, correspondence: tooManyFiles }),
    ).toThrow(NormalizationError);

    const tooManyLineMappings: MappedFileCorrespondence[] = [
      {
        basePath: 'src/app.py',
        headPath: 'src/app.py',
        lineRanges: Array.from({ length: RUFF_REGRESSION_MAX_LINE_MAPPINGS + 1 }, (_, i) => ({
          baseStart: i + 1,
          baseEnd: i + 1,
          headStart: i + 1,
          headEnd: i + 1,
        })),
      },
    ];
    expect(() =>
      compareRuffDiagnosticRegressions({ base, head, correspondence: tooManyLineMappings }),
    ).toThrow(NormalizationError);

    const tooManyObservations = {
      ...base,
      report: {
        ...base.report,
        observations: Array.from({ length: RUFF_REGRESSION_MAX_DIAGNOSTICS + 1 }, () => ({
          ruleId: 'E501',
          message: 'Line too long',
          severity: 'medium' as const,
          path: 'src/app.py',
          startLine: 1,
          endLine: 1,
          changeMatch: 'unchanged_file' as const,
          overlapsChangedLines: false,
        })),
      },
    };
    expect(() =>
      compareRuffDiagnosticRegressions({
        base: tooManyObservations,
        head,
        correspondence: [],
      }),
    ).toThrow(NormalizationError);
  });
});
