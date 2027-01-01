import { describe, expect, it } from 'vitest';
import {
  FRAMEWORK_RULE_OPTION_DRIFT_LIMITS,
  type FrameworkRuleConfigSnapshot,
} from '../src/framework-rule-option-drift.js';
import {
  FRAMEWORK_RULE_PIN_IMPACT_LIMITS,
  summarizeFrameworkRulePinImpact,
} from '../src/framework-rule-pin-impact.js';
import type { FrameworkRuleSetInventoryEntry } from '../src/framework-rule-selection.js';

const platformInventoryV1: FrameworkRuleSetInventoryEntry = {
  source: 'platform',
  configurationRef: 'platform-v1',
  ruleIds: [
    'react-hooks/exhaustive-deps',
    'react/jsx-key',
    'react/no-unused',
    'vue/multi-word-component-names',
    'plugin-a/no-unused',
    'plugin-b/no-unused',
  ],
};

const platformInventoryV2: FrameworkRuleSetInventoryEntry = {
  source: 'platform',
  configurationRef: 'platform-v2',
  ruleIds: [
    'react-hooks/exhaustive-deps',
    'react/jsx-key',
    'react/no-unused',
    'vue/multi-word-component-names',
    'plugin-a/no-unused',
    'plugin-b/no-unused',
  ],
};

const repositoryInventoryV1: FrameworkRuleSetInventoryEntry = {
  source: 'repository',
  configurationRef: 'repo-v1',
  ruleIds: ['custom/repo-only'],
};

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
      { plugin: 'react', version: '7.37.0' },
      { plugin: 'vue', version: '9.28.0' },
    ],
    entries: [],
    ...overrides,
  };
}

