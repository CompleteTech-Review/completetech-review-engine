import { describe, expect, it } from 'vitest';
import {
  compareFrameworkLintOverridePrecedence,
  FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS,
  type FrameworkLintOverridePrecedenceInput,
  type FrameworkLintOverrideSnapshot,
} from '../src/framework-lint-override-precedence.js';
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

const sameRepoSelection = (ref: string, inventory: readonly FrameworkRuleSetInventoryEntry[]) => ({
  selection: {
    snapshot: { baseRepositoryId: '42', headRepositoryId: '42' },
    repositoryConfigRef: ref,
    platformConfigRef: ref,
  },
  inventory,
  execution: { source: 'repository' as const, configurationRef: ref },
});

function snapshot(
  overrides: Partial<FrameworkLintOverrideSnapshot> &
    Pick<FrameworkLintOverrideSnapshot, 'ruleSelection' | 'blocks'>,
): FrameworkLintOverrideSnapshot {
  return {
    fileMatches: [],
    ...overrides,
  };
}

describe('compareFrameworkLintOverridePrecedence', () => {
  it('reports changed winning block and effective rule for overlapping overrides', () => {
    const blocks = [
      {
        blockId: 'base-react',
        rules: [
          {
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'error' as const,
            options: [{ additionalHooks: '(useStrict)' }],
          },
          {
            ruleId: 'react/jsx-key',
            severity: 'warn' as const,
          },
        ],
      },
      {
        blockId: 'legacy-override',
        rules: [
          {
            ruleId: 'react-hooks/exhaustive-deps',
            severity: 'warn' as const,
            options: [{ additionalHooks: '(useLegacy)' }],
          },
        ],
      },
    ];

    const input: FrameworkLintOverridePrecedenceInput = {
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        blocks,
        fileMatches: [
          {
            file: 'src/app.tsx',
            matchedBlockIds: ['base-react', 'legacy-override'],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        blocks,
        fileMatches: [
          {
            file: 'src/app.tsx',
            matchedBlockIds: ['legacy-override', 'base-react'],
          },
        ],
      }),
    };

    const result = compareFrameworkLintOverridePrecedence(input);
    expect(result).toEqual({
      status: 'compared',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [
        {
          file: 'src/app.tsx',
          ruleId: 'react-hooks/exhaustive-deps',
          beforeWinningBlockId: 'legacy-override',
          afterWinningBlockId: 'base-react',
          beforeSeverity: 'warn',
          afterSeverity: 'error',
          change: 'severity_and_options_changed',
        },
      ],
      excluded: [],
      excludedFiles: [],
      unchangedCount: 1,
      equivalentWinnerChangeCount: 0,
      skippedRuleCount: 0,
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('useStrict');
    expect(serialized).not.toContain('useLegacy');
    expect(serialized).not.toContain('additionalHooks');
    expect(Object.isFrozen(result)).toBe(true);
  });

  it('ignores an unrelated block move that does not alter the winning rule declaration', () => {
    const blocks = [
      {
        blockId: 'base-react',
        rules: [
          {
            ruleId: 'react/jsx-key',
            severity: 'error' as const,
            options: [{ checkFragmentShorthand: true }],
          },
        ],
      },
      {
        blockId: 'unrelated-vue',
        rules: [
          {
            ruleId: 'vue/multi-word-component-names',
            severity: 'warn' as const,
          },
        ],
      },
    ];

    const result = compareFrameworkLintOverridePrecedence({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        blocks,
        fileMatches: [
          {
            file: 'src/components/Card.tsx',
            matchedBlockIds: ['base-react', 'unrelated-vue'],
          },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        blocks,
        fileMatches: [
          {
            file: 'src/components/Card.tsx',
            matchedBlockIds: ['unrelated-vue', 'base-react'],
          },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'compared',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [],
      excluded: [],
      excludedFiles: [],
      unchangedCount: 2,
      equivalentWinnerChangeCount: 0,
      skippedRuleCount: 0,
    });
  });

  it('treats reordered overlapping blocks with equivalent settings as no effective change', () => {
    const blocks = [
      {
        blockId: 'override-a',
        rules: [
          {
            ruleId: 'react/jsx-key',
            severity: 2 as const,
            options: [{ warnOnDuplicates: false, checkFragmentShorthand: true }],
          },
        ],
      },
      {
        blockId: 'override-b',
        rules: [
          {
            ruleId: 'react/jsx-key',
            severity: 'error' as const,
            options: [{ checkFragmentShorthand: true, warnOnDuplicates: false }],
          },
        ],
      },
    ];

    const result = compareFrameworkLintOverridePrecedence({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        blocks,
        fileMatches: [{ file: 'src/index.tsx', matchedBlockIds: ['override-a', 'override-b'] }],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        blocks,
        fileMatches: [{ file: 'src/index.tsx', matchedBlockIds: ['override-b', 'override-a'] }],
      }),
    });

    expect(result).toEqual({
      status: 'compared',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [],
      excluded: [],
      excludedFiles: [],
      unchangedCount: 0,
      equivalentWinnerChangeCount: 1,
      skippedRuleCount: 0,
    });
  });

  it('skips excluded files while reporting attribution for included files', () => {
    const blocks = [
      {
        blockId: 'strict',
        rules: [{ ruleId: 'react/jsx-key', severity: 'error' as const }],
      },
      {
        blockId: 'relaxed',
        rules: [{ ruleId: 'react/jsx-key', severity: 'off' as const }],
      },
    ];

    const result = compareFrameworkLintOverridePrecedence({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        blocks,
        fileMatches: [
          {
            file: 'src/generated/file.tsx',
            matchedBlockIds: ['strict', 'relaxed'],
            excluded: true,
          },
          { file: 'src/active/file.tsx', matchedBlockIds: ['strict', 'relaxed'] },
        ],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        blocks,
        fileMatches: [
          {
            file: 'src/generated/file.tsx',
            matchedBlockIds: ['relaxed', 'strict'],
            excluded: true,
          },
          { file: 'src/active/file.tsx', matchedBlockIds: ['relaxed', 'strict'] },
        ],
      }),
    });

    expect(result).toEqual({
      status: 'compared',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [
        {
          file: 'src/active/file.tsx',
          ruleId: 'react/jsx-key',
          beforeWinningBlockId: 'relaxed',
          afterWinningBlockId: 'strict',
          beforeSeverity: 'off',
          afterSeverity: 'error',
          change: 'severity_changed',
        },
      ],
      excluded: [],
      excludedFiles: [{ file: 'src/generated/file.tsx', reason: 'excluded' }],
      unchangedCount: 0,
      equivalentWinnerChangeCount: 0,
      skippedRuleCount: 0,
    });
  });

  it('returns unavailable when match data is missing on either side or for a file', () => {
    const blocks = [
      { blockId: 'base', rules: [{ ruleId: 'react/jsx-key', severity: 'error' as const }] },
    ];

    const missingBefore = compareFrameworkLintOverridePrecedence({
      before: {
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        blocks,
        fileMatches: undefined,
      },
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        blocks,
        fileMatches: [],
      }),
    });
    expect(missingBefore).toEqual({
      status: 'unavailable',
      side: 'before',
      reason: 'match_data_missing',
    });

    const missingFileOnAfter = compareFrameworkLintOverridePrecedence({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        blocks,
        fileMatches: [{ file: 'src/only-before.tsx', matchedBlockIds: ['base'] }],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        blocks,
        fileMatches: [],
      }),
    });
    expect(missingFileOnAfter).toEqual({
      status: 'unavailable',
      side: 'after',
      reason: 'match_data_missing',
    });
  });

  it('uses only platform policy on fork inputs and ignores repository-only rules', () => {
    const blocks = [
      {
        blockId: 'a',
        rules: [
          { ruleId: 'custom/repo-only', severity: 'error' as const },
          { ruleId: 'react/jsx-key', severity: 'warn' as const },
        ],
      },
      {
        blockId: 'b',
        rules: [
          { ruleId: 'custom/repo-only', severity: 'off' as const },
          { ruleId: 'react/jsx-key', severity: 'error' as const },
        ],
      },
    ];

    const result = compareFrameworkLintOverridePrecedence({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1, repositoryInventoryV1]),
        blocks,
        fileMatches: [{ file: 'src/app.tsx', matchedBlockIds: ['a', 'b'] }],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2, repositoryInventoryV1]),
        blocks,
        fileMatches: [{ file: 'src/app.tsx', matchedBlockIds: ['b', 'a'] }],
      }),
    });

    expect(result).toEqual({
      status: 'compared',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [
        {
          file: 'src/app.tsx',
          ruleId: 'react/jsx-key',
          beforeWinningBlockId: 'b',
          afterWinningBlockId: 'a',
          beforeSeverity: 'error',
          afterSeverity: 'warn',
          change: 'severity_changed',
        },
      ],
      excluded: [],
      excludedFiles: [],
      unchangedCount: 0,
      equivalentWinnerChangeCount: 0,
      skippedRuleCount: 4,
    });
  });

  it('returns not_reorder_only when block membership, declarations or file matches differ', () => {
    const membership = compareFrameworkLintOverridePrecedence({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        blocks: [{ blockId: 'a', rules: [{ ruleId: 'react/jsx-key', severity: 'error' }] }],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        blocks: [
          { blockId: 'a', rules: [{ ruleId: 'react/jsx-key', severity: 'error' }] },
          { blockId: 'b', rules: [{ ruleId: 'react/jsx-key', severity: 'warn' }] },
        ],
      }),
    });
    expect(membership).toEqual({
      status: 'not_reorder_only',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      reason: 'block_membership_changed',
    });

    const declaration = compareFrameworkLintOverridePrecedence({
      before: snapshot({
        ruleSelection: sameRepoSelection('repo-v1', [
          { ...platformInventoryV1, source: 'repository', configurationRef: 'repo-v1' },
        ]),
        blocks: [{ blockId: 'a', rules: [{ ruleId: 'react/jsx-key', severity: 'error' }] }],
      }),
      after: snapshot({
        ruleSelection: sameRepoSelection('repo-v1', [
          { ...platformInventoryV1, source: 'repository', configurationRef: 'repo-v1' },
        ]),
        blocks: [{ blockId: 'a', rules: [{ ruleId: 'react/jsx-key', severity: 'warn' }] }],
      }),
    });
    expect(declaration.status).toBe('not_reorder_only');
    if (declaration.status === 'not_reorder_only') {
      expect(declaration.reason).toBe('block_declaration_changed');
    }

    const matchedMembership = compareFrameworkLintOverridePrecedence({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        blocks: [
          { blockId: 'a', rules: [{ ruleId: 'react/jsx-key', severity: 'error' }] },
          { blockId: 'b', rules: [{ ruleId: 'react/jsx-key', severity: 'warn' }] },
        ],
        fileMatches: [{ file: 'src/app.tsx', matchedBlockIds: ['a'] }],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        blocks: [
          { blockId: 'a', rules: [{ ruleId: 'react/jsx-key', severity: 'error' }] },
          { blockId: 'b', rules: [{ ruleId: 'react/jsx-key', severity: 'warn' }] },
        ],
        fileMatches: [{ file: 'src/app.tsx', matchedBlockIds: ['a', 'b'] }],
      }),
    });
    expect(matchedMembership.status).toBe('not_reorder_only');
    if (matchedMembership.status === 'not_reorder_only') {
      expect(matchedMembership.reason).toBe('matched_block_membership_changed');
    }
  });

  it('distinguishes omitted options from explicit null and flags options-only changes', () => {
    const blocks = [
      {
        blockId: 'omitted',
        rules: [{ ruleId: 'react/jsx-key', severity: 'error' as const }],
      },
      {
        blockId: 'explicit-null',
        rules: [{ ruleId: 'react/jsx-key', severity: 'error' as const, options: null }],
      },
    ];

    const result = compareFrameworkLintOverridePrecedence({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        blocks,
        fileMatches: [{ file: 'src/app.tsx', matchedBlockIds: ['omitted', 'explicit-null'] }],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        blocks,
        fileMatches: [{ file: 'src/app.tsx', matchedBlockIds: ['explicit-null', 'omitted'] }],
      }),
    });

    expect(result.status).toBe('compared');
    if (result.status !== 'compared') return;
    expect(result.changes).toEqual([
      {
        file: 'src/app.tsx',
        ruleId: 'react/jsx-key',
        beforeWinningBlockId: 'explicit-null',
        afterWinningBlockId: 'omitted',
        beforeSeverity: 'error',
        afterSeverity: 'error',
        change: 'options_changed',
      },
    ]);
  });

  it('returns incomplete when a block rule option exceeds bounds or is unsupported', () => {
    let deep: unknown = 'leaf';
    for (let i = 0; i <= FRAMEWORK_LINT_OVERRIDE_PRECEDENCE_LIMITS.maxDepth; i++) {
      deep = { next: deep };
    }

    const blocks = [
      {
        blockId: 'deep-block',
        rules: [{ ruleId: 'react/jsx-key', severity: 'error' as const, options: deep }],
      },
      {
        blockId: 'normal-block',
        rules: [{ ruleId: 'react/jsx-key', severity: 'warn' as const }],
      },
    ];

    const result = compareFrameworkLintOverridePrecedence({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        blocks,
        fileMatches: [{ file: 'src/app.tsx', matchedBlockIds: ['deep-block', 'normal-block'] }],
      }),
      after: snapshot({
        ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
        blocks,
        fileMatches: [{ file: 'src/app.tsx', matchedBlockIds: ['normal-block', 'deep-block'] }],
      }),
    });

    expect(result).toEqual({
      status: 'incomplete',
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      before: { source: 'platform', configurationRef: 'platform-v1' },
      after: { source: 'platform', configurationRef: 'platform-v2' },
      changes: [],
      excluded: [
        {
          blockId: 'deep-block',
          ruleId: 'react/jsx-key',
          reason: 'unsupported_value',
          side: 'before',
          detail: 'depth_limit',
        },
      ],
      excludedFiles: [],
      unchangedCount: 0,
      equivalentWinnerChangeCount: 0,
      skippedRuleCount: 0,
    });
  });

  it('rejects duplicate block IDs, duplicate rule IDs, unknown matched block IDs and execution mismatch', () => {
    const mismatched = compareFrameworkLintOverridePrecedence({
      before: snapshot({
        ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
        blocks: [],
      }),
      after: snapshot({
        ruleSelection: {
          ...forkSelection('platform-v2', [platformInventoryV2]),
          execution: { source: 'repository', configurationRef: 'platform-v2' },
        },
        blocks: [],
      }),
    });
    expect(mismatched).toEqual({
      status: 'unavailable',
      side: 'after',
      reason: 'execution_mismatch',
    });

    expect(() =>
      compareFrameworkLintOverridePrecedence({
        before: snapshot({
          ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
          blocks: [
            { blockId: 'dup', rules: [{ ruleId: 'react/jsx-key', severity: 'error' }] },
            { blockId: 'dup', rules: [{ ruleId: 'react/jsx-key', severity: 'warn' }] },
          ],
        }),
        after: snapshot({
          ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
          blocks: [],
        }),
      }),
    ).toThrow(/duplicate/i);

    expect(() =>
      compareFrameworkLintOverridePrecedence({
        before: snapshot({
          ruleSelection: forkSelection('platform-v1', [platformInventoryV1]),
          blocks: [{ blockId: 'a', rules: [{ ruleId: 'react/jsx-key', severity: 'error' }] }],
          fileMatches: [{ file: 'src/app.tsx', matchedBlockIds: ['missing'] }],
        }),
        after: snapshot({
          ruleSelection: forkSelection('platform-v2', [platformInventoryV2]),
          blocks: [{ blockId: 'a', rules: [{ ruleId: 'react/jsx-key', severity: 'error' }] }],
          fileMatches: [{ file: 'src/app.tsx', matchedBlockIds: ['missing'] }],
        }),
      }),
    ).toThrow(/unknown/i);
  });
});
