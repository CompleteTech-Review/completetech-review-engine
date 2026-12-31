import { describe, expect, it } from 'vitest';
import { admitInfraModuleExecutionBinding } from '../src/infra-module-execution-binding.js';

const scope = {
  tenantId: 'tenant-1',
  installationId: 7,
  repositoryId: 9,
  headSha: 'a'.repeat(40),
};
const target = { modulePath: 'infra/network', workspace: 'production' };
const finding = { id: 'finding-1', headSha: scope.headSha, evidenceLevel: 'static_tool' as const };
const inventoryEntry = {
  ...scope,
  executionId: 'exec-root',
  tool: 'terraform-plan' as const,
  ...target,
};
const result = { ...inventoryEntry, status: 'changes' as const, changedResources: 1 };
const association = {
  ...scope,
  executionId: inventoryEntry.executionId,
  tool: inventoryEntry.tool,
  findingId: finding.id,
  ...target,
  trusted: true,
  reproduction: {
    ...scope,
    executionId: inventoryEntry.executionId,
    findingId: finding.id,
    tool: inventoryEntry.tool,
    ...target,
    verified: true as const,
    method: 'test' as const,
  },
};
const input = {
  scope,
  target,
  finding,
  complete: true,
  executionInventory: [inventoryEntry],
  results: [result],
  associations: [association],
};

describe('InfraSentry module execution binding', () => {
  it('joins independently inventoried executions and exact module/workspace finding evidence', () => {
    const output = admitInfraModuleExecutionBinding(input);
    expect(output.evidenceLevel).toBe('test_reproduced');
    expect(output.evidenceRefs).toEqual(['exec-root']);
    expect(output.results).toEqual([
      {
        executionId: 'exec-root',
        tool: 'terraform-plan',
        modulePath: target.modulePath,
        workspace: target.workspace,
        status: 'changes',
        changedResources: 1,
      },
    ]);
  });

  it('isolates two modules with the same local resource names and the same module in two workspaces', () => {
    const sibling = {
      ...inventoryEntry,
      executionId: 'exec-sibling',
      modulePath: 'infra/database',
    };
    const otherWorkspace = { ...inventoryEntry, executionId: 'exec-staging', workspace: 'staging' };
    const output = admitInfraModuleExecutionBinding({
      ...input,
      executionInventory: [inventoryEntry, sibling, otherWorkspace],
      results: [
        result,
        { ...result, ...sibling, status: 'invalid' },
        { ...result, ...otherWorkspace },
      ],
      associations: [
        association,
        {
          ...association,
          ...sibling,
          executionId: sibling.executionId,
          reproduction: { ...association.reproduction, ...sibling, findingId: finding.id },
        },
        {
          ...association,
          ...otherWorkspace,
          executionId: otherWorkspace.executionId,
          reproduction: { ...association.reproduction, ...otherWorkspace, findingId: finding.id },
        },
      ],
    });
    expect(output.evidenceRefs).toEqual(['exec-root']);
    expect(output.results.map((item) => item.executionId)).toEqual(['exec-root']);
  });

  it('does not let a failing sibling execution reproduce the selected module finding', () => {
    const sibling = {
      ...inventoryEntry,
      executionId: 'exec-sibling',
      modulePath: 'infra/database',
    };
    const output = admitInfraModuleExecutionBinding({
      ...input,
      executionInventory: [sibling],
      results: [{ ...result, ...sibling, status: 'invalid' }],
      associations: [
        {
          ...association,
          ...sibling,
          executionId: sibling.executionId,
          reproduction: { ...association.reproduction, ...sibling, findingId: finding.id },
        },
      ],
    });
    expect(output.evidenceLevel).toBe('static_tool');
    expect(output.evidenceRefs).toEqual([]);
    expect(output.card).toMatch(/No CI evidence is available for module/);
  });

  it('requires a verified, trusted association bound to the selected execution', () => {
    for (const changed of [
      { ...association, trusted: false },
      { ...association, reproduction: undefined },
      { ...association, executionId: 'not-in-inventory' },
    ]) {
      const output = admitInfraModuleExecutionBinding({ ...input, associations: [changed] });
      expect(output.evidenceLevel).toBe('static_tool');
      expect(output.evidenceRefs).toEqual([]);
    }
    expect(() =>
      admitInfraModuleExecutionBinding({
        ...input,
        associations: [{ ...association, workspace: 'staging' }],
      }),
    ).toThrow('Invalid Infra module execution binding');
    expect(() =>
      admitInfraModuleExecutionBinding({
        ...input,
        associations: [
          {
            ...association,
            reproduction: { ...association.reproduction, tool: 'opentofu-plan' },
          },
        ],
      }),
    ).toThrow('Invalid Infra module execution binding');
  });

  it('rejects conflicting execution identities between inventory and normalized summary', () => {
    expect(() =>
      admitInfraModuleExecutionBinding({
        ...input,
        results: [{ ...result, modulePath: 'infra/database' }],
      }),
    ).toThrow('Invalid Infra module execution binding');
    expect(() =>
      admitInfraModuleExecutionBinding({
        ...input,
        executionInventory: [inventoryEntry, { ...inventoryEntry, modulePath: 'infra/database' }],
      }),
    ).toThrow('Invalid Infra module execution binding');
  });

  it('distinguishes missing module evidence from an available successful empty plan', () => {
    const missing = admitInfraModuleExecutionBinding({
      ...input,
      executionInventory: [],
      results: [],
      associations: [],
    });
    expect(missing.card).toMatch(/No CI evidence is available for module/);
    expect(missing.summary).toBe(missing.card);

    const emptyPlan = admitInfraModuleExecutionBinding({
      ...input,
      results: [{ ...result, status: 'no_changes', changedResources: 0 }],
      associations: [],
    });
    expect(emptyPlan.card).toBe('CI evidence is available, but none reproduces this finding.');
    expect(emptyPlan.results).toEqual([
      {
        executionId: 'exec-root',
        tool: 'terraform-plan',
        modulePath: target.modulePath,
        workspace: target.workspace,
        status: 'no_changes',
        changedResources: 0,
      },
    ]);
  });

  it('requires exact repository, installation and reviewed head scope', () => {
    for (const bad of [
      { ...inventoryEntry, repositoryId: 10 },
      { ...inventoryEntry, installationId: 8 },
      { ...inventoryEntry, headSha: 'b'.repeat(40) },
    ]) {
      expect(() =>
        admitInfraModuleExecutionBinding({ ...input, executionInventory: [bad] }),
      ).toThrow('Invalid Infra module execution binding');
    }
  });

  it('preserves stronger existing evidence and reports incomplete missing scope clearly', () => {
    const stronger = admitInfraModuleExecutionBinding({
      ...input,
      finding: { ...finding, evidenceLevel: 'runtime_verified' },
    });
    expect(stronger.evidenceLevel).toBe('runtime_verified');

    const stale = admitInfraModuleExecutionBinding({
      ...input,
      complete: false,
      executionInventory: [],
      results: [],
      associations: [],
    });
    expect(stale.card).toMatch(/No CI evidence is available for module/);
    expect(stale.card).toMatch(/snapshot is incomplete/);
  });
});