describe('summarizeFrameworkRulePinImpact', () => {
  it('groups affected entries by plugin and exact pins and treats numeric and named severities as equivalent', () => {
    const result = summarizeFrameworkRulePinImpact({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        plugins: [
          { plugin: 'react', version: '7.36.0' },
          { plugin: 'react-hooks', version: '5.0.0' },
        ],
        entries: [
          {
            file: 'src/app.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 2,
            options: [{ checkFragmentShorthand: true }],
          },
          {
            file: 'src/app.tsx',
            plugin: 'react',
            ruleId: 'react/no-unused',
            severity: 'warn',
            options: [{ ignoreRefs: false }],
          },
          {
            file: 'src/hooks.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 1,
            options: [{ additionalHooks: '(useStable)' }],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        plugins: [
          { plugin: 'react', version: '7.37.0' },
          { plugin: 'react-hooks', version: '5.0.0' },
        ],
        entries: [
          {
            file: 'src/app.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ checkFragmentShorthand: true }],
          },
          {
            file: 'src/app.tsx',
            plugin: 'react',
            ruleId: 'react/no-unused',
            severity: 1,
            options: [{ ignoreRefs: false }],
          },
          {
            file: 'src/hooks.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useStable)' }],
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'incomplete',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      affectedPlugins: [
        {
          plugin: 'react',
          beforeVersion: '7.36.0',
          afterVersion: '7.37.0',
          affectedFileCount: 1,
          affectedRuleEntryCount: 2,
          witnesses: [
            { file: 'src/app.tsx', ruleId: 'react/jsx-key', severity: 'error' },
            { file: 'src/app.tsx', ruleId: 'react/no-unused', severity: 'warn' },
          ],
          witnessesTruncated: false,
          settingsChanged: [],
          unsupported: [],
        },
      ],
      otherExclusions: [],
      settingsChangedCount: 0,
      skippedCount: 0,
    });
    expect(Object.isFrozen(result)).toBe(true);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('checkFragmentShorthand');
    expect(serialized).not.toContain('useStable');
  });

  it('treats options with reordered nested object keys as identical settings', () => {
    const result = summarizeFrameworkRulePinImpact({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        plugins: [{ plugin: 'react', version: '7.36.0' }],
        entries: [
          {
            file: 'src/a.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [
              {
                z: 1,
                nested: { b: true, a: ['one', 'two'] },
              },
            ],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        plugins: [{ plugin: 'react', version: '7.37.0' }],
        entries: [
          {
            file: 'src/a.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 2,
            options: [
              {
                nested: { a: ['one', 'two'], b: true },
                z: 1,
              },
            ],
          },
        ],
      }),
    });

    expect(result.status).toBe('incomplete');
    if (result.status === 'unavailable') return;
    expect(result.affectedPlugins).toHaveLength(1);
    expect(result.affectedPlugins[0]).toMatchObject({
      plugin: 'react',
      beforeVersion: '7.36.0',
      afterVersion: '7.37.0',
      affectedFileCount: 1,
      affectedRuleEntryCount: 1,
      settingsChanged: [],
      unsupported: [],
    });
  });

  it('distinguishes two plugins with matching rule suffixes', () => {
    const result = summarizeFrameworkRulePinImpact({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        plugins: [
          { plugin: 'plugin-a', version: '1.0.0' },
          { plugin: 'plugin-b', version: '2.0.0' },
        ],
        entries: [
          {
            file: 'src/shared.tsx',
            plugin: 'plugin-b',
            ruleId: 'plugin-b/no-unused',
            severity: 'error',
            options: [{ mode: 'strict' }],
          },
          {
            file: 'src/shared.tsx',
            plugin: 'plugin-a',
            ruleId: 'plugin-a/no-unused',
            severity: 'warn',
            options: [{ mode: 'strict' }],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        plugins: [
          { plugin: 'plugin-a', version: '1.1.0' },
          { plugin: 'plugin-b', version: '2.1.0' },
        ],
        entries: [
          {
            file: 'src/shared.tsx',
            plugin: 'plugin-b',
            ruleId: 'plugin-b/no-unused',
            severity: 'error',
            options: [{ mode: 'strict' }],
          },
          {
            file: 'src/shared.tsx',
            plugin: 'plugin-a',
            ruleId: 'plugin-a/no-unused',
            severity: 'warn',
            options: [{ mode: 'strict' }],
          },
        ],
      }),
    });

    expect(result.status).toBe('incomplete');
    if (result.status === 'unavailable') return;
    expect(result.affectedPlugins).toEqual([
      {
        plugin: 'plugin-a',
        beforeVersion: '1.0.0',
        afterVersion: '1.1.0',
        affectedFileCount: 1,
        affectedRuleEntryCount: 1,
        witnesses: [{ file: 'src/shared.tsx', ruleId: 'plugin-a/no-unused', severity: 'warn' }],
        witnessesTruncated: false,
        settingsChanged: [],
        unsupported: [],
      },
      {
        plugin: 'plugin-b',
        beforeVersion: '2.0.0',
        afterVersion: '2.1.0',
        affectedFileCount: 1,
        affectedRuleEntryCount: 1,
        witnesses: [{ file: 'src/shared.tsx', ruleId: 'plugin-b/no-unused', severity: 'error' }],
        witnessesTruncated: false,
        settingsChanged: [],
        unsupported: [],
      },
    ]);
  });

  it('skips disabled rules and rules whose severity changed', () => {
    const result = summarizeFrameworkRulePinImpact({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        plugins: [{ plugin: 'react', version: '7.36.0' }],
        entries: [
          {
            file: 'src/off-both.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 0,
          },
          {
            file: 'src/disabled-after.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
          },
          {
            file: 'src/severity-changed.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'warn',
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        plugins: [{ plugin: 'react', version: '7.37.0' }],
        entries: [
          {
            file: 'src/off-both.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'off',
          },
          {
            file: 'src/disabled-after.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 0,
          },
          {
            file: 'src/severity-changed.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'compared',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      affectedPlugins: [],
      otherExclusions: [],
      settingsChangedCount: 0,
      skippedCount: 3,
    });
  });

  it('enforces fork platform selection and ignores repository-only rules', () => {
    const result = summarizeFrameworkRulePinImpact({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1, repositoryInventoryV1]),
        plugins: [
          { plugin: 'custom', version: '1.0.0' },
          { plugin: 'react', version: '7.36.0' },
        ],
        entries: [
          {
            file: 'src/repo-only.tsx',
            plugin: 'custom',
            ruleId: 'custom/repo-only',
            severity: 'error',
            options: [{ flag: true }],
          },
          {
            file: 'src/platform.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2, repositoryInventoryV1]),
        plugins: [
          { plugin: 'custom', version: '2.0.0' },
          { plugin: 'react', version: '7.37.0' },
        ],
        entries: [
          {
            file: 'src/repo-only.tsx',
            plugin: 'custom',
            ruleId: 'custom/repo-only',
            severity: 'error',
            options: [{ flag: true }],
          },
          {
            file: 'src/platform.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'incomplete',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      affectedPlugins: [
        {
          plugin: 'react',
          beforeVersion: '7.36.0',
          afterVersion: '7.37.0',
          affectedFileCount: 1,
          affectedRuleEntryCount: 1,
          witnesses: [{ file: 'src/platform.tsx', ruleId: 'react/jsx-key', severity: 'error' }],
          witnessesTruncated: false,
          settingsChanged: [],
          unsupported: [],
        },
      ],
      otherExclusions: [],
      settingsChangedCount: 0,
      skippedCount: 1,
    });
  });

  it('separates changed settings, unsupported inputs, missing pins and unchanged-version drift', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;

    let deep: unknown = 'leaf';
    for (let i = 0; i <= FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxDepth; i++) {
      deep = { next: deep };
    }

    const result = summarizeFrameworkRulePinImpact({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        plugins: [
          { plugin: 'react', version: '7.36.0' },
          { plugin: 'react-hooks', version: '5.0.0' },
        ],
        entries: [
          {
            file: 'src/identical.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ a: 1 }],
          },
          {
            file: 'src/changed-with-pin.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ a: 1 }],
          },
          {
            file: 'src/null-vs-missing.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
          },
          {
            file: 'src/unsupported-circular.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: circular,
          },
          {
            file: 'src/unsupported-deep.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: {},
          },
          {
            file: 'src/missing-pin.vue',
            plugin: 'vue',
            ruleId: 'vue/multi-word-component-names',
            severity: 'error',
          },
          {
            file: 'src/unchanged-pin-drift.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useOld)' }],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        plugins: [
          { plugin: 'react', version: '7.37.0' },
          { plugin: 'react-hooks', version: '5.0.0' },
          { plugin: 'vue', version: '9.28.0' },
        ],
        entries: [
          {
            file: 'src/identical.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ a: 1 }],
          },
          {
            file: 'src/changed-with-pin.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ a: 2 }],
          },
          {
            file: 'src/null-vs-missing.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: null,
          },
          {
            file: 'src/unsupported-circular.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: {},
          },
          {
            file: 'src/unsupported-deep.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: deep,
          },
          {
            file: 'src/missing-pin.vue',
            plugin: 'vue',
            ruleId: 'vue/multi-word-component-names',
            severity: 'error',
          },
          {
            file: 'src/unchanged-pin-drift.tsx',
            plugin: 'react-hooks',
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn',
            options: [{ additionalHooks: '(useNew)' }],
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'incomplete',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      affectedPlugins: [
        {
          plugin: 'react',
          beforeVersion: '7.36.0',
          afterVersion: '7.37.0',
          affectedFileCount: 1,
          affectedRuleEntryCount: 1,
          witnesses: [{ file: 'src/identical.tsx', ruleId: 'react/jsx-key', severity: 'error' }],
          witnessesTruncated: false,
          settingsChanged: [
            {
              file: 'src/changed-with-pin.tsx',
              ruleId: 'react/jsx-key',
              severity: 'error',
              reason: 'options_changed',
            },
            {
              file: 'src/null-vs-missing.tsx',
              ruleId: 'react/jsx-key',
              severity: 'error',
              reason: 'options_changed',
            },
          ],
          unsupported: [
            {
              file: 'src/unsupported-circular.tsx',
              ruleId: 'react/jsx-key',
              side: 'before',
              reason: 'unsupported_value',
              detail: 'circular_reference',
            },
            {
              file: 'src/unsupported-deep.tsx',
              ruleId: 'react/jsx-key',
              side: 'after',
              reason: 'unsupported_value',
              detail: 'depth_limit',
            },
          ],
        },
      ],
      otherExclusions: [
        {
          file: 'src/missing-pin.vue',
          plugin: 'vue',
          ruleId: 'vue/multi-word-component-names',
          reason: 'plugin_pin_missing',
          side: 'before',
        },
      ],
      settingsChangedCount: 1,
      skippedCount: 0,
    });
  });

  it('bounds witnesses deterministically regardless of input order', () => {
    const entries = [
      { file: 'src/d.tsx', plugin: 'react', ruleId: 'react/jsx-key', severity: 'error' as const },
      { file: 'src/b.tsx', plugin: 'react', ruleId: 'react/no-unused', severity: 'warn' as const },
      { file: 'src/a.tsx', plugin: 'react', ruleId: 'react/jsx-key', severity: 'error' as const },
      { file: 'src/c.tsx', plugin: 'react', ruleId: 'react/jsx-key', severity: 'error' as const },
    ];

    const forward = summarizeFrameworkRulePinImpact(
      {
        before: snapshot({
          ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
          plugins: [{ plugin: 'react', version: '7.36.0' }],
          entries,
        }),
        after: snapshot({
          ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
          plugins: [{ plugin: 'react', version: '7.37.0' }],
          entries,
        }),
      },
      { maxWitnessesPerPlugin: 2 },
    );

    const reversed = summarizeFrameworkRulePinImpact(
      {
        before: snapshot({
          ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
          plugins: [{ plugin: 'react', version: '7.36.0' }],
          entries: [...entries].reverse(),
        }),
        after: snapshot({
          ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
          plugins: [{ plugin: 'react', version: '7.37.0' }],
          entries: [...entries].reverse(),
        }),
      },
      { maxWitnessesPerPlugin: 2 },
    );

    expect(forward).toEqual(reversed);
    if (forward.status === 'unavailable') return;
    expect(forward.affectedPlugins[0]).toEqual({
      plugin: 'react',
      beforeVersion: '7.36.0',
      afterVersion: '7.37.0',
      affectedFileCount: 4,
      affectedRuleEntryCount: 4,
      witnesses: [
        { file: 'src/a.tsx', ruleId: 'react/jsx-key', severity: 'error' },
        { file: 'src/b.tsx', ruleId: 'react/no-unused', severity: 'warn' },
      ],
      witnessesTruncated: true,
      settingsChanged: [],
      unsupported: [],
    });
  });

  it('rejects invalid maxWitnessesPerPlugin values and propagates unavailable rule selection', () => {
    const baseInput = {
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
      }),
    };

    expect(() => summarizeFrameworkRulePinImpact(baseInput, { maxWitnessesPerPlugin: 0 })).toThrow(
      /maxWitnessesPerPlugin/,
    );
    expect(() =>
      summarizeFrameworkRulePinImpact(baseInput, {
        maxWitnessesPerPlugin: FRAMEWORK_RULE_PIN_IMPACT_LIMITS.maxWitnessesPerPlugin + 1,
      }),
    ).toThrow(/maxWitnessesPerPlugin/);

    const unavailable = summarizeFrameworkRulePinImpact({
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

    expect(unavailable).toEqual({
      status: 'unavailable',
      side: 'before',
      reason: 'repository_identity_unknown',
    });
  });

  it('keeps version-changed plugins visible when only changed settings or unsupported entries exist', () => {
    const result = summarizeFrameworkRulePinImpact({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        plugins: [{ plugin: 'react', version: '7.36.0' }],
        entries: [
          {
            file: 'src/a.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ checkFragmentShorthand: false }],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        plugins: [{ plugin: 'react', version: '7.37.0' }],
        entries: [
          {
            file: 'src/a.tsx',
            plugin: 'react',
            ruleId: 'react/jsx-key',
            severity: 'error',
            options: [{ checkFragmentShorthand: true }],
          },
        ],
      }),
    });

    expect(result.status).toBe('incomplete');
    if (result.status === 'unavailable') return;
    expect(result.affectedPlugins).toEqual([
      {
        plugin: 'react',
        beforeVersion: '7.36.0',
        afterVersion: '7.37.0',
        affectedFileCount: 0,
        affectedRuleEntryCount: 0,
        witnesses: [],
        witnessesTruncated: false,
        settingsChanged: [
          {
            file: 'src/a.tsx',
            ruleId: 'react/jsx-key',
            severity: 'error',
            reason: 'options_changed',
          },
        ],
        unsupported: [],
      },
    ]);
  });
});
