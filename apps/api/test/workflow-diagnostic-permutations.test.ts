import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { WorkflowNode } from '@ctr/core';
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

const nodes: WorkflowNode[] = [
  { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
  {
    id: 'model-a',
    type: 'model_turn',
    dependsOn: ['start'],
    config: {
      provider: 'provider-a',
      model: 'reviewer-a',
      modelRevision: 'rev-1',
      context: 'fresh',
      maxOutputTokens: 100,
      timeoutMs: 1000,
      maxCostMicrousd: 100,
    },
  },
  {
    id: 'model-b',
    type: 'model_turn',
    dependsOn: ['start'],
    config: {
      provider: 'provider-b',
      model: 'reviewer-b',
      modelRevision: 'rev-7',
      context: 'fresh',
      maxOutputTokens: 100,
      timeoutMs: 1000,
      maxCostMicrousd: 80,
    },
  },
  {
    id: 'review-gate',
    type: 'human',
    dependsOn: ['model-a'],
    config: { requiredRole: 'org_owner_admin', timeoutMs: 1000 },
  },
  {
    id: 'publish-a',
    type: 'publisher',
    dependsOn: ['review-gate'],
    config: { channel: 'github', mode: 'dry_run', timeoutMs: 1000 },
  },
  {
    id: 'publish-b',
    type: 'publisher',
    dependsOn: ['model-b'],
    config: { channel: 'github', mode: 'dry_run', timeoutMs: 1000 },
  },
  { id: 'finish', type: 'finish', dependsOn: ['publish-a', 'publish-b'], config: {} },
];

const document = (orderedNodes: unknown[]) => ({
  schemaVersion: 1,
  key: 'diagnostic-permutations',
  version: 1,
  nodes: orderedNodes,
});

const snapshot: WorkflowTenantPolicySnapshot = {
  tenantId,
  requiredGateTypes: ['human'],
  nodeCostCeilingsMicrousd: { 'model-a': 99 },
  availableModelTurns: [
    { provider: 'provider-a', model: 'reviewer-a', modelRevision: 'rev-1' },
    { provider: 'provider-b', model: 'reviewer-b', modelRevision: 'rev-6' },
  ],
};

function setup(read: WorkflowPolicyReader['read']) {
  const reader = { read: vi.fn(read) };
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: {
      audit: { writeTenant: vi.fn().mockResolvedValue(undefined), writeSecurity: vi.fn() },
      resolve: async () => principal,
    },
    workflowPolicyReader: reader,
  });
  const send = (orderedNodes: unknown[]) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenantId },
      payload: document(orderedNodes),
    });
  return { app, reader, send };
}

function indexedNodeId(path: string[], orderedNodes: typeof nodes): string | undefined {
  if (path[0] !== 'nodes' || !/^\d+$/.test(path[1] ?? '')) return undefined;
  return orderedNodes[Number(path[1])]?.id;
}

describe('workflow diagnostic permutations', () => {
  it('reports coexisting policy errors and resolves paths after node permutation', async () => {
    const h = setup(async () => snapshot);
    try {
      for (const orderedNodes of [
        nodes,
        [nodes[5]!, nodes[2]!, nodes[0]!, nodes[4]!, nodes[6]!, nodes[3]!, nodes[1]!],
      ]) {
        const response = await h.send(orderedNodes);
        const body = response.json();
        expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });
        expect(body).not.toHaveProperty('activation');
        const errors = body.errors as { code: string; path: string[] }[];
        expect(errors.map(({ code }) => code)).toEqual(
          expect.arrayContaining([
            'model_turn_unavailable',
            'node_cost_limit_exceeded',
            'required_gate_not_before_publisher',
          ]),
        );
        const unavailableModel = errors.find(
          ({ code, path }) => code === 'model_turn_unavailable' && path[0] === 'nodes',
        );
        const exceededCost = errors.find(({ code }) => code === 'node_cost_limit_exceeded');
        const publisherGate = errors.find(
          ({ code }) => code === 'required_gate_not_before_publisher',
        );
        expect(indexedNodeId(unavailableModel!.path, orderedNodes as WorkflowNode[])).toBe(
          'model-b',
        );
        expect(indexedNodeId(exceededCost!.path, orderedNodes as WorkflowNode[])).toBe('model-a');
        expect(indexedNodeId(publisherGate!.path, orderedNodes as WorkflowNode[])).toBe(
          'publish-b',
        );
      }
    } finally {
      await h.app.close();
    }
  });

  it('keeps unrelated diagnostics when each individual fault is corrected', async () => {
    const h = setup(async () => snapshot);
    try {
      const unavailableModelFixed = nodes.map((node) =>
        node.id === 'model-b'
          ? { ...node, config: { ...node.config, modelRevision: 'rev-6' } }
          : node,
      );
      const costFixed = nodes.map((node) =>
        node.id === 'model-a' ? { ...node, config: { ...node.config, maxCostMicrousd: 99 } } : node,
      );
      const gateFixed = nodes.map((node) =>
        node.id === 'publish-b' ? { ...node, dependsOn: ['model-b', 'review-gate'] } : node,
      );

      for (const [orderedNodes, absentCode, survivingCodes] of [
        [
          unavailableModelFixed,
          'model_turn_unavailable',
          ['node_cost_limit_exceeded', 'required_gate_not_before_publisher'],
        ],
        [
          costFixed,
          'node_cost_limit_exceeded',
          ['model_turn_unavailable', 'required_gate_not_before_publisher'],
        ],
        [
          gateFixed,
          'required_gate_not_before_publisher',
          ['model_turn_unavailable', 'node_cost_limit_exceeded'],
        ],
      ] as const) {
        const body = (await h.send(orderedNodes)).json();
        expect(body.graphValid).toBe(true);
        const codes = body.errors.map((error: { code: string }) => error.code);
        expect(codes).not.toContain(absentCode);
        for (const code of survivingCodes) expect(codes).toContain(code);
        expect(body.valid).toBe(false);
        expect(body.complete).toBe(false);
      }
    } finally {
      await h.app.close();
    }
  });

  it('skips the policy reader for an invalid graph and reports unavailable policy', async () => {
    const h = setup(async () => snapshot);
    try {
      const invalid = nodes.map((node) =>
        node.id === 'model-b' ? { ...node, dependsOn: ['missing-node'] } : node,
      );
      const body = (await h.send(invalid)).json();
      expect(body).toMatchObject({ valid: false, graphValid: false, complete: false });
      expect(h.reader.read).not.toHaveBeenCalled();
      expect(body.errors.map((error: { code: string }) => error.code)).toContain(
        'mandatory_gates_unavailable',
      );
      expect(body.errors.map((error: { code: string }) => error.code)).not.toContain(
        'model_turn_unavailable',
      );
    } finally {
      await h.app.close();
    }
  });

  it('keeps policy unavailable when the local reader fails', async () => {
    const h = setup(async () => {
      throw new Error('local policy read failed');
    });
    try {
      const body = (await h.send(nodes)).json();
      const codes = body.errors.map((error: { code: string }) => error.code);
      expect(codes).toContain('mandatory_gates_unavailable');
      expect(codes).toContain('budget_policy_unavailable');
      expect(codes).not.toContain('model_turn_unavailable');
      expect(body.valid).toBe(false);
      expect(body.complete).toBe(false);
    } finally {
      await h.app.close();
    }
  });
});
