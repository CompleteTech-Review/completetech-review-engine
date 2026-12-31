import { describe, expect, it } from 'vitest';
import {
  compareFrameworkRuleOptionDrift,
  FRAMEWORK_RULE_OPTION_DRIFT_LIMITS,
  type FrameworkRuleConfigSnapshot,
  type FrameworkRuleOptionDriftInput,
} from '../src/framework-rule-option-drift.js';
import type { FrameworkRuleSetInventoryEntry } from '../src/framework-rule-selection.js';

const platformInventoryV1: FrameworkRuleSetInventoryEntry = {
  source: 'platform',
  configurationRef: 'platform-v1',
  ruleIds: ['react-hooks/exhaustive-deps', 'vue/multi-word-component-names', 'react/jsx-key'],
};

const platformInventoryV2: FrameworkRuleSetInventoryEntry = {
  source: 'platform',
  configurationRef: 'platform-v2',
  ruleIds: ['react-hooks/exhaustive-deps', 'vue/multi-word-component-names', 'react/jsx-key'],
};

const repositoryInventoryV1: FrameworkRuleSetInventoryEntry = {
  source: 'repository',
  configurationRef: 'repo-v1',
  ruleIds: ['custom/repo-only'],
};

const sameRepoSelection = (ref: string, inventory: readonly FrameworkRuleSetInventoryEntry[]) => ({
  selection: {
    snapshot: { baseRepositoryId: '42', headRepositoryId: '42' },
    repositoryConfigRef: ref,
    platformConfigRef: ref,
  },
  inventory,
  execution: { source: 'repository' as const, configurationRef: ref },
});

const forkSelection = (
  platformConfigRef: string,
  inventory: readonly FrameworkRuleSetInventoryEntry[],
  repositoryConfigRef = 'repo-v1',
) => ({
  selection: {
    snapshot: { baseRepositoryId: '42', headRepositoryId: '43' },
    repositoryConfigRef,
    platformConfigRef,
  },
  inventory,
  execution: { source: 'platform' as const, configurationRef: platformConfigRef },
});

function snapshot(
  overrides: Partial<FrameworkRuleConfigSnapshot> &
    Pick<FrameworkRuleConfigSnapshot, 'ruleSelection'>,
): FrameworkRuleConfigSnapshot {
  return {
    plugins: [
      { plugin: 'react-hooks', version: '5.0.0' },
      { plugin: 'vue', version: '9.28.0' },
      { plugin: 'react', version: '7.37.0' },
    ],
    entries: [],
    ...overrides,
  };
}

