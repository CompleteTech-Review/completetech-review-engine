import { describe, expect, it } from 'vitest';
import { reconcileFrameworkRuleCoverage } from '../src/framework-rule-coverage.js';

const inventory = [
  {
    source: 'platform' as const,
    configurationRef: 'platform-v1',
    ruleIds: ['react/hooks', '@acme/hooks'],
  },
  { source: 'repository' as const, configurationRef: 'repo-v1', ruleIds: ['vue/hooks'] },
];
const selection = {
  snapshot: { baseRepositoryId: '42', headRepositoryId: '43' },
  repositoryConfigRef: 'repo-v1',
  platformConfigRef: 'platform-v1',
};
const execution = { source: 'platform' as const, configurationRef: 'platform-v1' };
const reviewedFiles = ['src/one.tsx', 'src/two.tsx'];
const run = (effectiveSettings: readonly unknown[], diagnostics: readonly unknown[] = []) =>
  reconcileFrameworkRuleCoverage({
    selection,
    inventory,
    execution,
    reviewedFiles,
    effectiveSettings: effectiveSettings as never,
    diagnostics: diagnostics as never,
  });

describe('framework rule coverage', () => {
  it('reconciles exact selected IDs against numeric and named per-file severities', () => {
    const result = run(
      [
        {
          source: 'platform',
          configurationRef: 'platform-v1',
          path: 'src/one.tsx',
          complete: true,
          rules: { 'react/hooks': 0, '@acme/hooks': ['warn', 'custom'] },
        },
        {
          source: 'platform',
          configurationRef: 'platform-v1',
          path: 'src/two.tsx',
          complete: true,
          rules: { 'react/hooks': 'error', '@acme/hooks': 2 },
        },
      ],
      [{ path: 'src/two.tsx', ruleId: 'react/hooks' }],
    );
    expect(result).toMatchObject({
      status: 'complete',
      source: 'platform',
      configurationRef: 'platform-v1',
    });
    if (result.status !== 'complete') throw new Error('expected complete coverage');
    expect(
      result.observations.map(({ path, ruleId, state, diagnosticCount }) => [
        path,
        ruleId,
        state,
        diagnosticCount,
      ]),
    ).toEqual([
      ['src/one.tsx', 'react/hooks', 'disabled', 0],
      ['src/one.tsx', '@acme/hooks', 'ran_without_diagnostics', 0],
      ['src/two.tsx', 'react/hooks', 'ran_with_diagnostics', 1],
      ['src/two.tsx', '@acme/hooks', 'ran_without_diagnostics', 0],
    ]);
  });

  it('keeps missing and unknown settings distinct and reports partial inventories', () => {
    const result = run([
      {
        source: 'platform',
        configurationRef: 'platform-v1',
        path: 'src/one.tsx',
        complete: true,
        rules: { 'react/hooks': 'warn' },
      },
      {
        source: 'platform',
        configurationRef: 'platform-v1',
        path: 'src/two.tsx',
        complete: false,
        rules: { 'react/hooks': 2 },
      },
    ]);
    expect(result.status).toBe('incomplete');
    if (result.status !== 'incomplete') throw new Error('expected incomplete coverage');
    expect(result.observations.map(({ path, ruleId, state }) => [path, ruleId, state])).toEqual([
      ['src/one.tsx', 'react/hooks', 'ran_without_diagnostics'],
      ['src/one.tsx', '@acme/hooks', 'absent'],
      ['src/two.tsx', 'react/hooks', 'ran_without_diagnostics'],
      ['src/two.tsx', '@acme/hooks', 'unknown'],
    ]);
  });

  it('uses same-repository rules and keeps same-suffix plugin rules separate', () => {
    const result = reconcileFrameworkRuleCoverage({
      selection: {
        snapshot: { baseRepositoryId: '42', headRepositoryId: '42' },
        repositoryConfigRef: 'repo-v1',
        platformConfigRef: 'platform-v1',
      },
      inventory,
      execution: { source: 'repository', configurationRef: 'repo-v1' },
      reviewedFiles: ['src/one.tsx'],
      effectiveSettings: [
        {
          source: 'repository',
          configurationRef: 'repo-v1',
          path: 'src/one.tsx',
          complete: true,
          rules: { 'vue/hooks': 1, 'react/hooks': 2 },
        },
      ],
      diagnostics: [],
    });
    expect(result).toMatchObject({ source: 'repository', configurationRef: 'repo-v1' });
    if (result.status !== 'complete') throw new Error('expected complete coverage');
    expect(result.observations).toEqual([
      {
        source: 'repository',
        configurationRef: 'repo-v1',
        path: 'src/one.tsx',
        ruleId: 'vue/hooks',
        state: 'ran_without_diagnostics',
        diagnosticCount: 0,
      },
    ]);
  });

  it('selects the platform inventory on a fork even when a repository reference is present', () => {
    const result = reconcileFrameworkRuleCoverage({
      selection,
      inventory,
      execution,
      reviewedFiles: ['src/one.tsx'],
      effectiveSettings: [
        {
          source: 'platform',
          configurationRef: 'platform-v1',
          path: 'src/one.tsx',
          complete: true,
          rules: { 'react/hooks': 2, '@acme/hooks': 0, 'vue/hooks': 2 },
        },
      ],
      diagnostics: [],
    });
    expect(result).toMatchObject({ source: 'platform', configurationRef: 'platform-v1' });
    if (result.status !== 'complete') throw new Error('expected complete coverage');
    expect(result.observations.map(({ ruleId, state }) => [ruleId, state])).toEqual([
      ['react/hooks', 'ran_without_diagnostics'],
      ['@acme/hooks', 'disabled'],
    ]);
  });

  it('returns unavailable for a stale selected configuration reference', () => {
    const result = reconcileFrameworkRuleCoverage({
      selection,
      inventory: [],
      execution,
      reviewedFiles,
      effectiveSettings: [],
      diagnostics: [],
    });
    expect(result).toEqual({
      status: 'unavailable',
      reason: 'configuration_missing',
      observations: [],
      evidenceLevel: 'static_tool',
      tier: 0,
    });
  });
});
