import { describe, expect, it } from 'vitest';
import {
  compareFrameworkLintSnapshots,
  FRAMEWORK_LINT_REGRESSIONS_VERSION,
  type FrameworkLintOccurrenceIdentity,
  type FrameworkLintSnapshot,
} from '../src/framework-lint-regressions.js';

const provenance = { toolName: 'eslint', toolVersion: '9.18.0', tier: 0 as const };
const defaultRules = ['react-hooks/exhaustive-deps', 'jsx-a11y/alt-text'];
const defaultPlugins = [
  { name: 'eslint-plugin-react-hooks', version: '5.1.0' },
  { name: 'eslint-plugin-jsx-a11y', version: '6.10.2' },
];
const sameRepoConfig = {
  snapshot: { baseRepositoryId: '100', headRepositoryId: '100' },
  repositoryConfigRef: 'eslint-config-main-v1',
  platformConfigRef: 'platform-frontend-v1',
};
const forkConfig = {
  snapshot: { baseRepositoryId: '100', headRepositoryId: '200' },
  repositoryConfigRef: 'untrusted-fork-config',
  platformConfigRef: 'platform-frontend-v1',
};
const platformBaseConfig = {
  snapshot: { baseRepositoryId: '100', headRepositoryId: '100' },
  platformConfigRef: 'platform-frontend-v1',
};

interface MsgSpec {
  ruleId: string | null;
  line: number;
  severity?: 1 | 2;
  message?: string;
  fatal?: boolean;
}

function reportBytes(files: Array<{ filePath: string; messages: MsgSpec[] }>): Uint8Array {
  const doc = files.map((file) => ({
    filePath: file.filePath,
    messages: file.messages.map((m) => ({
      ruleId: m.ruleId,
      line: m.line,
      severity: m.severity ?? 2,
      message: m.message ?? 'SENSITIVE_PROSE_SHOULD_NOT_APPEAR',
      ...(m.fatal ? { fatal: true } : {}),
    })),
    errorCount: file.messages.filter((m) => (m.severity ?? 2) === 2).length,
    warningCount: file.messages.filter((m) => m.severity === 1).length,
    fatalErrorCount: file.messages.filter((m) => m.fatal).length,
  }));
  return Buffer.from(JSON.stringify(doc));
}

function makeSnapshot(
  files: Array<{ filePath: string; messages: MsgSpec[] }>,
  identities: FrameworkLintOccurrenceIdentity[],
  overrides: Partial<FrameworkLintSnapshot> = {},
): FrameworkLintSnapshot {
  return {
    report: reportBytes(files),
    provenance,
    origin: 'executed',
    ruleIds: defaultRules,
    plugins: defaultPlugins,
    configSelection: sameRepoConfig,
    occurrenceIdentities: identities,
    complete: true,
    ...overrides,
  };
}

