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
const document = {
  schemaVersion: 1,
  key: 'capture-check',
  version: 1,
  nodes: [
    { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
    {
      id: 'scan',
      type: 'shared_scanner',
      dependsOn: ['start'],
      config: { scanner: 'security', timeoutMs: 1000, maxCostMicrousd: 100 },
    },
    { id: 'end', type: 'finish', dependsOn: ['scan'], config: {} },
  ],
};

function setup(read: WorkflowPolicyReader['read']) {
  const audit = { writeTenant: vi.fn().mockResolvedValue(undefined), writeSecurity: vi.fn() };
  const reader = { read: vi.fn(read) };
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: { audit, resolve: async () => principal },
    workflowPolicyReader: reader,
  });
  const send = () =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenantId },
      payload: document,
    });
  return { app, audit, reader, send };
}

describe('workflow policy capture', () => {
  it('uses the captured gates and preserves authorized audit behavior', async () => {
    let reads = 0;
    const gates = Object.defineProperty([], '0', {
      enumerable: true,
      configurable: true,
      get: () => (reads++ === 0 ? 'human' : 'trigger'),
    });
    Object.defineProperty(gates, 'length', { value: 1 });
    const h = setup(async () => ({
      tenantId,
      requiredGateTypes: gates,
      nodeCostCeilingsMicrousd: { scan: 100 },
    }));
    try {
      const response = await h.send();
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({ code: 'required_gate_missing' }),
      );
      expect(response.json().errors.map((error: { code: string }) => error.code)).not.toContain(
        'mandatory_gates_unavailable',
      );
      expect(h.audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'allow', action: 'workflow_validate' }),
        expect.any(AbortSignal),
      );
    } finally {
      await h.app.close();
    }
  });

  it('cannot raise a node ceiling after validation', async () => {
    let revisionReads = 0;
    let ceilingReads = 0;
    const pin = Object.defineProperties(
      {},
      {
        provider: { enumerable: true, get: () => 'provider-a' },
        model: { enumerable: true, get: () => 'model-a' },
        modelRevision: {
          enumerable: true,
          get: () => (revisionReads++ === 0 ? 'rev-1' : 'rev-2'),
        },
      },
    );
    const ceilings = Object.defineProperty({}, 'scan', {
      enumerable: true,
      get: () => (ceilingReads++ === 0 ? 99 : 1000),
    });
    const h = setup(async () => ({
      tenantId,
      requiredGateTypes: [],
      nodeCostCeilingsMicrousd: ceilings,
      availableModelTurns: [pin as never],
    }));
    try {
      const response = await h.send();
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({ code: 'node_cost_limit_exceeded' }),
      );
      expect(response.json().errors.map((error: { code: string }) => error.code)).not.toContain(
        'mandatory_gates_unavailable',
      );
      expect(h.reader.read).toHaveBeenCalledOnce();
    } finally {
      await h.app.close();
    }
  });

  it('uses the captured complete inventory revision for model diagnostics', async () => {
    let revisionReads = 0;
    const pin = Object.defineProperties(
      {},
      {
        provider: { enumerable: true, get: () => 'provider-a' },
        model: { enumerable: true, get: () => 'shared-name' },
        modelRevision: {
          enumerable: true,
          get: () => (revisionReads++ === 0 ? 'rev-2' : 'rev-1'),
        },
      },
    );
    const h = setup(async () => ({
      tenantId,
      requiredGateTypes: [],
      nodeCostCeilingsMicrousd: {},
      availableModelTurns: [pin as never],
    }));
    try {
      const payload = {
        ...document,
        nodes: [
          document.nodes[0],
          {
            id: 'model',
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
          { ...document.nodes[2], dependsOn: ['model'] },
        ],
      };
      const response = await h.app.inject({
        method: 'POST',
        url: '/workflow-versions/validate',
        headers: { 'x-tenant-id': tenantId },
        payload,
      });
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({ code: 'model_turn_unavailable' }),
      );
    } finally {
      await h.app.close();
    }
  });

  it('treats sparse policy arrays and unreadable properties as unavailable', async () => {
    const sparse: string[] = [];
    sparse.length = 1;
    for (const read of [
      async () => ({ tenantId, requiredGateTypes: sparse, nodeCostCeilingsMicrousd: {} }),
      async () =>
        Object.defineProperty({ requiredGateTypes: [], nodeCostCeilingsMicrousd: {} }, 'tenantId', {
          get: () => {
            throw new Error('private reader detail');
          },
        }) as never,
    ]) {
      const h = setup(read);
      try {
        const response = await h.send();
        const codes = response.json().errors.map((error: { code: string }) => error.code);
        expect(codes).toContain('mandatory_gates_unavailable');
        expect(codes).toContain('budget_policy_unavailable');
        expect(response.body).not.toContain('private reader detail');
      } finally {
        await h.app.close();
      }
    }
  });
});