describe('compareFrameworkRuleOptionDrift', () => {
  it('surfaces option changes for retained rules with stable enablement and severity', () => {
    const input: FrameworkRuleOptionDriftInput = {
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        entries: [
          {
            file: 'src/app.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useMyHook)' }],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        entries: [
          {
            file: 'src/app.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useOtherHook)' }],
          },
        ],
      }),
    };

    const result = compareFrameworkRuleOptionDrift(input);
    expect(result).toEqual({
      status: 'compared',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [
        {
          file: 'src/app.tsx',
          plugin: 'react-hooks',
          ruleId: 'react-hooks/exhaustive-deps',
          severity: 'warn',
          change: 'options_changed',
        },
      ],
      excluded: [],
      unchangedCount: 0,
      skippedCount: 0,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('useMyHook');
    expect(serialized).not.toContain('useOtherHook');
    expect(serialized).not.toContain('additionalHooks');
  });

  it('treats reordered object keys as unchanged across nested objects', () => {
    const result = compareFrameworkRuleOptionDrift({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        entries: [
          {
            file: 'src/index.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 2,
            options: [
              {
                checkFragmentShorthand: true,
                nested: { b: 2, a: 1 },
                warnOnDuplicates: false,
              },
            ],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        entries: [
          {
            file: 'src/index.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [
              {
                warnOnDuplicates: false,
                nested: { a: 1, b: 2 },
                checkFragmentShorthand: true,
              },
            ],
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'compared',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [],
      excluded: [],
      unchangedCount: 1,
      skippedCount: 0,
    });
  });

  it('retains positional array order including nested arrays', () => {
    const result = compareFrameworkRuleOptionDrift({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        entries: [
          {
            file: 'src/List.vue',
            plugin: 'vue',
            ruleId: 'vue/multi-word-component-names',
            severity: 'error',
            options: [
              {
                ignores: [['Alpha', 'Beta'], { z: 1, a: 2 }],
              },
            ],
          },
          {
            file: 'src/Stable.vue',
            plugin: 'vue',
            ruleId: 'vue/multi-word-component-names',
            severity: 'error',
            options: [
              {
                ignores: [['Alpha', 'Beta'], { z: 1, a: 2 }],
              },
            ],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        entries: [
          {
            file: 'src/List.vue',
            plugin: 'vue',
            ruleId: 'vue/multi-word-component-names',
            severity: 'error',
            options: [
              {
                ignores: [['Beta', 'Alpha'], { a: 2, z: 1 }],
              },
            ],
          },
          {
            file: 'src/Stable.vue',
            plugin: 'vue',
            ruleId: 'vue/multi-word-component-names',
            severity: 'error',
            options: [
              {
                ignores: [['Alpha', 'Beta'], { a: 2, z: 1 }],
              },
            ],
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'compared',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [
        {
          file: 'src/List.vue',
          plugin: 'vue',
          ruleId: 'vue/multi-word-component-names',
          severity: 'error',
          change: 'options_changed',
        },
      ],
      excluded: [],
      unchangedCount: 1,
      skippedCount: 0,
    });
  });

  it('distinguishes missing values from explicit null at top level and inside objects', () => {
    const result = compareFrameworkRuleOptionDrift({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        entries: [
          {
            file: 'src/top-level.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
          },
          {
            file: 'src/nested.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{}],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        entries: [
          {
            file: 'src/top-level.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: null,
          },
          {
            file: 'src/nested.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ checkKeyMustBeforeSpread: null }],
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'compared',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [
        {
          file: 'src/nested.tsx',
          plugin: 'react',
          ruleId: 'react/jsx-key',
          severity: 'error',
          change: 'options_changed',
        },
        {
          file: 'src/top-level.tsx',
          plugin: 'react',
          ruleId: 'react/jsx-key',
          severity: 'error',
          change: 'options_changed',
        },
      ],
      excluded: [],
      unchangedCount: 0,
      skippedCount: 0,
    });
  });

  it('attributes file overrides independently without flagging unaffected files', () => {
    const result = compareFrameworkRuleOptionDrift({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        entries: [
          {
            file: 'src/shared.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ enableDangerousAutofixThisMayCauseInfiniteLoops: false }],
          },
          {
            file: 'src/override.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useAlpha)' }],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        entries: [
          {
            file: 'src/shared.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ enableDangerousAutofixThisMayCauseInfiniteLoops: false }],
          },
          {
            file: 'src/override.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useBeta)' }],
          },
        ],
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.changes).toEqual([
      {
        file: 'src/override.tsx',
        plugin: 'react-hooks',
        ruleId: 'react-hooks/exhaustive-deps',
        severity: 'warn',
        change: 'options_changed',
      },
    ]);
    expect(result.unchangedCount).toBe(1);
  });

  it('handles multiple plugins and separates changed plugin versions from clean comparison', () => {
    const result = compareFrameworkRuleOptionDrift({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        plugins: [
          { plugin: 'react-hooks', version: '5.0.0' },
          { plugin: 'vue', version: '9.28.0' },
          { plugin: 'react', version: '7.37.0' },
        ],
        entries: [
          {
            file: 'src/a.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useA)' }],
          },
          {
            file: 'src/b.vue',
            plugin: 'vue',
            ruleId: 'vue/multi-word-component-names',
            severity: 'error',
            options: [{ ignores: ['Home'] }],
          },
          {
            file: 'src/c.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ checkFragmentShorthand: true }],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        plugins: [
          { plugin: 'react-hooks', version: '5.0.0' },
          { plugin: 'vue', version: '10.0.0' },
        ],
        entries: [
          {
            file: 'src/a.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useB)' }],
          },
          {
            file: 'src/b.vue',
            plugin: 'vue',
            ruleId: 'vue/multi-word-component-names',
            severity: 'error',
            options: [{ ignores: ['Index'] }],
          },
          {
            file: 'src/c.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ checkFragmentShorthand: true }],
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'incomplete',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [
        {
          file: 'src/a.tsx',
          plugin: 'react-hooks',
          ruleId: 'react-hooks/exhaustive-deps',
          severity: 'warn',
          change: 'options_changed',
        },
      ],
      excluded: [
        {
          file: 'src/b.vue',
          plugin: 'vue',
          ruleId: 'vue/multi-word-component-names',
          reason: 'plugin_version_changed',
        },
        {
          file: 'src/c.tsx',
          plugin: 'react',
          ruleId: 'react/jsx-key',
          reason: 'plugin_pin_missing',
          side: 'after',
        },
      ],
      unchangedCount: 0,
      skippedCount: 0,
    });
  });

  it('uses platform rules on a fork and ignores repository-only rules', () => {
    const result = compareFrameworkRuleOptionDrift({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1, repositoryInventoryV1]),
        plugins: [
          { plugin: 'react-hooks', version: '5.0.0' },
          { plugin: 'custom', version: '1.0.0' },
        ],
        entries: [
          {
            file: 'src/a.tsx',
            plugin: 'custom',
            ruleId: 'custom/repo-only',
            severity: 'error',
            options: [{ mode: 'strict' }],
          },
          {
            file: 'src/a.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useOld)' }],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2, repositoryInventoryV1]),
        plugins: [
          { plugin: 'react-hooks', version: '5.0.0' },
          { plugin: 'custom', version: '1.0.0' },
        ],
        entries: [
          {
            file: 'src/a.tsx',
            plugin: 'custom',
            ruleId: 'custom/repo-only',
            severity: 'error',
            options: [{ mode: 'loose' }],
          },
          {
            file: 'src/a.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useNew)' }],
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'compared',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [
        {
          file: 'src/a.tsx',
          plugin: 'react-hooks',
          ruleId: 'react-hooks/exhaustive-deps',
          severity: 'warn',
          change: 'options_changed',
        },
      ],
      excluded: [],
      unchangedCount: 0,
      skippedCount: 1,
    });
  });

  it('returns unavailable for unknown configuration identity or mismatched execution', () => {
    const unknownIdentity = compareFrameworkRuleOptionDrift({
      before: snapshot({
        ruleSelection: {
          selection: { snapshot: { baseRepositoryId: '42' }, platformConfigRef: 'platform-v1' },
          inventory: [platformInventoryV1],
          execution: { source: 'platform', configurationRef: 'platform-v1' },
        },
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
      }),
    });
    expect(unknownIdentity).toEqual({
      status: 'unavailable',
      side: 'before',
      reason: 'repository_identity_unknown',
    });

    const mismatchedExecution = compareFrameworkRuleOptionDrift({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
      }),
      after: snapshot({
        ruleSelection: {
          ...forkSelection('platform-v2', [platformInventoryV2]),
          execution: { source: 'repository', configurationRef: 'platform-v2' },
        },
      }),
    });
    expect(mismatchedExecution).toEqual({
      status: 'unavailable',
      side: 'after',
      reason: 'execution_mismatch',
    });
  });

  it('skips rules whose enablement or severity changed', () => {
    const result = compareFrameworkRuleOptionDrift({
      before: snapshot({
        ruleSelection: sameRepoSelection('platform-v1', [
          { ...platformInventoryV1, source: 'repository' },
        ]),
        entries: [
          {
            file: 'src/a.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useA)' }],
          },
          {
            file: 'src/b.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'off',
            options: [{ checkFragmentShorthand: true }],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: sameRepoSelection('platform-v2', [
          { ...platformInventoryV2, source: 'repository' },
        ]),
        entries: [
          {
            file: 'src/a.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'error',
            options: [{ additionalHooks: '(useB)' }],
          },
          {
            file: 'src/b.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'off',
            options: [{ checkFragmentShorthand: false }],
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'compared',
      before: { source: 'repository', configurationRef: 'platform-v1' },
      after: { source: 'repository', configurationRef: 'platform-v2' },
      changes: [],
      excluded: [],
      unchangedCount: 0,
      skippedCount: 2,
    });
  });

  it('separates unsupported values, non-finite numbers, circular references, sparse arrays and depth bounds', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    const sparse: unknown[] = [];
    sparse[1] = 'gap';

    let deep: unknown = 'leaf';
    for (let i = 0; i <= FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxDepth; i++) {
      deep = { next: deep };
    }

    const result = compareFrameworkRuleOptionDrift({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        entries: [
          {
            file: 'src/circular.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: circular,
          },
          {
            file: 'src/sparse.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: sparse,
          },
          {
            file: 'src/deep.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: deep,
          },
          {
            file: 'src/nan.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ count: Number.NaN }],
          },
          {
            file: 'src/regex.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ pattern: /secret-value/ }],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        entries: [
          {
            file: 'src/circular.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: {},
          },
          {
            file: 'src/sparse.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [],
          },
          {
            file: 'src/deep.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: {},
          },
          {
            file: 'src/nan.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ count: 1 }],
          },
          {
            file: 'src/regex.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ pattern: 'other' }],
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'incomplete',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [],
      excluded: [
        {
          file: 'src/circular.tsx',
          plugin: 'react',
          ruleId: 'react/jsx-key',
          reason: 'unsupported_value',
          side: 'before',
          detail: 'circular_reference',
        },
        {
          file: 'src/deep.tsx',
          plugin: 'react',
          ruleId: 'react/jsx-key',
          reason: 'unsupported_value',
          side: 'before',
          detail: 'depth_limit',
        },
        {
          file: 'src/nan.tsx',
          plugin: 'react',
          ruleId: 'react/jsx-key',
          reason: 'unsupported_value',
          side: 'before',
          detail: 'non_finite_number',
        },
        {
          file: 'src/regex.tsx',
          plugin: 'react',
          ruleId: 'react/jsx-key',
          reason: 'unsupported_value',
          side: 'before',
          detail: 'non_plain_object',
        },
        {
          file: 'src/sparse.tsx',
          plugin: 'react',
          ruleId: 'react/jsx-key',
          reason: 'unsupported_value',
          side: 'before',
          detail: 'sparse_array',
        },
      ],
      unchangedCount: 0,
      skippedCount: 0,
    });
    expect(JSON.stringify(result)).not.toContain('secret-value');
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('rejects duplicate rule entries for the same file, plugin and ruleId', () => {
    expect(() =>
      compareFrameworkRuleOptionDrift({
        before: snapshot({
          ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
          entries: [
            { file: 'src/a.tsx', plugin: 'react', ruleId: 'react/jsx-key', severity: 'error' },
            { file: 'src/a.tsx', plugin: 'react', ruleId: 'react/jsx-key', severity: 'warn' },
          ],
        }),
        after: snapshot({
          ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
          entries: [],
        }),
      }),
    ).toThrow(/duplicate/i);
  });
});
