import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { AuthorizationAuditStore } from '@ctr/db';
import { buildApp } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import type {
  WorkflowPolicyReader,
  WorkflowTenantPolicySnapshot,
} from '../src/workflow-validation.js';

interface WorkflowNode {
  id: string;
  type: string;
  dependsOn: string[];
  config: Record<string, unknown>;
}

interface WorkflowDocument {
  schemaVersion: 1;
  key: string;
  version: number;
  nodes: WorkflowNode[];
}

interface Diagnostic {
  code: string;
  path: string[];
  message: string;
}

interface ValidateResponse {
  valid: boolean;
  graphValid: boolean;
  complete: boolean;
  errors: Diagnostic[];
}

const ALWAYS_UNAVAILABLE_CODES = [
  'tier_mappings_unavailable',
  'independence_unavailable',
  'permissions_unavailable',
  'budget_policy_unavailable',
] as const;

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'repair-replay-user' },
  actions: ['workflow_validate'],
};
const unauthorizedPrincipal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'no-grant-user' },
  actions: [],
};

const fixedPolicy: WorkflowTenantPolicySnapshot = {
  tenantId,
  requiredGateTypes: ['budget'],
  availableModelTurns: [{ provider: 'mock', model: 'fixture', modelRevision: '2' }],
  nodeCostCeilingsMicrousd: { model: 100_000 },
};

function initialDocument(): WorkflowDocument {
  return {
    schemaVersion: 1,
    key: 'repair-replay',
    version: 1,
    nodes: [
      {
        id: 'start',
        type: 'trigger',
        dependsOn: [],
        config: { event: 'pull_request' },
      },
      {
        id: 'budget-gate',
        type: 'budget',
        dependsOn: ['start'],
        config: { maxCostMicrousd: 500_000, exhaustion: 'stop_run' },
      },
      {
        id: 'model',
        type: 'model_turn',
        dependsOn: ['budget-gate'],
        config: {
          provider: 'mock',
          model: 'fixture',
          modelRevision: '1',
          context: 'fresh',
          maxOutputTokens: 1000,
          timeoutMs: 10_000,
          maxCostMicrousd: 200_000,
        },
      },
      {
        id: 'publish',
        type: 'publisher',
        dependsOn: ['start'],
        config: { channel: 'github', mode: 'dry_run', timeoutMs: 5_000 },
      },
      {
        id: 'end',
        type: 'finish',
        dependsOn: ['model', 'publish'],
        config: {},
      },
    ],
  };
}

function resolveAtPath(root: unknown, path: readonly string[]): unknown {
  let current: unknown = root;
  for (const segment of path) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) {
        throw new Error(`Invalid array segment "${segment}" in path ${JSON.stringify(path)}`);
      }
      current = current[index];
    } else if (typeof current === 'object' && current !== null && segment in current) {
      current = (current as Record<string, unknown>)[segment];
    } else {
      throw new Error(`Cannot resolve segment "${segment}" in path ${JSON.stringify(path)}`);
    }
  }
  return current;
}

function findDiagnostic(errors: readonly Diagnostic[], code: string): Diagnostic {
  const match = errors.find((issue) => issue.code === code);
  expect(match, `expected diagnostic ${code}`).toBeDefined();
  return match!;
}

function setup(activePrincipal: VerifiedPrincipal = principal) {
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
  };
  const resolve = vi.fn(async () => activePrincipal);
  const readPolicy = vi.fn<WorkflowPolicyReader['read']>(async () => fixedPolicy);
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: { audit, resolve },
    workflowPolicyReader: { read: readPolicy },
  });
  const send = (document: WorkflowDocument) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenantId },
      payload: document,
    });
  return { app, audit, resolve, readPolicy, send };
}

function expectAuditCalls(
  audit: ReturnType<typeof setup>['audit'],
  resolve: ReturnType<typeof setup>['resolve'],
  expectedCount: number,
  expectedOutcome: 'allow' | 'deny',
  expectedActor: VerifiedPrincipal['actor'],
): void {
  expect(resolve).toHaveBeenCalledTimes(expectedCount);
  expect(audit.writeTenant).toHaveBeenCalledTimes(expectedCount);
  expect(audit.writeSecurity).not.toHaveBeenCalled();
  for (const [entry] of audit.writeTenant.mock.calls) {
    expect(entry).toMatchObject({
      tenantId,
      actor: expectedActor,
      action: 'workflow_validate',
      outcome: expectedOutcome,
    });
  }
}

