import { describe, expect, it } from 'vitest';
import {
  compareFrameworkLintFileRuleLoss,
  type FrameworkLintFileSnapshot,
} from '../src/framework-lint-file-rule-loss.js';
import {
  FRAMEWORK_RULE_OPTION_DRIFT_LIMITS as limits,
  type FrameworkRuleOptionEntry,
} from '../src/framework-rule-option-drift.js';

const a = 'src/A.tsx';
const b = 'src/B.tsx';
const key = { plugin: 'react', ruleId: 'react/jsx-key' };
const hooks = { plugin: 'react-hooks', ruleId: 'react-hooks/exhaustive-deps' };
const custom = { plugin: 'custom', ruleId: 'custom/local' };
const platform = {
  source: 'platform' as const,
  configurationRef: 'shared',
  ruleIds: [key.ruleId, hooks.ruleId],
};
const repository = {
  source: 'repository' as const,
  configurationRef: 'shared',
  ruleIds: [custom.ruleId],
};
const fork = {
  selection: {
    snapshot: { baseRepositoryId: '1', headRepositoryId: '2' },
    platformConfigRef: 'shared',
    repositoryConfigRef: 'shared',
  },
  inventory: [repository, platform],
  execution: { source: 'platform' as const, configurationRef: 'shared' },
};
const files = [a, b].map((file) => ({ file, status: 'complete' as const }));
const pins = [
  { plugin: key.plugin, version: '7.37.0' },
  { plugin: hooks.plugin, version: '5.0.0' },
  { plugin: custom.plugin, version: '1.0.0' },
];
function entry(file: string, rule = key, severity: FrameworkRuleOptionEntry['severity'] = 2) {
  return { file, ...rule, severity };
}

function snapshot(
  entries: readonly FrameworkRuleOptionEntry[],
  overrides: Partial<FrameworkLintFileSnapshot> = {},
): FrameworkLintFileSnapshot {
  return {
    ruleSelection: fork,
    plugins: pins,
    origin: 'executed',
    inventoryComplete: true,
    files,
    entries,
    ...overrides,
  };
}

const removed = { file: a, ...key, severity: 'error', reason: 'removed' };

