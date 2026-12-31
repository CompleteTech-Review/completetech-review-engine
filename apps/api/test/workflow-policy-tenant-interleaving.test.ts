import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { AuthorizationAuditStore } from '@ctr/db';
import { buildApp } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import type {
  WorkflowPolicyReader,
  WorkflowTenantPolicySnapshot,
} from '../src/workflow-validation.js';

interface WorkflowDocument {
  schemaVersion: 1;
  key: string;
  version: number;
  nodes: Array<{
    id: string;
    type: string;
    dependsOn: string[];
    config: Record<string, unknown>;
  }>;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function example(): WorkflowDocument {
  return JSON.parse(
    readFileSync(
      new URL('../../../docs/examples/workflow-document-v1.json', import.meta.url),
      'utf8',
    ),
  ) as WorkflowDocument;
}

const tenantA = randomUUID();
const tenantB = randomUUID();

function policy(
  tenantId: string,
  requiredGateTypes: string[],
  availableModelTurns: NonNullable<WorkflowTenantPolicySnapshot['availableModelTurns']>,
  nodeCostCeilingsMicrousd: Record<string, number>,
): WorkflowTenantPolicySnapshot {
  return { tenantId, requiredGateTypes, availableModelTurns, nodeCostCeilingsMicrousd };
}

function setup(readPolicy: WorkflowPolicyReader['read']) {
  const principalA: VerifiedPrincipal = {
    tenantId: tenantA,
    actor: { type: 'user', id: 'user-a' },
    actions: ['workflow_validate'],
  };
  const principalB: VerifiedPrincipal = {
    tenantId: tenantB,
    actor: { type: 'user', id: 'user-b' },
    actions: ['workflow_validate'],
  };
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
  };
  const resolve = vi.fn(
    async (request: { headers: Record<string, string | string[] | undefined> }) =>
      request.headers['x-tenant-id'] === tenantA ? principalA : principalB,
  );
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: { audit, resolve },
    workflowPolicyReader: { read: vi.fn(readPolicy) },
  });
  const send = (document: WorkflowDocument, tenantId: string) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenantId },
      payload: document,
    });
  return { app, audit, resolve, send };
}