describe('workflow policy repair replay', () => {
  it('clears one diagnostic per targeted repair and skips policy reads when a repair breaks the graph', async () => {
    const { app, audit, resolve, readPolicy, send } = setup();
    try {
      // 1. Initial structurally valid graph with all three policy violations.
      const step1Doc = initialDocument();
      const step1Res = await send(step1Doc);
      expect(step1Res.statusCode).toBe(200);
      const step1 = step1Res.json<ValidateResponse>();
      expect(step1).toMatchObject({ valid: false, graphValid: true, complete: false });

      const modelErr1 = findDiagnostic(step1.errors, 'model_turn_unavailable');
      const costErr1 = findDiagnostic(step1.errors, 'node_cost_limit_exceeded');
      const gateErr1 = findDiagnostic(step1.errors, 'required_gate_not_before_publisher');

      expect(modelErr1.path).toEqual(['nodes', '2', 'config']);
      expect(costErr1.path).toEqual(['nodes', '2', 'config', 'maxCostMicrousd']);
      expect(gateErr1.path).toEqual(['nodes', '3', 'dependsOn']);

      expect(resolveAtPath(step1Doc, modelErr1.path)).toMatchObject({
        provider: 'mock',
        model: 'fixture',
        modelRevision: '1',
      });
      expect(resolveAtPath(step1Doc, costErr1.path)).toBe(200_000);
      expect(resolveAtPath(step1Doc, gateErr1.path)).toEqual(['start']);

      const step1Codes = step1.errors.map((issue) => issue.code);
      expect(step1Codes).toEqual(expect.arrayContaining([...ALWAYS_UNAVAILABLE_CODES]));
      expect(step1Codes).not.toContain('mandatory_gates_unavailable');
      expect(step1Codes).not.toContain('required_gate_missing');
      expect(readPolicy).toHaveBeenCalledTimes(1);
      expect(readPolicy).toHaveBeenLastCalledWith(tenantId);
      expectAuditCalls(audit, resolve, 1, 'allow', principal.actor);

      // 2. Repair only the model revision pin using the returned location.
      const step2Doc = structuredClone(step1Doc);
      const modelConfigAtPath = resolveAtPath(step2Doc, modelErr1.path) as Record<string, unknown>;
      modelConfigAtPath.modelRevision = '2';

      const step2Res = await send(step2Doc);
      expect(step2Res.statusCode).toBe(200);
      const step2 = step2Res.json<ValidateResponse>();
      expect(step2).toMatchObject({ valid: false, graphValid: true, complete: false });

      const step2Codes = step2.errors.map((issue) => issue.code);
      expect(step2Codes).not.toContain('model_turn_unavailable');
      expect(step2Codes).toEqual(expect.arrayContaining([...ALWAYS_UNAVAILABLE_CODES]));
      expect(step2Codes).not.toContain('mandatory_gates_unavailable');

      const costErr2 = findDiagnostic(step2.errors, 'node_cost_limit_exceeded');
      const gateErr2 = findDiagnostic(step2.errors, 'required_gate_not_before_publisher');
      expect(resolveAtPath(step2Doc, costErr2.path)).toBe(200_000);
      expect(resolveAtPath(step2Doc, gateErr2.path)).toEqual(['start']);
      expect(readPolicy).toHaveBeenCalledTimes(2);
      expect(readPolicy).toHaveBeenLastCalledWith(tenantId);
      expectAuditCalls(audit, resolve, 2, 'allow', principal.actor);

      // 3. Repair only the node cost ceiling to its exact limit.
      const step3Doc = structuredClone(step2Doc);
      const costParentPath = costErr2.path.slice(0, -1);
      const costKey = costErr2.path[costErr2.path.length - 1]!;
      (resolveAtPath(step3Doc, costParentPath) as Record<string, unknown>)[costKey] = 100_000;

      const step3Res = await send(step3Doc);
      expect(step3Res.statusCode).toBe(200);
      const step3 = step3Res.json<ValidateResponse>();
      expect(step3).toMatchObject({ valid: false, graphValid: true, complete: false });

      const step3Codes = step3.errors.map((issue) => issue.code);
      expect(step3Codes).not.toContain('model_turn_unavailable');
      expect(step3Codes).not.toContain('node_cost_limit_exceeded');
      expect(step3Codes).toEqual(expect.arrayContaining([...ALWAYS_UNAVAILABLE_CODES]));
      expect(step3Codes).not.toContain('mandatory_gates_unavailable');

      const gateErr3 = findDiagnostic(step3.errors, 'required_gate_not_before_publisher');
      expect(resolveAtPath(step3Doc, gateErr3.path)).toEqual(['start']);
      expect(readPolicy).toHaveBeenCalledTimes(3);
      expect(readPolicy).toHaveBeenLastCalledWith(tenantId);
      expectAuditCalls(audit, resolve, 3, 'allow', principal.actor);

      // 4. Repair only publisher ancestry so it transitively depends on the budget gate.
      const step4Doc = structuredClone(step3Doc);
      const gateParentPath = gateErr3.path.slice(0, -1);
      const gateKey = gateErr3.path[gateErr3.path.length - 1]!;
      (resolveAtPath(step4Doc, gateParentPath) as Record<string, unknown>)[gateKey] = ['model'];

      const step4Res = await send(step4Doc);
      expect(step4Res.statusCode).toBe(200);
      const step4 = step4Res.json<ValidateResponse>();
      expect(step4).toMatchObject({ valid: false, graphValid: true, complete: false });

      const step4Codes = step4.errors.map((issue) => issue.code);
      expect(step4Codes).not.toContain('model_turn_unavailable');
      expect(step4Codes).not.toContain('node_cost_limit_exceeded');
      expect(step4Codes).not.toContain('required_gate_not_before_publisher');
      expect(step4Codes).not.toContain('mandatory_gates_unavailable');
      expect(step4Codes).toEqual(expect.arrayContaining([...ALWAYS_UNAVAILABLE_CODES]));
      expect(readPolicy).toHaveBeenCalledTimes(4);
      expect(readPolicy).toHaveBeenLastCalledWith(tenantId);
      expectAuditCalls(audit, resolve, 4, 'allow', principal.actor);

      // 5. A repair that breaks graph validity skips policy reads and restores mandatory_gates_unavailable.
      const step5Doc = structuredClone(step4Doc);
      (resolveAtPath(step5Doc, gateParentPath) as Record<string, unknown>)[gateKey] = [
        'missing-node',
      ];

      const step5Res = await send(step5Doc);
      expect(step5Res.statusCode).toBe(200);
      const step5 = step5Res.json<ValidateResponse>();
      expect(step5).toMatchObject({ valid: false, graphValid: false, complete: false });

      const step5Codes = step5.errors.map((issue) => issue.code);
      expect(step5Codes).toContain('invalid_document');
      expect(step5Codes).toContain('mandatory_gates_unavailable');
      expect(step5Codes).toEqual(expect.arrayContaining([...ALWAYS_UNAVAILABLE_CODES]));
      expect(step5Codes).not.toContain('model_turn_unavailable');
      expect(step5Codes).not.toContain('node_cost_limit_exceeded');
      expect(step5Codes).not.toContain('required_gate_not_before_publisher');
      expect(readPolicy).toHaveBeenCalledTimes(4);
      expectAuditCalls(audit, resolve, 5, 'allow', principal.actor);
    } finally {
      await app.close();
    }
  });

  it('denies an unauthorized validation request before reading policy and records a deny audit', async () => {
    const { app, audit, resolve, readPolicy, send } = setup(unauthorizedPrincipal);
    try {
      const response = await send(initialDocument());
      expect(response.statusCode).toBe(403);
      expect(readPolicy).not.toHaveBeenCalled();
      expectAuditCalls(audit, resolve, 1, 'deny', unauthorizedPrincipal.actor);
    } finally {
      await app.close();
    }
  });
});
