import { describe, expect, it } from 'vitest';
import { resolveFrameworkPluginRules } from '../src/framework-plugin-rule-resolution.js';

const selection = {
  snapshot: { baseRepositoryId: '42', headRepositoryId: '43' },
  repositoryConfigRef: 'repo-v1',
  platformConfigRef: 'platform-v1',
};
const execution = {
  source: 'platform' as const,
  configurationRef: 'platform-v1',
  pluginVersions: { 'eslint-plugin-react': '7.37.0', '@scope/eslint-plugin': '2.0.0' },
};
const pluginInventory = {
  source: 'platform' as const,
  configurationRef: 'platform-v1',
  complete: true,
  coreRuleNames: ['no-undef'],
  aliases: [
    { namespace: 'react', packageName: 'eslint-plugin-react' },
    { namespace: '@scope', packageName: '@scope/eslint-plugin' },
  ],
  plugins: [
    { packageName: 'eslint-plugin-react', version: '7.37.0', ruleNames: ['jsx-uses-react'] },
    { packageName: '@scope/eslint-plugin', version: '2.0.0', ruleNames: ['prefer-x'] },
  ],
};

describe('resolveFrameworkPluginRules', () => {
  it('identifies an upgrade that removed an exported plugin rule', () => {
    const result = resolveFrameworkPluginRules({
      selection,
      inventory: {
        ...pluginInventory,
        plugins: [
          { packageName: 'eslint-plugin-react', version: '8.0.0', ruleNames: ['jsx-uses-react'] },
          pluginInventory.plugins[1]!,
        ],
      },
      execution: {
        ...execution,
        pluginVersions: { ...execution.pluginVersions, 'eslint-plugin-react': '8.0.0' },
      },
      ruleIds: ['react/removed-rule'],
    });
    expect(result).toMatchObject({ status: 'resolved', missingRuleIds: ['react/removed-rule'] });
  });

  it('uses explicit scoped aliases and keeps same local names in distinct namespaces', () => {
    const result = resolveFrameworkPluginRules({
      selection,
      inventory: {
        ...pluginInventory,
        aliases: [
          ...pluginInventory.aliases,
          { namespace: 'other', packageName: 'eslint-plugin-other' },
        ],
        plugins: [
          ...pluginInventory.plugins,
          { packageName: 'eslint-plugin-other', version: '1.0.0', ruleNames: ['prefer-x'] },
        ],
      },
      execution: {
        ...execution,
        pluginVersions: { ...execution.pluginVersions, 'eslint-plugin-other': '1.0.0' },
      },
      ruleIds: ['@scope/prefer-x', 'other/prefer-x', 'no-undef'],
    });
    expect(result).toMatchObject({ status: 'resolved', missingRuleIds: [] });
    if (result.status === 'resolved')
      expect(result.ruleIds).toEqual(['@scope/prefer-x', 'no-undef', 'other/prefer-x']);
  });

  it('selects platform inventory on a fork and rejects mismatched execution provenance', () => {
    const common = { selection, inventory: pluginInventory, ruleIds: ['react/jsx-uses-react'] };
    expect(resolveFrameworkPluginRules({ ...common, execution }).status).toBe('resolved');
    expect(
      resolveFrameworkPluginRules({
        ...common,
        execution: { ...execution, source: 'repository', configurationRef: 'repo-v1' },
      }),
    ).toEqual({ status: 'unavailable', reason: 'execution_mismatch' });
    expect(
      resolveFrameworkPluginRules({
        ...common,
        execution: {
          ...execution,
          pluginVersions: { ...execution.pluginVersions, 'eslint-plugin-react': '7.36.0' },
        },
      }),
    ).toEqual({ status: 'unavailable', reason: 'execution_mismatch' });
  });

  it('keeps missing exports unknown when inventory is incomplete', () => {
    expect(
      resolveFrameworkPluginRules({
        selection,
        inventory: { ...pluginInventory, complete: false },
        execution,
        ruleIds: ['react/not-observed'],
      }),
    ).toEqual({
      status: 'unknown',
      reason: 'incomplete_inventory',
      evidenceCeiling: 'static_tool',
    });
  });

  it('bounds inputs, rejects ambiguous aliases and sorts outputs deterministically', () => {
    const args = {
      selection,
      inventory: pluginInventory,
      execution,
      ruleIds: ['react/nope', 'react/absent'],
    };
    const reversed = resolveFrameworkPluginRules({ ...args, ruleIds: [...args.ruleIds].reverse() });
    expect(reversed).toMatchObject({ missingRuleIds: ['react/absent', 'react/nope'] });
    expect(
      resolveFrameworkPluginRules({
        ...args,
        inventory: {
          ...pluginInventory,
          aliases: [...pluginInventory.aliases, pluginInventory.aliases[0]!],
        },
      }),
    ).toEqual({ status: 'unknown', reason: 'invalid_inventory', evidenceCeiling: 'static_tool' });
    expect(
      resolveFrameworkPluginRules({ ...args, ruleIds: Array(1001).fill('no-undef') }),
    ).toMatchObject({
      status: 'unknown',
      reason: 'invalid_inventory',
    });
  });
});