describe('workflow policy tenant interleaving', () => {
  it('keeps reverse-completing policy snapshots, diagnostics and audit attribution request-local', async () => {
    const gates = new Map<string, ReturnType<typeof deferred<WorkflowTenantPolicySnapshot>>>([
      [tenantA, deferred<WorkflowTenantPolicySnapshot>()],
      [tenantB, deferred<WorkflowTenantPolicySnapshot>()],
    ]);
    const readPolicy = vi.fn((tenantId: string) => gates.get(tenantId)!.promise);
    const { app, audit, resolve, send } = setup(readPolicy);
    try {
      const doc = example();
      const requestA = send(doc, tenantA);
      const requestB = send(doc, tenantB);
      await vi.waitFor(() => expect(readPolicy).toHaveBeenCalledTimes(2));

      // Complete B first to expose any shared mutable policy or result state.
      gates
        .get(tenantB)!
        .resolve(
          policy(
            tenantB,
            ['human', 'consensus'],
            [{ provider: 'mock', model: 'fixture', modelRevision: '1' }],
            { cap: 2_000_000, scan: 50_000 },
          ),
        );
      const responseB = await requestB;
      gates
        .get(tenantA)!
        .resolve(
          policy(
            tenantA,
            ['human', 'budget', 'consensus'],
            [{ provider: 'mock', model: 'other', modelRevision: '9' }],
            { cap: 500_000 },
          ),
        );
      const responseA = await requestA;

      const bodyA = responseA.json();
      const bodyB = responseB.json();
      expect(bodyA).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(bodyB).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(bodyA.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'model_turn_unavailable',
            path: ['nodes', '7', 'config'],
          }),
          expect.objectContaining({
            code: 'model_turn_unavailable',
            path: ['nodes', '8', 'config'],
          }),
          expect.objectContaining({
            code: 'node_cost_limit_exceeded',
            path: ['nodes', '2', 'config', 'maxCostMicrousd'],
          }),
        ]),
      );
      expect(bodyA.errors).not.toContainEqual(
        expect.objectContaining({ code: 'required_gate_missing' }),
      );
      expect(bodyA.errors).not.toContainEqual(
        expect.objectContaining({ path: ['nodes', '3', 'config', 'maxCostMicrousd'] }),
      );
      expect(bodyB.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'node_cost_limit_exceeded',
            path: ['nodes', '3', 'config', 'maxCostMicrousd'],
          }),
        ]),
      );
      expect(bodyB.errors).not.toContainEqual(
        expect.objectContaining({ code: 'required_gate_missing' }),
      );
      expect(bodyB.errors).not.toContainEqual(
        expect.objectContaining({ code: 'model_turn_unavailable' }),
      );
      expect(bodyB.errors).not.toContainEqual(
        expect.objectContaining({ path: ['nodes', '2', 'config', 'maxCostMicrousd'] }),
      );
      expect(bodyA.errors.map((issue: { code: string }) => issue.code)).toContain(
        'budget_policy_unavailable',
      );
      expect(bodyB.errors.map((issue: { code: string }) => issue.code)).toContain(
        'budget_policy_unavailable',
      );
      expect(resolve).toHaveBeenCalledTimes(2);
      expect(readPolicy.mock.calls).toEqual([[tenantA], [tenantB]]);
      expect(
        audit.writeTenant.mock.calls.map(([entry]) => ({
          tenantId: entry.tenantId,
          actor: entry.actor,
          outcome: entry.outcome,
          action: entry.action,
        })),
      ).toEqual(
        expect.arrayContaining([
          {
            tenantId: tenantA,
            actor: { type: 'user', id: 'user-a' },
            outcome: 'allow',
            action: 'workflow_validate',
          },
          {
            tenantId: tenantB,
            actor: { type: 'user', id: 'user-b' },
            outcome: 'allow',
            action: 'workflow_validate',
          },
        ]),
      );
    } finally {
      await app.close();
    }
  });

  it('keeps an unavailable read local and uses a later refreshed snapshot for that tenant', async () => {
    const refreshed = deferred<WorkflowTenantPolicySnapshot>();
    const readPolicy = vi
      .fn<WorkflowPolicyReader['read']>()
      .mockRejectedValueOnce(new Error('private policy detail'))
      .mockImplementationOnce(() => refreshed.promise);
    const { app, send } = setup(readPolicy);
    try {
      const first = await send(example(), tenantA);
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(first.json().errors.map((issue: { code: string }) => issue.code)).toContain(
        'mandatory_gates_unavailable',
      );
      expect(first.body).not.toContain('private policy detail');

      const secondRequest = send(example(), tenantA);
      await vi.waitFor(() => expect(readPolicy).toHaveBeenCalledTimes(2));
      refreshed.resolve(
        policy(tenantA, ['human'], [{ provider: 'mock', model: 'fixture', modelRevision: '1' }], {
          cap: 2_000_000,
          scan: 200_000,
        }),
      );
      const second = await secondRequest;
      expect(second.statusCode).toBe(200);
      expect(second.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(second.json().errors.map((issue: { code: string }) => issue.code)).not.toContain(
        'mandatory_gates_unavailable',
      );
      expect(second.json().errors.map((issue: { code: string }) => issue.code)).toContain(
        'budget_policy_unavailable',
      );
      expect(second.json().errors).not.toContainEqual(
        expect.objectContaining({ code: 'model_turn_unavailable' }),
      );
      expect(second.json().errors).not.toContainEqual(
        expect.objectContaining({ code: 'node_cost_limit_exceeded' }),
      );
      expect(readPolicy.mock.calls).toEqual([[tenantA], [tenantA]]);
    } finally {
      await app.close();
    }
  });

  it('skips policy reads for an invalid graph while retaining the incomplete response', async () => {
    const readPolicy = vi
      .fn<WorkflowPolicyReader['read']>()
      .mockResolvedValue(policy(tenantA, ['human'], [], {}));
    const { app, audit, send } = setup(readPolicy);
    try {
      const invalid = example();
      invalid.nodes[1]!.dependsOn = ['missing'];
      const response = await send(invalid, tenantA);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ valid: false, graphValid: false, complete: false });
      expect(response.json().errors).toContainEqual(
        expect.objectContaining({ code: 'invalid_document', path: ['nodes'] }),
      );
      expect(response.json().errors.map((issue: { code: string }) => issue.code)).toEqual(
        expect.arrayContaining([
          'mandatory_gates_unavailable',
          'tier_mappings_unavailable',
          'independence_unavailable',
          'permissions_unavailable',
          'budget_policy_unavailable',
        ]),
      );
      expect(readPolicy).not.toHaveBeenCalled();
      expect(audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: tenantA,
          outcome: 'allow',
          action: 'workflow_validate',
        }),
        expect.any(AbortSignal),
      );
    } finally {
      await app.close();
    }
  });
});
