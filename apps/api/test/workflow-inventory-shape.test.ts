import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import type { WorkflowPolicyReader } from '../src/workflow-validation.js';

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'user-1' },
  actions: ['workflow_validate'],
};
const pin = (modelRevision: string) => ({
  provider: 'provider-a',
  model: 'shared-name',
  modelRevision,
});
const payload = {
  schemaVersion: 1,
  key: 'inventory-shape',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'first',
      type: 'model_turn',
      dependsOn: ['start'],
      config: {
        provider: 'provider-a',
        model: 'shared-name',
        modelRevision: 'rev-1',
        context: 'fresh',
        maxOutputTokens: 100,
        timeoutMs: 1000,
        maxCostMicrousd: 100,
      },
    },
    {
      id: 'second',
      type: 'model_turn',
      dependsOn: ['first'],
      config: {
        provider: 'provider-a',
        model: 'shared-name',
        modelRevision: 'rev-2',
        context: 'fresh',
        maxOutputTokens: 100,
        timeoutMs: 1000,
        maxCostMicrousd: 100,
      },
    },
    { id: 'end', type: 'finish', dependsOn: ['second'], config: {} },
  ],
};

function setup(availableModelTurns: unknown) {
  const reader: WorkflowPolicyReader = {
    read: vi.fn(async () => ({
      tenantId,
      requiredGateTypes: [],
      nodeCostCeilingsMicrousd: {},
      availableModelTurns: availableModelTurns as never,
    })),
  };
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: {
      audit: { writeTenant: vi.fn().mockResolvedValue(undefined), writeSecurity: vi.fn() },
      resolve: async () => principal,
    },
    workflowPolicyReader: reader,
  });
  return {
    app,
    send: () =>
      app.inject({
        method: 'POST',
        url: '/workflow-versions/validate',
        headers: { 'x-tenant-id': tenantId },
        payload,
      }),
  };
}

describe('workflow model inventory pin shape', () => {
  it('marks malformed inventories unavailable without per-node availability claims', async () => {
    const inheritedProvider = Object.create({ provider: 'provider-a' }) as Record<string, unknown>;
    inheritedProvider.model = 'shared-name';
    inheritedProvider.modelRevision = 'rev-1';
    inheritedProvider.other = 'unrelated';

    const nonenumerableProvider = Object.defineProperties(
      {},
      {
        provider: { value: 'provider-a' },
        model: { value: 'shared-name', enumerable: true },
        modelRevision: { value: 'rev-1', enumerable: true },
      },
    );

    const extraField = { ...pin('rev-1'), other: 'unrelated' };
    const duplicatePins = [pin('rev-1'), pin('rev-1')];

    for (const inventory of [
      [inheritedProvider],
      [nonenumerableProvider],
      [extraField],
      duplicatePins,
    ]) {
      const h = setup(inventory);
      try {
        const response = await h.send();
        const result = response.json();
        const codes = result.errors.map((error: { code: string }) => error.code);
        expect(result.graphValid).toBe(true);
        expect(result.complete).toBe(false);
        expect(codes).toContain('mandatory_gates_unavailable');
        expect(codes).toContain('budget_policy_unavailable');
        expect(codes).not.toContain('model_turn_unavailable');
      } finally {
        await h.app.close();
      }
    }
  });

  it('accepts reordered exact fields and distinct revisions for one model', async () => {
    const reordered = Object.fromEntries([
      ['modelRevision', 'rev-1'],
      ['provider', 'provider-a'],
      ['model', 'shared-name'],
    ]);
    const h = setup([reordered, pin('rev-2')]);
    try {
      const response = await h.send();
      const result = response.json();
      const codes = result.errors.map((error: { code: string }) => error.code);
      expect(result.graphValid).toBe(true);
      expect(result.complete).toBe(false);
      expect(codes).not.toContain('mandatory_gates_unavailable');
      expect(codes).not.toContain('model_turn_unavailable');
    } finally {
      await h.app.close();
    }
  });
});
