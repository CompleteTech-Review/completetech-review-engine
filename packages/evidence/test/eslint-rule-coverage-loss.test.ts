import { describe, expect, it } from 'vitest';
import {
  detectEslintRuleCoverageLoss,
  ESLINT_RULE_COVERAGE_LOSS_VERSION,
  type EslintFileCorrespondence,
  type EslintFileRuleInventory,
  type EslintRuleInventorySnapshot,
} from '../src/eslint-rule-coverage-loss.js';
import { NormalizationError } from '../src/sarif.js';

const beforeScope = { installationId: 10, repositoryId: 20, headSha: 'a'.repeat(40) };
const afterScope = { installationId: 10, repositoryId: 20, headSha: 'b'.repeat(40) };

const snapshot = (
  side: 'before' | 'after',
  files: readonly EslintFileRuleInventory[],
  overrides: Partial<EslintRuleInventorySnapshot> = {},
): EslintRuleInventorySnapshot => ({
  owner: 'platform',
  scope: side === 'before' ? beforeScope : afterScope,
  toolVersion: '9.18.0',
  files,
  ...overrides,
});

const fileEntry = (
  path: string,
  rules: EslintFileRuleInventory['rules'],
  overrides: Partial<EslintFileRuleInventory> = {},
): EslintFileRuleInventory => ({
  path,
  runState: 'checked',
  rules,
  diagnosticCount: 0,
  ...overrides,
});

