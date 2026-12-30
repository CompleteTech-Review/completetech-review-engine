import { describe, expect, it } from 'vitest';
import { projectFrameworkLintEvidence } from '../src/framework-lint-evidence.js';
import {
  selectFrameworkLintRules,
  type FrameworkRuleSetInventoryEntry,
} from '../src/framework-rule-selection.js';

const platformRules: FrameworkRuleSetInventoryEntry = {
  source: 'platform',
  configurationRef: 'platform-v1',
  ruleIds: ['react/hooks'],
};
const repositoryRules: FrameworkRuleSetInventoryEntry = {
  source: 'repository',
  configurationRef: 'repo-v1',
  ruleIds: ['vue/component'],
};
const forkSelection = {
  snapshot: { baseRepositoryId: '42', headRepositoryId: '43' },
  repositoryConfigRef: 'repo-v1',
  platformConfigRef: 'platform-v1',
};
const provenance = { toolName: 'eslint', toolVersion: '10.0', tier: 0 as const };
const changes = [{ path: 'src/a.tsx', lines: [{ start: 3, end: 3 }] }];
const message = (ruleId: string | null, line: number, fatal = false) => ({
  ruleId,
  line,
  severity: 2,
  message: 'synthetic diagnostic',
  ...(fatal ? { fatal: true } : {}),
});
const report = (messages: ReturnType<typeof message>[]) =>
  Buffer.from(
    JSON.stringify([
      {
        filePath: 'src/a.tsx',
        messages,
        errorCount: messages.length,
        warningCount: 0,
        fatalErrorCount: messages.filter((item) => item.fatal).length,
      },
    ]),
  );

describe('framework lint rule selection', () => {
  it('uses platform rules on a fork regardless of its repository reference', () => {
    const resolved = selectFrameworkLintRules({
      selection: forkSelection,
      inventory: [platformRules, repositoryRules],
      execution: { source: 'platform', configurationRef: 'platform-v1' },
    });
    expect(resolved).toEqual({
      status: 'selected',
      source: 'platform',
      configurationRef: 'platform-v1',
      ruleIds: ['react/hooks'],
    });
    if (resolved.status !== 'selected') throw new Error('expected selected rules');
    const evidence = projectFrameworkLintEvidence(
      report([message('react/hooks', 3), message('vue/component', 3)]),
      provenance,
      changes,
      { origin: 'executed', ruleIds: resolved.ruleIds },
    );
    expect(evidence.diagnostics.map(({ name, change }) => [name, change])).toEqual([
      ['react/hooks', 'changed_line'],
    ]);
  });

  it('uses the trusted repository rules for a same-repository example', () => {
    const resolved = selectFrameworkLintRules({
      selection: {
        snapshot: { baseRepositoryId: '42', headRepositoryId: '42' },
        repositoryConfigRef: 'repo-v1',
        platformConfigRef: 'platform-v1',
      },
      inventory: [platformRules, repositoryRules],
      execution: { source: 'repository', configurationRef: 'repo-v1' },
    });
    expect(resolved).toMatchObject({
      status: 'selected',
      source: 'repository',
      ruleIds: ['vue/component'],
    });
  });

  it('returns unavailable for unknown identity, missing or ambiguous rules, and mismatched execution', () => {
    const base = {
      selection: forkSelection,
      inventory: [platformRules, repositoryRules],
      execution: { source: 'platform' as const, configurationRef: 'platform-v1' },
    };
    expect(
      selectFrameworkLintRules({
        ...base,
        selection: { ...forkSelection, snapshot: { baseRepositoryId: '42' } },
      }),
    ).toEqual({ status: 'unavailable', reason: 'repository_identity_unknown' });
    expect(selectFrameworkLintRules({ ...base, inventory: [repositoryRules] })).toEqual({
      status: 'unavailable',
      reason: 'configuration_missing',
    });
    expect(
      selectFrameworkLintRules({ ...base, inventory: [platformRules, platformRules] }),
    ).toEqual({ status: 'unavailable', reason: 'configuration_ambiguous' });
    expect(
      selectFrameworkLintRules({
        ...base,
        execution: { source: 'repository', configurationRef: 'repo-v1' },
      }),
    ).toEqual({ status: 'unavailable', reason: 'execution_mismatch' });
    expect(selectFrameworkLintRules({ ...base, execution: { source: 'platform' } })).toEqual({
      status: 'unavailable',
      reason: 'execution_mismatch',
    });
  });

  it('keeps coinciding platform and repository references in separate namespaces', () => {
    const platformDefault: FrameworkRuleSetInventoryEntry = {
      source: 'platform',
      configurationRef: 'default-v1',
      ruleIds: ['react/hooks'],
    };
    const repositoryDefault: FrameworkRuleSetInventoryEntry = {
      source: 'repository',
      configurationRef: 'default-v1',
      ruleIds: ['vue/component'],
    };
    const selection = { ...forkSelection, platformConfigRef: 'default-v1' };

    expect(
      selectFrameworkLintRules({
        selection,
        inventory: [platformDefault, repositoryDefault],
        execution: { source: 'platform', configurationRef: 'default-v1' },
      }),
    ).toEqual({
      status: 'selected',
      source: 'platform',
      configurationRef: 'default-v1',
      ruleIds: ['react/hooks'],
    });
    expect(
      selectFrameworkLintRules({
        selection,
        inventory: [repositoryDefault],
        execution: { source: 'platform', configurationRef: 'default-v1' },
      }),
    ).toEqual({ status: 'unavailable', reason: 'configuration_missing' });
    expect(
      selectFrameworkLintRules({
        selection,
        inventory: [platformDefault],
        execution: { source: 'repository', configurationRef: 'default-v1' },
      }),
    ).toEqual({ status: 'unavailable', reason: 'execution_mismatch' });
  });

  it('projects fatal parse errors through the real projector with changed-line attribution', () => {
    const resolved = selectFrameworkLintRules({
      selection: forkSelection,
      inventory: [platformRules],
      execution: { source: 'platform', configurationRef: 'platform-v1' },
    });
    if (resolved.status !== 'selected') throw new Error('expected selected rules');
    const evidence = projectFrameworkLintEvidence(
      report([message(null, 3, true)]),
      provenance,
      changes,
      { origin: 'executed', ruleIds: resolved.ruleIds },
    );
    expect(evidence.diagnostics).toEqual([]);
    expect(evidence.parseErrors).toMatchObject([{ status: 'error', change: 'changed_line' }]);
  });
});
