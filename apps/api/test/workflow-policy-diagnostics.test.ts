import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import type {
  WorkflowPolicyReader,
  WorkflowTenantPolicySnapshot,
} from '../src/workflow-validation.js';

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'user-1' },
  actions: ['workflow_validate'],
};
const document = {
  schemaVersion: 1,
  key: 'example',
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
const snapshot: WorkflowTenantPolicySnapshot = {
  tenantId,
  requiredGateTypes: ['human'],
  nodeCostCeilingsMicrousd: { scan: 100 },
};

function setup(read: WorkflowPolicyReader['read'], user: VerifiedPrincipal | null = principal) {
  const reader = { read: vi.fn(read) };
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: {
      audit: { writeTenant: vi.fn().mockResolvedValue(undefined), writeSecurity: vi.fn() },
      resolve: async () => user,
    },
    workflowPolicyReader: reader,
  });
  const send = (payload: Record<string, unknown> = document, tenant = tenantId) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenant },
      payload,
    });
  return { app, reader, send };
}

describe('workflow policy diagnostics', () => {
  it('accepts equality at a node ceiling and reports an absent required gate', async () => {
    const h = setup(async () => snapshot);
    try {
      const response = await h.send();
      expect(response.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({ code: 'required_gate_missing', path: ['nodes'] }),
      );
      expect(response.json().errors).not.toContainEqual(
        expect.objectContaining({ code: 'node_cost_limit_exceeded' }),
      );
      expect(response.json().errors.map((issue: { code: string }) => issue.code)).not.toContain(
        'mandatory_gates_unavailable',
      );
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({ code: 'budget_policy_unavailable' }),
      );
    } finally {
      await h.app.close();
    }
  });

  it('reports over-limit node paths without summing costs', async () => {
    const h = setup(async () => ({ ...snapshot, nodeCostCeilingsMicrousd: { scan: 99 } }));
    try {
      const response = await h.send();
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({
          code: 'node_cost_limit_exceeded',
          path: ['nodes', '1', 'config', 'maxCostMicrousd'],
        }),
      );
    } finally {
      await h.app.close();
    }
  });

  it('does not read or evaluate policy for an invalid graph', async () => {
    const h = setup(async () => snapshot);
    try {
      const response = await h.send({
        ...document,
        nodes: [document.nodes[0], { ...document.nodes[2], dependsOn: ['absent'] }],
      });
      expect(response.json()).toMatchObject({ graphValid: false, complete: false });
      expect(h.reader.read).not.toHaveBeenCalled();
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({ code: 'mandatory_gates_unavailable' }),
      );
    } finally {
      await h.app.close();
    }
  });

  it('keeps policy unavailable after a reader failure or another tenant snapshot', async () => {
    for (const read of [
      vi.fn().mockRejectedValue(new Error('private detail')),
      vi.fn().mockResolvedValue({ ...snapshot, tenantId: randomUUID() }),
      vi.fn().mockResolvedValue({ ...snapshot, nodeCostCeilingsMicrousd: { scan: -1 } }),
    ]) {
      const h = setup(read);
      try {
        const response = await h.send();
        expect(response.json().errors.map((issue: { code: string }) => issue.code)).toContain(
          'budget_policy_unavailable',
        );
        expect(response.body).not.toContain('private detail');
      } finally {
        await h.app.close();
      }
    }
  });

  it('does not call the reader for denied authorization', async () => {
    const h = setup(async () => snapshot, { ...principal, actions: [] });
    try {
      expect((await h.send()).statusCode).toBe(403);
      expect(h.reader.read).not.toHaveBeenCalled();
    } finally {
      await h.app.close();
    }
  });
});