describe('detectEslintRuleCoverageLoss', () => {
  it('separates an enabled rule becoming off from remaining enabled at warning level', () => {
    const correspondences: EslintFileCorrespondence[] = [
      { fileId: 'f-off', beforePath: 'src/a.ts', afterPath: 'src/a.ts' },
      { fileId: 'f-warn', beforePath: 'src/b.ts', afterPath: 'src/b.ts' },
      { fileId: 'f-stay-warn', beforePath: 'src/c.ts', afterPath: 'src/c.ts' },
    ];
    const result = detectEslintRuleCoverageLoss({
      before: snapshot('before', [
        fileEntry('src/a.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
        fileEntry('src/b.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
        fileEntry('src/c.ts', [{ ruleId: 'no-eval', severity: 'warn' }]),
      ]),
      after: snapshot('after', [
        fileEntry('src/a.ts', [{ ruleId: 'no-eval', severity: 'off' }]),
        fileEntry('src/b.ts', [{ ruleId: 'no-eval', severity: 'warn' }]),
        fileEntry('src/c.ts', [{ ruleId: 'no-eval', severity: 'warn' }]),
      ]),
      correspondences,
      requiredRuleIds: ['no-eval'],
    });

    expect(result.validatorVersion).toBe(ESLINT_RULE_COVERAGE_LOSS_VERSION);
    expect(result.source).toBe('static_tool');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.tier).toBe(0);
    expect(result.tool).toEqual({ name: 'eslint', version: '9.18.0' });
    expect(result.complete).toBe(true);
    expect(result.summary).toMatchObject({
      filesCompared: 3,
      requiredRuleCount: 1,
      coverageLostCount: 1,
      warningLevelRetainedCount: 2,
      enabledCount: 0,
    });

    const byId = new Map(result.transitions.map((t) => [t.fileId, t]));
    expect(byId.get('f-off')).toMatchObject({
      beforeState: 'error',
      afterState: 'off',
      status: 'coverage_lost',
      coverageLost: true,
      wasPreviouslyChecked: true,
      downgradedToWarn: false,
    });
    expect(byId.get('f-warn')).toMatchObject({
      beforeState: 'error',
      afterState: 'warn',
      status: 'warning_level_retained',
      coverageLost: false,
      wasPreviouslyChecked: true,
      downgradedToWarn: true,
    });
    expect(byId.get('f-stay-warn')).toMatchObject({
      beforeState: 'warn',
      afterState: 'warn',
      status: 'warning_level_retained',
      coverageLost: false,
      wasPreviouslyChecked: true,
      downgradedToWarn: false,
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.transitions)).toBe(true);
  });

  it('detects a shared rule disabled in one override only', () => {
    const result = detectEslintRuleCoverageLoss({
      before: snapshot('before', [
        fileEntry('src/core/service.ts', [{ ruleId: 'eqeqeq', severity: 'error' }]),
        fileEntry('src/legacy/adapter.ts', [{ ruleId: 'eqeqeq', severity: 'error' }]),
      ]),
      after: snapshot('after', [
        fileEntry('src/core/service.ts', [{ ruleId: 'eqeqeq', severity: 'error' }]),
        fileEntry('src/legacy/adapter.ts', [{ ruleId: 'eqeqeq', severity: 'off' }]),
      ]),
      correspondences: [
        { fileId: 'core', beforePath: 'src/core/service.ts', afterPath: 'src/core/service.ts' },
        {
          fileId: 'legacy',
          beforePath: 'src/legacy/adapter.ts',
          afterPath: 'src/legacy/adapter.ts',
        },
      ],
      requiredRuleIds: ['eqeqeq'],
    });

    expect(result.complete).toBe(true);
    expect(result.summary.enabledCount).toBe(1);
    expect(result.summary.coverageLostCount).toBe(1);
    expect(result.transitions.find((t) => t.fileId === 'core')?.status).toBe('enabled');
    expect(result.transitions.find((t) => t.fileId === 'legacy')?.status).toBe('coverage_lost');
  });

  it('tracks coverage across a moved file using explicit correspondence', () => {
    const result = detectEslintRuleCoverageLoss({
      before: snapshot('before', [
        fileEntry('src/old/handler.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
      ]),
      after: snapshot('after', [
        fileEntry('src/new/handler.ts', [{ ruleId: 'no-eval', severity: 'off' }]),
      ]),
      correspondences: [
        { fileId: 'handler-1', beforePath: 'src/old/handler.ts', afterPath: 'src/new/handler.ts' },
      ],
      requiredRuleIds: ['no-eval'],
    });

    expect(result.complete).toBe(true);
    expect(result.transitions).toEqual([
      {
        fileId: 'handler-1',
        beforePath: 'src/old/handler.ts',
        afterPath: 'src/new/handler.ts',
        ruleId: 'no-eval',
        beforeState: 'error',
        afterState: 'off',
        status: 'coverage_lost',
        coverageLost: true,
        wasPreviouslyChecked: true,
        downgradedToWarn: false,
        afterDiagnosticCount: 0,
      },
    ]);
  });

  it('distinguishes ignored files, incomplete inventories, and absent runs from zero diagnostics', () => {
    const result = detectEslintRuleCoverageLoss({
      before: snapshot('before', [
        fileEntry('src/clean.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
        fileEntry('src/ignored.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
        fileEntry('src/incomplete.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
        fileEntry('src/missing-rule.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
        fileEntry('src/absent.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
        fileEntry('src/omitted.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
      ]),
      after: snapshot('after', [
        fileEntry('src/clean.ts', [{ ruleId: 'no-eval', severity: 'error' }], {
          diagnosticCount: 0,
        }),
        fileEntry('src/ignored.ts', [], { runState: 'ignored', diagnosticCount: 0 }),
        fileEntry('src/incomplete.ts', [{ ruleId: 'no-eval', severity: 'error' }], {
          runState: 'incomplete',
          diagnosticCount: 0,
        }),
        fileEntry('src/missing-rule.ts', [], { runState: 'checked', diagnosticCount: 0 }),
        fileEntry('src/absent.ts', [], { runState: 'absent', diagnosticCount: 0 }),
      ]),
      correspondences: [
        { fileId: 'f-clean', beforePath: 'src/clean.ts', afterPath: 'src/clean.ts' },
        { fileId: 'f-ignored', beforePath: 'src/ignored.ts', afterPath: 'src/ignored.ts' },
        {
          fileId: 'f-incomplete',
          beforePath: 'src/incomplete.ts',
          afterPath: 'src/incomplete.ts',
        },
        {
          fileId: 'f-missing-rule',
          beforePath: 'src/missing-rule.ts',
          afterPath: 'src/missing-rule.ts',
        },
        { fileId: 'f-absent', beforePath: 'src/absent.ts', afterPath: 'src/absent.ts' },
        { fileId: 'f-omitted', beforePath: 'src/omitted.ts', afterPath: 'src/omitted.ts' },
      ],
      requiredRuleIds: ['no-eval'],
    });

    expect(result.complete).toBe(false);
    const byId = new Map(result.transitions.map((t) => [t.fileId, t]));

    expect(byId.get('f-clean')).toMatchObject({
      status: 'enabled',
      coverageLost: false,
      afterDiagnosticCount: 0,
    });
    expect(byId.get('f-ignored')).toMatchObject({
      status: 'file_ignored',
      coverageLost: false,
      wasPreviouslyChecked: true,
      afterDiagnosticCount: null,
    });
    expect(byId.get('f-incomplete')).toMatchObject({
      status: 'incomplete_inventory',
      coverageLost: false,
      wasPreviouslyChecked: true,
      afterDiagnosticCount: null,
    });
    expect(byId.get('f-missing-rule')).toMatchObject({
      status: 'incomplete_inventory',
      coverageLost: false,
      wasPreviouslyChecked: true,
      afterDiagnosticCount: 0,
    });
    expect(byId.get('f-absent')).toMatchObject({
      status: 'run_absent',
      coverageLost: false,
      wasPreviouslyChecked: true,
      afterDiagnosticCount: null,
    });
    expect(byId.get('f-omitted')).toMatchObject({
      status: 'run_absent',
      coverageLost: false,
      wasPreviouslyChecked: true,
      afterDiagnosticCount: null,
    });
    expect(result.summary).toMatchObject({
      enabledCount: 1,
      fileIgnoredCount: 1,
      incompleteInventoryCount: 2,
      runAbsentCount: 2,
      coverageLostCount: 0,
    });
  });

  it('reports restored coverage and keeps plugin namespaces distinct', () => {
    const rules = ['no-unused-vars', '@typescript-eslint/no-unused-vars', 'sonarjs/no-unused-vars'];
    const result = detectEslintRuleCoverageLoss({
      before: snapshot('before', [
        fileEntry('src/mod.ts', [
          { ruleId: 'no-unused-vars', severity: 'off' },
          { ruleId: '@typescript-eslint/no-unused-vars', severity: 'error' },
          { ruleId: 'sonarjs/no-unused-vars', severity: 'error' },
        ]),
        fileEntry('src/back.ts', [], { runState: 'ignored' }),
      ]),
      after: snapshot('after', [
        fileEntry('src/mod.ts', [
          { ruleId: 'no-unused-vars', severity: 'error' },
          { ruleId: '@typescript-eslint/no-unused-vars', severity: 'off' },
          { ruleId: 'sonarjs/no-unused-vars', severity: 'error' },
        ]),
        fileEntry('src/back.ts', [
          { ruleId: 'no-unused-vars', severity: 'error' },
          { ruleId: '@typescript-eslint/no-unused-vars', severity: 'warn' },
          { ruleId: 'sonarjs/no-unused-vars', severity: 'error' },
        ]),
      ]),
      correspondences: [
        { fileId: 'mod', beforePath: 'src/mod.ts', afterPath: 'src/mod.ts' },
        { fileId: 'back', beforePath: 'src/back.ts', afterPath: 'src/back.ts' },
      ],
      requiredRuleIds: rules,
    });

    expect(result.complete).toBe(true);
    const mod = new Map(
      result.transitions.filter((t) => t.fileId === 'mod').map((t) => [t.ruleId, t.status]),
    );
    expect(mod.get('no-unused-vars')).toBe('coverage_restored');
    expect(mod.get('@typescript-eslint/no-unused-vars')).toBe('coverage_lost');
    expect(mod.get('sonarjs/no-unused-vars')).toBe('enabled');

    const back = result.transitions.filter((t) => t.fileId === 'back');
    expect(back.every((t) => t.status === 'coverage_restored')).toBe(true);
  });

  it('produces identical output regardless of input ordering', () => {
    const first = detectEslintRuleCoverageLoss({
      before: snapshot('before', [
        fileEntry('src/b.ts', [
          { ruleId: 'sonarjs/cognitive-complexity', severity: 'error' },
          { ruleId: 'eqeqeq', severity: 'error' },
        ]),
        fileEntry('src/a.ts', [
          { ruleId: 'eqeqeq', severity: 'error' },
          { ruleId: 'sonarjs/cognitive-complexity', severity: 'warn' },
        ]),
      ]),
      after: snapshot('after', [
        fileEntry('src/b.ts', [
          { ruleId: 'eqeqeq', severity: 'off' },
          { ruleId: 'sonarjs/cognitive-complexity', severity: 'error' },
        ]),
        fileEntry('src/a.ts', [
          { ruleId: 'sonarjs/cognitive-complexity', severity: 'warn' },
          { ruleId: 'eqeqeq', severity: 'error' },
        ]),
      ]),
      correspondences: [
        { fileId: 'z-file', beforePath: 'src/b.ts', afterPath: 'src/b.ts' },
        { fileId: 'a-file', beforePath: 'src/a.ts', afterPath: 'src/a.ts' },
      ],
      requiredRuleIds: ['sonarjs/cognitive-complexity', 'eqeqeq'],
    });

    const second = detectEslintRuleCoverageLoss({
      before: snapshot('before', [
        fileEntry('src/a.ts', [
          { ruleId: 'sonarjs/cognitive-complexity', severity: 'warn' },
          { ruleId: 'eqeqeq', severity: 'error' },
        ]),
        fileEntry('src/b.ts', [
          { ruleId: 'eqeqeq', severity: 'error' },
          { ruleId: 'sonarjs/cognitive-complexity', severity: 'error' },
        ]),
      ]),
      after: snapshot('after', [
        fileEntry('src/a.ts', [
          { ruleId: 'eqeqeq', severity: 'error' },
          { ruleId: 'sonarjs/cognitive-complexity', severity: 'warn' },
        ]),
        fileEntry('src/b.ts', [
          { ruleId: 'sonarjs/cognitive-complexity', severity: 'error' },
          { ruleId: 'eqeqeq', severity: 'off' },
        ]),
      ]),
      correspondences: [
        { fileId: 'a-file', beforePath: 'src/a.ts', afterPath: 'src/a.ts' },
        { fileId: 'z-file', beforePath: 'src/b.ts', afterPath: 'src/b.ts' },
      ],
      requiredRuleIds: ['eqeqeq', 'sonarjs/cognitive-complexity'],
    });

    expect(second).toEqual(first);
  });

  it('surfaces ambiguous file and rule identities without silently picking one', () => {
    const result = detectEslintRuleCoverageLoss({
      before: snapshot('before', [
        fileEntry('src/dup-file.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
        fileEntry('src/dup-rule.ts', [
          { ruleId: 'no-eval', severity: 'error' },
          { ruleId: 'no-eval', severity: 'off' },
        ]),
      ]),
      after: snapshot('after', [
        fileEntry('src/dup-file.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
        fileEntry('src/dup-file.ts', [{ ruleId: 'no-eval', severity: 'off' }]),
        fileEntry('src/dup-rule.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
      ]),
      correspondences: [
        { fileId: 'f-dup-file', beforePath: 'src/dup-file.ts', afterPath: 'src/dup-file.ts' },
        { fileId: 'f-dup-rule', beforePath: 'src/dup-rule.ts', afterPath: 'src/dup-rule.ts' },
      ],
      requiredRuleIds: ['no-eval'],
    });

    expect(result.complete).toBe(false);
    expect(result.summary.ambiguousIdentityCount).toBe(2);
    expect(result.transitions.every((t) => t.status === 'ambiguous_identity')).toBe(true);
    expect(result.issues).toEqual([
      {
        code: 'ambiguous_file',
        side: 'after',
        fileId: 'f-dup-file',
        path: 'src/dup-file.ts',
        ruleId: null,
      },
      {
        code: 'ambiguous_rule',
        side: 'before',
        fileId: 'f-dup-rule',
        path: 'src/dup-rule.ts',
        ruleId: 'no-eval',
      },
    ]);
  });

  it('rejects ambiguous correspondence mappings, non-platform ownership, and scope mismatches', () => {
    const base = {
      before: snapshot('before', [
        fileEntry('src/a.ts', [{ ruleId: 'no-eval', severity: 'error' }]),
      ]),
      after: snapshot('after', [fileEntry('src/a.ts', [{ ruleId: 'no-eval', severity: 'error' }])]),
      correspondences: [{ fileId: 'f1', beforePath: 'src/a.ts', afterPath: 'src/a.ts' }],
      requiredRuleIds: ['no-eval'],
    };

    expect(() =>
      detectEslintRuleCoverageLoss({
        ...base,
        correspondences: [
          { fileId: 'f1', beforePath: 'src/a.ts', afterPath: 'src/a.ts' },
          { fileId: 'f1', beforePath: 'src/b.ts', afterPath: 'src/b.ts' },
        ],
      }),
    ).toThrow(new NormalizationError('invalid_input'));

    expect(() =>
      detectEslintRuleCoverageLoss({
        ...base,
        correspondences: [
          { fileId: 'f1', beforePath: 'src/a.ts', afterPath: 'src/a.ts' },
          { fileId: 'f2', beforePath: 'src/a.ts', afterPath: 'src/b.ts' },
        ],
      }),
    ).toThrow(new NormalizationError('invalid_input'));

    expect(() =>
      detectEslintRuleCoverageLoss({
        ...base,
        correspondences: [
          { fileId: 'f1', beforePath: 'src/a.ts', afterPath: 'src/a.ts' },
          { fileId: 'f2', beforePath: 'src/b.ts', afterPath: 'src/a.ts' },
        ],
      }),
    ).toThrow(new NormalizationError('invalid_input'));

    expect(() =>
      detectEslintRuleCoverageLoss({
        ...base,
        before: { ...base.before, owner: 'repo' as 'platform' },
      }),
    ).toThrow(new NormalizationError('invalid_provenance'));

    expect(() =>
      detectEslintRuleCoverageLoss({
        ...base,
        after: { ...base.after, scope: { ...afterScope, repositoryId: 999 } },
      }),
    ).toThrow(new NormalizationError('invalid_provenance'));
  });

  it('enforces bounded input size limits', () => {
    const emptyBefore = snapshot('before', []);
    const emptyAfter = snapshot('after', []);

    expect(() =>
      detectEslintRuleCoverageLoss({
        before: emptyBefore,
        after: emptyAfter,
        correspondences: Array.from({ length: 101 }, (_, i) => ({
          fileId: `f-${i}`,
          beforePath: `src/f${i}.ts`,
          afterPath: `src/f${i}.ts`,
        })),
        requiredRuleIds: ['no-eval'],
      }),
    ).toThrow(new NormalizationError('size_limit'));

    expect(() =>
      detectEslintRuleCoverageLoss({
        before: emptyBefore,
        after: emptyAfter,
        correspondences: [],
        requiredRuleIds: Array.from({ length: 101 }, (_, i) => `rule-${i}`),
      }),
    ).toThrow(new NormalizationError('size_limit'));

    expect(() =>
      detectEslintRuleCoverageLoss({
        before: snapshot(
          'before',
          Array.from({ length: 201 }, (_, i) => fileEntry(`src/f${i}.ts`, [])),
        ),
        after: emptyAfter,
        correspondences: [],
        requiredRuleIds: [],
      }),
    ).toThrow(new NormalizationError('size_limit'));

    expect(() =>
      detectEslintRuleCoverageLoss({
        before: snapshot('before', [
          fileEntry(
            'src/a.ts',
            Array.from({ length: 201 }, (_, i) => ({
              ruleId: `rule-${i}`,
              severity: 'error' as const,
            })),
          ),
        ]),
        after: emptyAfter,
        correspondences: [{ fileId: 'f-1', beforePath: 'src/a.ts', afterPath: 'src/a.ts' }],
        requiredRuleIds: ['rule-0'],
      }),
    ).toThrow(new NormalizationError('size_limit'));
  });
});