describe('compareFrameworkLintSnapshots', () => {
  it('treats moved files and shifted lines with matching stable identities as existing', () => {
    const base = makeSnapshot(
      [
        {
          filePath: 'src/old/Component.tsx',
          messages: [{ ruleId: 'react-hooks/exhaustive-deps', line: 10, severity: 1 }],
        },
      ],
      [
        {
          id: 'occ-1',
          path: 'src/old/Component.tsx',
          ruleId: 'react-hooks/exhaustive-deps',
          indexInFile: 0,
        },
      ],
    );
    const head = makeSnapshot(
      [
        {
          filePath: 'src/new/Component.tsx',
          messages: [{ ruleId: 'react-hooks/exhaustive-deps', line: 42, severity: 1 }],
        },
      ],
      [
        {
          id: 'occ-1',
          path: 'src/new/Component.tsx',
          ruleId: 'react-hooks/exhaustive-deps',
          indexInFile: 0,
        },
      ],
    );

    const result = compareFrameworkLintSnapshots({
      base,
      head,
      changedFiles: [{ path: 'src/new/Component.tsx', lines: [{ start: 40, end: 45 }] }],
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.provenance).toMatchObject({
      comparatorVersion: FRAMEWORK_LINT_REGRESSIONS_VERSION,
      toolName: 'eslint',
      toolVersion: '9.18.0',
      tier: 0,
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      configSource: 'repository',
      configurationRef: 'eslint-config-main-v1',
    });
    expect(result.completeness.absenceClaimAllowed).toBe(true);
    expect(result.newDiagnostics).toEqual([]);
    expect(result.escalations).toEqual([]);
    expect(result.indeterminate).toEqual([]);
    expect(result.existing).toEqual([
      {
        id: 'occ-1',
        ruleId: 'react-hooks/exhaustive-deps',
        path: 'src/new/Component.tsx',
        startLine: 42,
        endLine: 42,
        change: 'changed_line',
        severity: 'medium',
        previousSeverity: 'medium',
        classification: 'existing',
        source: 'static_tool',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('SENSITIVE_PROSE_SHOULD_NOT_APPEAR');
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.existing)).toBe(true);
  });

  it('distinguishes repeated rule IDs in one file, new diagnostics, and escalations', () => {
    const base = makeSnapshot(
      [
        {
          filePath: 'src/Page.tsx',
          messages: [
            {
              ruleId: 'react-hooks/exhaustive-deps',
              line: 10,
              severity: 1,
              message: 'base secret 1',
            },
            {
              ruleId: 'react-hooks/exhaustive-deps',
              line: 20,
              severity: 2,
              message: 'base secret 2',
            },
          ],
        },
      ],
      [
        {
          id: 'hook-a',
          path: 'src/Page.tsx',
          ruleId: 'react-hooks/exhaustive-deps',
          indexInFile: 0,
        },
        {
          id: 'hook-b',
          path: 'src/Page.tsx',
          ruleId: 'react-hooks/exhaustive-deps',
          indexInFile: 1,
        },
      ],
    );
    const head = makeSnapshot(
      [
        {
          filePath: 'src/Page.tsx',
          messages: [
            {
              ruleId: 'react-hooks/exhaustive-deps',
              line: 12,
              severity: 2,
              message: 'head secret 1',
            },
            {
              ruleId: 'react-hooks/exhaustive-deps',
              line: 25,
              severity: 2,
              message: 'head secret 2',
            },
            {
              ruleId: 'react-hooks/exhaustive-deps',
              line: 35,
              severity: 1,
              message: 'head secret 3',
            },
          ],
        },
      ],
      [
        {
          id: 'hook-a',
          path: 'src/Page.tsx',
          ruleId: 'react-hooks/exhaustive-deps',
          indexInFile: 0,
        },
        {
          id: 'hook-b',
          path: 'src/Page.tsx',
          ruleId: 'react-hooks/exhaustive-deps',
          indexInFile: 1,
        },
        {
          id: 'hook-c',
          path: 'src/Page.tsx',
          ruleId: 'react-hooks/exhaustive-deps',
          indexInFile: 2,
        },
      ],
    );

    const result = compareFrameworkLintSnapshots({
      base,
      head,
      changedFiles: [
        {
          path: 'src/Page.tsx',
          lines: [
            { start: 12, end: 12 },
            { start: 35, end: 35 },
          ],
        },
      ],
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(
      result.escalations.map((e) => [e.id, e.previousSeverity, e.severity, e.startLine, e.change]),
    ).toEqual([['hook-a', 'medium', 'high', 12, 'changed_line']]);
    expect(result.existing.map((e) => [e.id, e.severity, e.startLine, e.change])).toEqual([
      ['hook-b', 'high', 25, 'changed_file'],
    ]);
    expect(result.newDiagnostics.map((e) => [e.id, e.severity, e.startLine, e.change])).toEqual([
      ['hook-c', 'medium', 35, 'changed_line'],
    ]);
    expect(result.indeterminate).toEqual([]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('base secret');
    expect(serialized).not.toContain('head secret');
  });

  it('enforces platform configuration on forks and rejects mismatched config sources', () => {
    const base = makeSnapshot([{ filePath: 'src/a.tsx', messages: [] }], [], {
      configSelection: platformBaseConfig,
    });
    const head = makeSnapshot(
      [{ filePath: 'src/a.tsx', messages: [{ ruleId: 'jsx-a11y/alt-text', line: 5 }] }],
      [{ id: 'alt-1', path: 'src/a.tsx', ruleId: 'jsx-a11y/alt-text', indexInFile: 0 }],
      { configSelection: forkConfig },
    );

    const ok = compareFrameworkLintSnapshots({
      base,
      head,
      changedFiles: [{ path: 'src/a.tsx', lines: [{ start: 5, end: 5 }] }],
    });
    expect(ok.status).toBe('compared');
    if (ok.status === 'compared') {
      expect(ok.provenance.configSource).toBe('platform');
      expect(ok.provenance.configurationRef).toBe('platform-frontend-v1');
      expect(ok.newDiagnostics.map((d) => d.id)).toEqual(['alt-1']);
    }

    const mismatch = compareFrameworkLintSnapshots({
      base: makeSnapshot([{ filePath: 'src/a.tsx', messages: [] }], [], {
        configSelection: sameRepoConfig,
      }),
      head,
      changedFiles: [],
    });
    expect(mismatch).toEqual({ status: 'incomparable', reason: 'config_source_mismatch' });

    const missingPlatform = compareFrameworkLintSnapshots({
      base,
      head: makeSnapshot([], [], {
        configSelection: {
          snapshot: { baseRepositoryId: '100', headRepositoryId: '200' },
          repositoryConfigRef: 'untrusted-fork-config',
        },
      }),
      changedFiles: [],
    });
    expect(missingPlatform).toEqual({
      status: 'incomparable',
      reason: 'config_unavailable',
      configReason: 'platform_config_unavailable',
    });
  });

  it('rejects changed plugin versions, tool versions, origins, and rule selections', () => {
    const base = makeSnapshot([{ filePath: 'src/a.tsx', messages: [] }], []);

    expect(
      compareFrameworkLintSnapshots({
        base,
        head: makeSnapshot([{ filePath: 'src/a.tsx', messages: [] }], [], {
          plugins: [
            { name: 'eslint-plugin-react-hooks', version: '5.2.0' },
            { name: 'eslint-plugin-jsx-a11y', version: '6.10.2' },
          ],
        }),
        changedFiles: [],
      }),
    ).toEqual({ status: 'incomparable', reason: 'plugin_mismatch' });

    expect(
      compareFrameworkLintSnapshots({
        base,
        head: makeSnapshot([{ filePath: 'src/a.tsx', messages: [] }], [], {
          provenance: { ...provenance, toolVersion: '9.19.0' },
        }),
        changedFiles: [],
      }),
    ).toEqual({ status: 'incomparable', reason: 'tool_version_mismatch' });

    expect(
      compareFrameworkLintSnapshots({
        base,
        head: makeSnapshot([{ filePath: 'src/a.tsx', messages: [] }], [], {
          origin: 'caller_claimed',
        }),
        changedFiles: [],
      }),
    ).toEqual({ status: 'incomparable', reason: 'origin_mismatch' });

    expect(
      compareFrameworkLintSnapshots({
        base,
        head: makeSnapshot([{ filePath: 'src/a.tsx', messages: [] }], [], {
          ruleIds: ['react-hooks/exhaustive-deps'],
        }),
        changedFiles: [],
      }),
    ).toEqual({ status: 'incomparable', reason: 'rule_selection_mismatch' });
  });

  it('marks unmatched head diagnostics as indeterminate when base output is partial or has parse errors', () => {
    const partialBase = makeSnapshot(
      [
        {
          filePath: 'src/a.tsx',
          messages: [{ ruleId: 'react-hooks/exhaustive-deps', line: 3, severity: 1 }],
        },
      ],
      [
        {
          id: 'existing-1',
          path: 'src/a.tsx',
          ruleId: 'react-hooks/exhaustive-deps',
          indexInFile: 0,
        },
      ],
      { complete: false },
    );
    const head = makeSnapshot(
      [
        {
          filePath: 'src/a.tsx',
          messages: [
            { ruleId: 'react-hooks/exhaustive-deps', line: 3, severity: 2 },
            { ruleId: 'jsx-a11y/alt-text', line: 9, severity: 2 },
          ],
        },
      ],
      [
        {
          id: 'existing-1',
          path: 'src/a.tsx',
          ruleId: 'react-hooks/exhaustive-deps',
          indexInFile: 0,
        },
        { id: 'maybe-new', path: 'src/a.tsx', ruleId: 'jsx-a11y/alt-text', indexInFile: 0 },
      ],
    );

    const partialResult = compareFrameworkLintSnapshots({
      base: partialBase,
      head,
      changedFiles: [{ path: 'src/a.tsx', lines: [{ start: 9, end: 9 }] }],
    });
    expect(partialResult.status).toBe('compared');
    if (partialResult.status !== 'compared') return;
    expect(partialResult.completeness).toEqual({
      base: false,
      head: true,
      baseParseErrorCount: 0,
      headParseErrorCount: 0,
      partial: true,
      absenceClaimAllowed: false,
    });
    expect(partialResult.escalations.map((e) => e.id)).toEqual(['existing-1']);
    expect(partialResult.newDiagnostics).toEqual([]);
    expect(partialResult.indeterminate.map((e) => e.id)).toEqual(['maybe-new']);

    const parseErrorBase = makeSnapshot(
      [
        {
          filePath: 'src/broken.tsx',
          messages: [{ ruleId: null, line: 1, fatal: true, message: 'PARSE_ERROR_SECRET' }],
        },
      ],
      [],
      { complete: true },
    );
    const parseErrResult = compareFrameworkLintSnapshots({
      base: parseErrorBase,
      head,
      changedFiles: [],
    });
    expect(parseErrResult.status).toBe('compared');
    if (parseErrResult.status !== 'compared') return;
    expect(parseErrResult.completeness.baseParseErrorCount).toBe(1);
    expect(parseErrResult.completeness.partial).toBe(true);
    expect(parseErrResult.completeness.absenceClaimAllowed).toBe(false);
    expect(parseErrResult.newDiagnostics).toEqual([]);
    expect(parseErrResult.indeterminate).toHaveLength(2);
    expect(JSON.stringify(parseErrResult)).not.toContain('PARSE_ERROR_SECRET');
  });

  it('rejects ambiguous, duplicate, missing, or mismatched-rule occurrence identities', () => {
    const file = [
      {
        filePath: 'src/a.tsx',
        messages: [
          { ruleId: 'react-hooks/exhaustive-deps', line: 1 },
          { ruleId: 'react-hooks/exhaustive-deps', line: 5 },
        ],
      },
    ];
    const cleanHead = makeSnapshot(file, [
      { id: 'id-0', path: 'src/a.tsx', ruleId: 'react-hooks/exhaustive-deps', indexInFile: 0 },
      { id: 'id-1', path: 'src/a.tsx', ruleId: 'react-hooks/exhaustive-deps', indexInFile: 1 },
    ]);

    // Duplicate stable ID
    expect(
      compareFrameworkLintSnapshots({
        base: makeSnapshot(file, [
          { id: 'dup', path: 'src/a.tsx', ruleId: 'react-hooks/exhaustive-deps', indexInFile: 0 },
          { id: 'dup', path: 'src/a.tsx', ruleId: 'react-hooks/exhaustive-deps', indexInFile: 1 },
        ]),
        head: cleanHead,
        changedFiles: [],
      }),
    ).toEqual({ status: 'incomparable', reason: 'ambiguous_identity' });

    // Duplicate slot binding
    expect(
      compareFrameworkLintSnapshots({
        base: makeSnapshot(file, [
          { id: 'a', path: 'src/a.tsx', ruleId: 'react-hooks/exhaustive-deps', indexInFile: 0 },
          { id: 'b', path: 'src/a.tsx', ruleId: 'react-hooks/exhaustive-deps', indexInFile: 0 },
        ]),
        head: cleanHead,
        changedFiles: [],
      }),
    ).toEqual({ status: 'incomparable', reason: 'ambiguous_identity' });

    // Missing identity for second diagnostic
    expect(
      compareFrameworkLintSnapshots({
        base: makeSnapshot(file, [
          { id: 'id-0', path: 'src/a.tsx', ruleId: 'react-hooks/exhaustive-deps', indexInFile: 0 },
        ]),
        head: cleanHead,
        changedFiles: [],
      }),
    ).toEqual({ status: 'incomparable', reason: 'ambiguous_identity' });

    // Same stable ID reused for a different rule across snapshots
    expect(
      compareFrameworkLintSnapshots({
        base: makeSnapshot(
          [{ filePath: 'src/a.tsx', messages: [{ ruleId: 'jsx-a11y/alt-text', line: 1 }] }],
          [{ id: 'id-0', path: 'src/a.tsx', ruleId: 'jsx-a11y/alt-text', indexInFile: 0 }],
        ),
        head: cleanHead,
        changedFiles: [],
      }),
    ).toEqual({ status: 'incomparable', reason: 'ambiguous_identity' });
  });

  it('preserves model_inferred attribution when origin is not executed', () => {
    const base = makeSnapshot([], [], { origin: 'model_inferred' });
    const head = makeSnapshot(
      [{ filePath: 'src/a.tsx', messages: [{ ruleId: 'jsx-a11y/alt-text', line: 2 }] }],
      [{ id: 'alt-1', path: 'src/a.tsx', ruleId: 'jsx-a11y/alt-text', indexInFile: 0 }],
      { origin: 'model_inferred' },
    );

    const result = compareFrameworkLintSnapshots({ base, head, changedFiles: [] });
    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.provenance.source).toBe('model');
    expect(result.provenance.evidenceLevel).toBe('model_inferred');
    expect(result.newDiagnostics[0]).toMatchObject({
      source: 'model',
      evidenceLevel: 'model_inferred',
    });
  });

  it('keeps plugin ordering irrelevant when versions match', () => {
    const base = makeSnapshot([], [], { plugins: [...defaultPlugins] });
    const head = makeSnapshot([], [], { plugins: [...defaultPlugins].reverse() });
    const result = compareFrameworkLintSnapshots({ base, head, changedFiles: [] });
    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.provenance.plugins).toEqual([
      { name: 'eslint-plugin-jsx-a11y', version: '6.10.2' },
      { name: 'eslint-plugin-react-hooks', version: '5.1.0' },
    ]);
  });

  it('rejects malformed plugin pins and sparse identity arrays', () => {
    expect(() =>
      compareFrameworkLintSnapshots({
        base: makeSnapshot([], [], {
          plugins: [{ name: 'eslint-plugin-react-hooks', version: '' }],
        }),
        head: makeSnapshot([], []),
        changedFiles: [],
      }),
    ).toThrow('invalid_input');

    const sparse: FrameworkLintOccurrenceIdentity[] = [];
    sparse[1] = {
      id: 'id-1',
      path: 'src/a.tsx',
      ruleId: 'jsx-a11y/alt-text',
      indexInFile: 0,
    };
    expect(() =>
      compareFrameworkLintSnapshots({
        base: makeSnapshot([], sparse),
        head: makeSnapshot([], []),
        changedFiles: [],
      }),
    ).toThrow('invalid_input');
  });
});