describe('compareFrameworkLintFileRuleLoss', () => {
  it('finds a transfer despite unchanged per-rule and per-file totals across overrides', () => {
    const before = snapshot([entry(b, hooks, 1), entry(a)]);
    const after = snapshot([entry(a, hooks, 'warn'), entry(b)], {
      ruleSelection: {
        selection: { ...fork.selection, platformConfigRef: 'next' },
        inventory: [{ ...platform, configurationRef: 'next' }],
        execution: { source: 'platform', configurationRef: 'next' },
      },
    });
    const result = compareFrameworkLintFileRuleLoss({ before, after });
    expect(result).toEqual({
      status: 'compared',
      before: fork.execution,
      after: { source: 'platform', configurationRef: 'next' },
      evidenceLevel: 'static_tool',
      losses: [removed, { file: b, ...hooks, severity: 'warn', reason: 'removed' }],
      excluded: [],
      unavailableFiles: [],
    });
    expect(
      compareFrameworkLintFileRuleLoss({
        before: snapshot([entry(a), entry(b, hooks, 1)], {
          files: [...files].reverse(),
          plugins: [...pins].reverse(),
          ruleSelection: { ...fork, inventory: [platform, repository] },
        }),
        after: { ...after, entries: [entry(b), entry(a, hooks, 'warn')] },
      }),
    ).toEqual(result);
    if (result.status !== 'compared') throw new Error('expected comparison');
    for (const value of [result, result.losses, result.losses[0], result.before]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
  });

  it('reports only the affected file when the same rule stays enabled elsewhere', () => {
    const result = compareFrameworkLintFileRuleLoss({
      before: snapshot([entry(a), entry(b), entry(a, hooks)]),
      after: snapshot([entry('./' + b)], { plugins: [pins[0]!] }),
    });
    expect(result).toMatchObject({
      status: 'incomplete',
      losses: [removed],
      excluded: [{ file: a, ...hooks, reason: 'plugin_pin_missing', side: 'after' }],
    });
  });

  it.each([0, 'off'] as const)('distinguishes explicit %s from removal on an empty file', (off) => {
    const result = compareFrameworkLintFileRuleLoss({
      before: snapshot([entry(a), entry(b, key, 'warn'), entry(b, hooks, 0)]),
      after: snapshot([entry(b, key, off)]),
    });
    expect(result).toMatchObject({
      status: 'compared',
      losses: [removed, { file: b, ...key, severity: 'warn', reason: 'explicit_off' }],
    });
  });

  it('ignores added and deleted files, option changes and severity changes that retain coverage', () => {
    const before = snapshot([
      entry(a),
      {
        ...entry(b),
        get options(): never {
          throw new Error('must not read options');
        },
      },
    ]);
    const after = snapshot([entry(b, key, 1), entry('new.tsx', hooks)], {
      files: [files[1]!, { file: 'new.tsx', status: 'complete' }],
    });
    expect(compareFrameworkLintFileRuleLoss({ before, after })).toMatchObject({
      status: 'compared',
      losses: [],
      excluded: [],
      unavailableFiles: [],
    });
  });

  it('resolves explicit trusted aliases before selection, pin lookup and matching', () => {
    const aliases = [{ alias: 'ui', plugin: 'react' }];
    const alias = { plugin: 'ui', ruleId: 'ui/jsx-key' };
    const result = compareFrameworkLintFileRuleLoss({
      before: snapshot([entry(a, alias), entry(b)], { aliases }),
      after: snapshot([entry(a), entry(b, alias, 0)], { aliases }),
    });
    expect(result).toMatchObject({
      status: 'compared',
      losses: [{ ...removed, file: b, reason: 'explicit_off' }],
    });
  });

  it('keeps same-ref fork and trusted repository selections separate, including lookalikes', () => {
    const entries = [
      entry(a),
      entry(a, custom),
      entry(a, { ...key, ruleId: 'react/jsx-key-extra' }),
    ];
    expect(
      compareFrameworkLintFileRuleLoss({
        before: snapshot(entries),
        after: snapshot([]),
      }),
    ).toMatchObject({ status: 'compared', before: fork.execution, losses: [removed] });
    const ruleSelection = {
      ...fork,
      selection: { ...fork.selection, snapshot: { baseRepositoryId: '1', headRepositoryId: '1' } },
      execution: { source: 'repository' as const, configurationRef: 'shared' },
    };
    expect(
      compareFrameworkLintFileRuleLoss({
        before: snapshot(entries, { ruleSelection }),
        after: snapshot([], { ruleSelection }),
      }),
    ).toMatchObject({
      status: 'compared',
      before: ruleSelection.execution,
      losses: [{ ...removed, ...custom }],
    });
  });

  it.each([
    ['configuration_missing', { ...fork, inventory: [repository] }],
    ['configuration_missing', { ...fork, inventory: [{ ...platform, ruleIds: [] }] }],
    ['configuration_ambiguous', { ...fork, inventory: [platform, platform] }],
    ['repository_identity_unknown', { ...fork, selection: { snapshot: {} } }],
    ['execution_mismatch', { ...fork, execution: repository }],
  ] as const)('stops before reading entries on %s', (reason, ruleSelection) => {
    const before = {
      ...snapshot([entry(a)]),
      get entries(): never {
        throw new Error('must select both sides first');
      },
    };
    expect(
      compareFrameworkLintFileRuleLoss({ before, after: snapshot([], { ruleSelection }) }),
    ).toEqual({ status: 'unavailable', side: 'after', reason });
  });

  it.each(['before', 'after'] as const)('requires complete inventories on %s', (side) => {
    for (const missing of ['files', 'entries', 'plugins', 'ruleSelection'] as const) {
      const partial = { ...snapshot([]) };
      delete partial[missing];
      expect(
        compareFrameworkLintFileRuleLoss({
          before: snapshot([entry(a)]),
          after: snapshot([]),
          [side]: partial,
        }),
      ).toMatchObject({ status: 'unavailable', side });
    }
    expect(
      compareFrameworkLintFileRuleLoss({
        before: snapshot([entry(a)]),
        after: snapshot([]),
        [side]: snapshot([], { inventoryComplete: false }),
      }),
    ).toMatchObject({ status: 'unavailable', side });
  });

  it('separates failed extraction on either side from comparable losses', () => {
    const unavailable = { file: b, status: 'unavailable' as const };
    for (const side of ['before', 'after'] as const) {
      const partialFiles = [unavailable, files[0]!];
      expect(
        compareFrameworkLintFileRuleLoss({
          before: snapshot([entry(a), entry(b)], {
            files: side === 'before' ? partialFiles : files,
          }),
          after: snapshot([], { files: side === 'after' ? partialFiles : files }),
        }),
      ).toMatchObject({
        status: 'incomplete',
        losses: [removed],
        unavailableFiles: [{ file: b, side }],
      });
    }
  });

  it('excludes changed or missing pins even for off and absent rules', () => {
    const result = compareFrameworkLintFileRuleLoss({
      before: snapshot([entry(b, hooks), entry(a)]),
      after: snapshot([entry(a, key, 0)], { plugins: [{ plugin: 'react', version: '8.0.0' }] }),
    });
    expect(result).toMatchObject({
      status: 'incomplete',
      losses: [],
      excluded: [
        { file: a, ...key, reason: 'plugin_version_changed' },
        { file: b, ...hooks, reason: 'plugin_pin_missing', side: 'after' },
      ],
    });
    expect(
      compareFrameworkLintFileRuleLoss({
        before: snapshot([entry(a)], { plugins: [] }),
        after: snapshot([]),
      }),
    ).toMatchObject({
      status: 'incomplete',
      losses: [],
      excluded: [{ file: a, ...key, reason: 'plugin_pin_missing', side: 'before' }],
    });
  });

  it('does not infer removal from a change in trusted selection scope', () => {
    expect(
      compareFrameworkLintFileRuleLoss({
        before: snapshot([entry(a)]),
        after: snapshot([], {
          ruleSelection: {
            ...fork,
            inventory: [{ ...platform, ruleIds: [hooks.ruleId] }],
          },
        }),
      }),
    ).toMatchObject({
      status: 'incomplete',
      losses: [],
      excluded: [{ file: a, ...key, reason: 'rule_not_selected' }],
    });
  });

  it.each(['caller_claimed', 'model_inferred'] as const)(
    'keeps %s evidence from either side at model level',
    (origin) => {
      for (const side of ['before', 'after'] as const) {
        const input = { before: snapshot([entry(a)]), after: snapshot([]) };
        input[side] = { ...input[side], origin };
        expect(compareFrameworkLintFileRuleLoss(input)).toMatchObject({
          evidenceLevel: 'model_inferred',
          losses: [removed],
        });
      }
    },
  );

  it('rejects ambiguous identities and malformed rows before filtering', () => {
    const invalid = [
      { files: [files[0]!, files[0]!] },
      { files: [{ file: '../outside.tsx', status: 'complete' }] },
      { entries: [entry('absent.tsx', custom)] },
      { entries: [entry(a, { plugin: 'custom', ruleId: key.ruleId })] },
      {
        ruleSelection: { ...fork, inventory: [{ ...platform, ruleIds: [key.ruleId, key.ruleId] }] },
      },
      { entries: [entry(a, custom, 3 as 2)] },
      { plugins: [...pins, pins[0]!] },
      { aliases: [{ alias: 'react', plugin: 'custom' }] },
      {
        aliases: [{ alias: 'ui', plugin: 'react' }],
        entries: [entry(a), entry(a, { plugin: 'ui', ruleId: 'ui/jsx-key' })],
      },
    ] satisfies Partial<FrameworkLintFileSnapshot>[];
    for (const overrides of invalid) {
      expect(() =>
        compareFrameworkLintFileRuleLoss({
          before: snapshot([], overrides),
          after: snapshot([]),
        }),
      ).toThrow();
    }
  });

  it('bounds sparse and oversized inventories before selection or indexing', () => {
    for (const overrides of [
      { entries: new Array<FrameworkRuleOptionEntry>(2) },
      { entries: Array.from({ length: limits.maxEntries + 1 }, () => entry(a)) },
      { plugins: Array.from({ length: limits.maxPlugins + 1 }, () => pins[0]!) },
      {
        ruleSelection: {
          ...fork,
          inventory: [
            {
              ...platform,
              ruleIds: Array.from({ length: limits.maxEntries + 1 }, () => key.ruleId),
            },
          ],
        },
      },
      { entries: [entry(a, { ...key, ruleId: 'x'.repeat(limits.maxIdentifierLength + 1) })] },
    ]) {
      expect(() =>
        compareFrameworkLintFileRuleLoss({
          before: snapshot([], overrides),
          after: snapshot([]),
        }),
      ).toThrow();
    }
  });
});
