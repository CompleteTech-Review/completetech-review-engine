import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import type { AuthorizationAuditStore } from '@ctr/db';
import { buildApp } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import type { WorkflowPolicyReader } from '../src/workflow-validation.js';

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'user-1' },
  actions: ['workflow_validate'],
};

type Node = Record<string, unknown> & { id: string; type: string; dependsOn: string[] };

const trigger: Node = {
  id: 'start',
  type: 'trigger',
  dependsOn: [],
  config: { event: 'pull_request' },
};
const scanner: Node = {
  id: 'scan',
  type: 'shared_scanner',
  dependsOn: ['start'],
  config: { scanner: 'security', timeoutMs: 1000, maxCostMicrousd: 200 },
};
const budgetGate: Node = {
  id: 'budget-check',
  type: 'budget',
  dependsOn: ['scan'],
  config: { maxCostMicrousd: 1000, exhaustion: 'stop_run' },
};
const consensusGate: Node = {
  id: 'consensus-check',
  type: 'consensus',
  dependsOn: ['budget-check', 'model'],
  config: { strategy: 'majority' },
};
const humanGate: Node = {
  id: 'human-check',
  type: 'human',
  dependsOn: ['consensus-check'],
  config: { requiredRole: 'contributor_reviewer', timeoutMs: 1000 },
};
const modelTurn: Node = {
  id: 'model',
  type: 'model_turn',
  dependsOn: ['start'],
  config: {
    provider: 'provider-a',
    model: 'model-a',
    modelRevision: 'rev-1',
    context: 'fresh',
    maxOutputTokens: 100,
    timeoutMs: 1000,
    maxCostMicrousd: 100,
  },
};
const publisher = (dependsOn: string[]): Node => ({
  id: 'publish',
  type: 'publisher',
  dependsOn,
  config: { channel: 'github', mode: 'dry_run', timeoutMs: 1000 },
});
const finish = (dependsOn: string[]): Node => ({
  id: 'end',
  type: 'finish',
  dependsOn,
  config: {},
});

const graphWithNonGateAndPublisher = [
  trigger,
  scanner,
  modelTurn,
  publisher(['scan', 'model']),
  finish(['publish']),
];
const graphWithAllGates = [
  trigger,
  scanner,
  modelTurn,
  budgetGate,
  consensusGate,
  humanGate,
  publisher(['human-check']),
  finish(['publish']),
];

const PARTIAL_POLICY_CODES = [
  'required_gate_missing',
  'required_gate_not_before_publisher',
  'model_turn_unavailable',
  'node_cost_limit_exceeded',
];

function setup(reader?: WorkflowPolicyReader) {
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
  };
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: { audit, resolve: async () => principal },
    ...(reader ? { workflowPolicyReader: reader } : {}),
  });
  const send = (nodes: Node[]) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenantId },
      payload: { schemaVersion: 1, key: 'gate-policy-domain', version: 1, nodes },
    });
  return { app, send };
}

describe('workflow gate policy domain', () => {
  it('treats a policy naming a non-gate node type as unavailable with no partial diagnostics', async () => {
    const reader: WorkflowPolicyReader = {
      read: async () => ({
        tenantId,
        requiredGateTypes: ['shared_scanner'],
        nodeCostCeilingsMicrousd: { scan: 100 },
        availableModelTurns: [],
      }),
    };
    const { app, send } = setup(reader);
    try {
      const response = await send(graphWithNonGateAndPublisher);
      const body = response.json();
      expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });
      const codes = body.errors.map((issue: { code: string }) => issue.code);
      expect(codes).toContain('mandatory_gates_unavailable');
      expect(codes).toContain('budget_policy_unavailable');
      for (const code of PARTIAL_POLICY_CODES) {
        expect(codes).not.toContain(code);
      }
    } finally {
      await app.close();
    }
  });

  it('rejects a mixed list containing valid gate types and a non-gate node type', async () => {
    const reader: WorkflowPolicyReader = {
      read: async () => ({
        tenantId,
        requiredGateTypes: ['budget', 'shared_scanner', 'human'],
        nodeCostCeilingsMicrousd: { scan: 50 },
        availableModelTurns: [],
      }),
    };
    const { app, send } = setup(reader);
    try {
      const response = await send(graphWithNonGateAndPublisher);
      const body = response.json();
      expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });
      const codes = body.errors.map((issue: { code: string }) => issue.code);
      expect(codes).toContain('mandatory_gates_unavailable');
      expect(codes).toContain('budget_policy_unavailable');
      for (const code of PARTIAL_POLICY_CODES) {
        expect(codes).not.toContain(code);
      }
    } finally {
      await app.close();
    }
  });

  it('keeps mandatory gates unavailable when no policy reader is configured', async () => {
    const { app, send } = setup();
    try {
      const response = await send(graphWithNonGateAndPublisher);
      const body = response.json();
      expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });
      const codes = body.errors.map((issue: { code: string }) => issue.code);
      expect(codes).toContain('mandatory_gates_unavailable');
      expect(codes).toContain('budget_policy_unavailable');
      for (const code of PARTIAL_POLICY_CODES) {
        expect(codes).not.toContain(code);
      }
    } finally {
      await app.close();
    }
  });

  it('accepts an empty requiredGateTypes list without certifying activation', async () => {
    const reader: WorkflowPolicyReader = {
      read: async () => ({
        tenantId,
        requiredGateTypes: [],
        nodeCostCeilingsMicrousd: {},
      }),
    };
    const { app, send } = setup(reader);
    try {
      const response = await send(graphWithNonGateAndPublisher);
      const body = response.json();
      expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });
      const codes = body.errors.map((issue: { code: string }) => issue.code);
      expect(codes).not.toContain('mandatory_gates_unavailable');
      expect(codes).not.toContain('required_gate_missing');
      expect(codes).not.toContain('required_gate_not_before_publisher');
    } finally {
      await app.close();
    }
  });

  it('accepts all three mandatory gate types when present before the publisher', async () => {
    const reader: WorkflowPolicyReader = {
      read: async () => ({
        tenantId,
        requiredGateTypes: ['budget', 'consensus', 'human'],
        nodeCostCeilingsMicrousd: {},
      }),
    };
    const { app, send } = setup(reader);
    try {
      const response = await send(graphWithAllGates);
      const body = response.json();
      expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });
      const codes = body.errors.map((issue: { code: string }) => issue.code);
      expect(codes).not.toContain('mandatory_gates_unavailable');
      expect(codes).not.toContain('required_gate_missing');
      expect(codes).not.toContain('required_gate_not_before_publisher');
    } finally {
      await app.close();
    }
  });
});
