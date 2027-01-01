import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import { WorkflowDocumentSchema, type WorkflowDocument } from '@ctr/core';
import { buildApp } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import type {
  WorkflowPolicyReader,
  WorkflowTenantPolicySnapshot,
} from '../src/workflow-validation.js';

interface ValidationIssue {
  readonly code: string;
  readonly path: readonly string[];
  readonly message: string;
}

interface ValidationResponse {
  readonly valid: boolean;
  readonly graphValid: boolean;
  readonly complete: boolean;
  readonly errors: readonly ValidationIssue[];
}

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'user-1' },
  actions: ['workflow_validate'],
};

const examplesDir = resolve(import.meta.dirname, '../../../docs/examples');

function loadExample(filename: string): WorkflowDocument {
  const raw: unknown = JSON.parse(readFileSync(resolve(examplesDir, filename), 'utf8'));
  return WorkflowDocumentSchema.parse(raw);
}

function enumerateCostBearingTypes(): Set<string> {
  const nodeOptions = WorkflowDocumentSchema.shape.nodes.element.options;
  const costTypes = new Set<string>();
  for (const option of nodeOptions) {
    if ('maxCostMicrousd' in option.shape.config.shape) {
      costTypes.add(option.shape.type.value);
    }
  }
  return costTypes;
}

const baseDocument = loadExample('workflow-document-v1.json');
const costBearingTypes = enumerateCostBearingTypes();

function getCostBearingNodes(doc: WorkflowDocument) {
  return doc.nodes.filter(
    (node): node is WorkflowDocument['nodes'][number] & { config: { maxCostMicrousd: number } } =>
      'maxCostMicrousd' in node.config,
  );
}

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
  const send = (payload: unknown) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenantId },
      payload: payload as Record<string, unknown>,
    });
  return { app, reader, send };
}

function costDiagnostics(body: ValidationResponse): readonly ValidationIssue[] {
  return body.errors.filter((issue) => issue.code === 'node_cost_limit_exceeded');
}

describe('workflow cost-bearing node coverage', () => {
  it('covers every cost-bearing node type enumerated from WorkflowDocumentSchema', async () => {
    const presentCostTypes = new Set(getCostBearingNodes(baseDocument).map((node) => node.type));
    expect(presentCostTypes).toEqual(costBearingTypes);
    expect(presentCostTypes).toEqual(
      new Set([
        'budget',
        'shared_scanner',
        'specialist_agent',
        'model_turn',
        'arbitrator',
        're_review',
      ]),
    );

    const ceilings = Object.fromEntries(
      getCostBearingNodes(baseDocument).map((node) => [node.id, 0]),
    );
    const snapshot: WorkflowTenantPolicySnapshot = {
      tenantId,
      requiredGateTypes: [],
      nodeCostCeilingsMicrousd: ceilings,
    };

    const h = setup(async () => snapshot);
    try {
      const response = await h.send(baseDocument);
      const body = response.json<ValidationResponse>();
      expect(response.statusCode).toBe(200);
      expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });

      const issues = costDiagnostics(body);
      const costNodes = getCostBearingNodes(baseDocument);
      expect(issues).toHaveLength(costNodes.length);
      for (const node of costNodes) {
        const index = baseDocument.nodes.indexOf(node);
        expect(issues).toContainEqual({
          code: 'node_cost_limit_exceeded',
          path: ['nodes', String(index), 'config', 'maxCostMicrousd'],
          message: `Node ${node.id} exceeds its configured cost ceiling.`,
        });
      }
      expect(body.errors.map((issue) => issue.code)).toContain('budget_policy_unavailable');
    } finally {
      await h.app.close();
    }
  });

  it('applies distinct ceilings to parallel siblings and sequential turns including zero and exact equality', async () => {
    const costNodes = getCostBearingNodes(baseDocument);
    const byId = new Map(costNodes.map((node) => [node.id, node]));

    const ceilings: Record<string, number> = {
      // Parallel siblings under `parallel`: one at zero, one at exact equality.
      security: 0,
      correctness: byId.get('correctness')!.config.maxCostMicrousd,
      // Sequential continued turns: first exceeded by 1, second at exact equality.
      'model-a': byId.get('model-a')!.config.maxCostMicrousd - 1,
      'model-b': byId.get('model-b')!.config.maxCostMicrousd,
      // Remaining cost-bearing nodes: mixed equality, exceeded by 1, and zero.
      cap: byId.get('cap')!.config.maxCostMicrousd,
      scan: byId.get('scan')!.config.maxCostMicrousd - 1,
      resolve: 0,
      rerun: byId.get('rerun')!.config.maxCostMicrousd,
    };
    const expectedExceeded = ['security', 'model-a', 'scan', 'resolve'];

    const snapshot: WorkflowTenantPolicySnapshot = {
      tenantId,
      requiredGateTypes: ['human'],
      nodeCostCeilingsMicrousd: ceilings,
      availableModelTurns: [{ provider: 'mock', model: 'fixture', modelRevision: '1' }],
    };

    const h = setup(async () => snapshot);
    try {
      const response = await h.send(baseDocument);
      const body = response.json<ValidationResponse>();
      expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });

      const issues = costDiagnostics(body);
      expect(issues).toHaveLength(expectedExceeded.length);
      for (const id of expectedExceeded) {
        const index = baseDocument.nodes.findIndex((node) => node.id === id);
        expect(issues).toContainEqual({
          code: 'node_cost_limit_exceeded',
          path: ['nodes', String(index), 'config', 'maxCostMicrousd'],
          message: `Node ${id} exceeds its configured cost ceiling.`,
        });
      }
      expect(body.errors.map((issue) => issue.code)).not.toContain('required_gate_missing');
      expect(body.errors.map((issue) => issue.code)).not.toContain('model_turn_unavailable');
      expect(body.errors.map((issue) => issue.code)).toContain('budget_policy_unavailable');
    } finally {
      await h.app.close();
    }
  });

  it('tracks exact node IDs and current config paths after reordering independent of dependency order', async () => {
    const costNodes = getCostBearingNodes(baseDocument);
    const byId = new Map(costNodes.map((node) => [node.id, node]));

    const ceilings: Record<string, number> = {
      cap: byId.get('cap')!.config.maxCostMicrousd - 1,
      scan: byId.get('scan')!.config.maxCostMicrousd,
      security: byId.get('security')!.config.maxCostMicrousd,
      correctness: 0,
      'model-a': byId.get('model-a')!.config.maxCostMicrousd,
      'model-b': byId.get('model-b')!.config.maxCostMicrousd - 1,
      resolve: byId.get('resolve')!.config.maxCostMicrousd - 1,
      rerun: 0,
    };
    const expectedExceeded = ['cap', 'correctness', 'model-b', 'resolve', 'rerun'];

    // Reverse the entire document so leaves and dependents precede roots and dependencies.
    const reordered: WorkflowDocument = WorkflowDocumentSchema.parse({
      ...baseDocument,
      nodes: [...baseDocument.nodes].reverse(),
    });

    const snapshot: WorkflowTenantPolicySnapshot = {
      tenantId,
      requiredGateTypes: [],
      nodeCostCeilingsMicrousd: ceilings,
    };

    const h = setup(async () => snapshot);
    try {
      const originalResponse = await h.send(baseDocument);
      const reorderedResponse = await h.send(reordered);

      const originalBody = originalResponse.json<ValidationResponse>();
      const reorderedBody = reorderedResponse.json<ValidationResponse>();

      expect(originalBody).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(reorderedBody).toMatchObject({ valid: false, graphValid: true, complete: false });

      const originalIssues = costDiagnostics(originalBody);
      const reorderedIssues = costDiagnostics(reorderedBody);

      expect(originalIssues).toHaveLength(expectedExceeded.length);
      expect(reorderedIssues).toHaveLength(expectedExceeded.length);

      expect(new Set(reorderedIssues.map((issue) => issue.message))).toEqual(
        new Set(originalIssues.map((issue) => issue.message)),
      );

      for (const id of expectedExceeded) {
        const reorderedIndex = reordered.nodes.findIndex((node) => node.id === id);
        const originalIndex = baseDocument.nodes.findIndex((node) => node.id === id);
        expect(reorderedIndex).not.toBe(originalIndex);
        expect(reorderedIssues).toContainEqual({
          code: 'node_cost_limit_exceeded',
          path: ['nodes', String(reorderedIndex), 'config', 'maxCostMicrousd'],
          message: `Node ${id} exceeds its configured cost ceiling.`,
        });
      }
    } finally {
      await h.app.close();
    }
  });

  it('preserves diagnostics when unconfigured ceiling, missing mandatory gate, unavailable model and exceeded ceilings occur together', async () => {
    const costNodes = getCostBearingNodes(baseDocument);
    const byId = new Map(costNodes.map((node) => [node.id, node]));

    // Remove the `human` gate node and reconnect `publish` to `rerun` so the graph stays valid.
    const withoutHuman: WorkflowDocument = WorkflowDocumentSchema.parse({
      ...baseDocument,
      nodes: baseDocument.nodes
        .filter((node) => node.id !== 'human')
        .map((node) => (node.id === 'publish' ? { ...node, dependsOn: ['rerun'] } : node)),
    });

    // Omit `scan` (no configured ceiling), exceed `security` and `model-b`, keep others equal.
    const ceilings: Record<string, number> = {
      cap: byId.get('cap')!.config.maxCostMicrousd,
      security: 0,
      correctness: byId.get('correctness')!.config.maxCostMicrousd,
      'model-a': byId.get('model-a')!.config.maxCostMicrousd,
      'model-b': byId.get('model-b')!.config.maxCostMicrousd - 1,
      resolve: byId.get('resolve')!.config.maxCostMicrousd,
      rerun: byId.get('rerun')!.config.maxCostMicrousd,
    };

    const snapshot: WorkflowTenantPolicySnapshot = {
      tenantId,
      requiredGateTypes: ['human'],
      nodeCostCeilingsMicrousd: ceilings,
      // Mismatched revision marks both `model-a` and `model-b` unavailable.
      availableModelTurns: [{ provider: 'mock', model: 'fixture', modelRevision: '2' }],
    };

    const h = setup(async () => snapshot);
    try {
      const response = await h.send(withoutHuman);
      const body = response.json<ValidationResponse>();
      expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });

      const issues = costDiagnostics(body);
      expect(issues).toHaveLength(2);
      for (const id of ['security', 'model-b']) {
        const index = withoutHuman.nodes.findIndex((node) => node.id === id);
        expect(issues).toContainEqual({
          code: 'node_cost_limit_exceeded',
          path: ['nodes', String(index), 'config', 'maxCostMicrousd'],
          message: `Node ${id} exceeds its configured cost ceiling.`,
        });
      }
      expect(issues.some((issue) => issue.message.includes('Node scan '))).toBe(false);

      expect(body.errors).toContainEqual(
        expect.objectContaining({ code: 'required_gate_missing', path: ['nodes'] }),
      );
      for (const id of ['model-a', 'model-b']) {
        const index = withoutHuman.nodes.findIndex((node) => node.id === id);
        expect(body.errors).toContainEqual(
          expect.objectContaining({
            code: 'model_turn_unavailable',
            path: ['nodes', String(index), 'config'],
          }),
        );
      }

      const codes = body.errors.map((issue) => issue.code);
      expect(codes).toContain('tier_mappings_unavailable');
      expect(codes).toContain('independence_unavailable');
      expect(codes).toContain('permissions_unavailable');
      expect(codes).toContain('budget_policy_unavailable');
      expect(codes).not.toContain('mandatory_gates_unavailable');
    } finally {
      await h.app.close();
    }
  });

  it('skips the policy reader when graph validation fails and keeps budget policy unavailable', async () => {
    const invalidDocument = {
      ...baseDocument,
      nodes: baseDocument.nodes.map((node) =>
        node.id === 'agreement' ? { ...node, dependsOn: ['model-b', 'missing-node'] } : node,
      ),
    };
    const snapshot: WorkflowTenantPolicySnapshot = {
      tenantId,
      requiredGateTypes: ['human'],
      nodeCostCeilingsMicrousd: Object.fromEntries(
        getCostBearingNodes(baseDocument).map((node) => [node.id, 0]),
      ),
    };

    const h = setup(async () => snapshot);
    try {
      const response = await h.send(invalidDocument);
      const body = response.json<ValidationResponse>();
      expect(body).toMatchObject({ valid: false, graphValid: false, complete: false });
      expect(h.reader.read).not.toHaveBeenCalled();
      expect(costDiagnostics(body)).toHaveLength(0);
      expect(body.errors.map((issue) => issue.code)).toContain('mandatory_gates_unavailable');
      expect(body.errors.map((issue) => issue.code)).toContain('budget_policy_unavailable');
    } finally {
      await h.app.close();
    }
  });

  it('keeps activation incomplete when all per-node ceilings, gates and models pass', async () => {
    const snapshot: WorkflowTenantPolicySnapshot = {
      tenantId,
      requiredGateTypes: ['human', 'budget', 'consensus'],
      nodeCostCeilingsMicrousd: Object.fromEntries(
        getCostBearingNodes(baseDocument).map((node) => [node.id, node.config.maxCostMicrousd]),
      ),
      availableModelTurns: [{ provider: 'mock', model: 'fixture', modelRevision: '1' }],
    };

    const h = setup(async () => snapshot);
    try {
      const response = await h.send(baseDocument);
      const body = response.json<ValidationResponse>();
      expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(costDiagnostics(body)).toHaveLength(0);
      const codes = body.errors.map((issue) => issue.code);
      expect(codes).not.toContain('required_gate_missing');
      expect(codes).not.toContain('model_turn_unavailable');
      expect(codes).not.toContain('mandatory_gates_unavailable');
      expect(codes).toContain('budget_policy_unavailable');
      expect(codes).toContain('tier_mappings_unavailable');
      expect(codes).toContain('independence_unavailable');
      expect(codes).toContain('permissions_unavailable');
    } finally {
      await h.app.close();
    }
  });

  it('does not call the policy reader when authorization is denied', async () => {
    const h = setup(
      async () => ({
        tenantId,
        requiredGateTypes: [],
        nodeCostCeilingsMicrousd: {},
      }),
      { ...principal, actions: [] },
    );
    try {
      const response = await h.send(baseDocument);
      expect(response.statusCode).toBe(403);
      expect(h.reader.read).not.toHaveBeenCalled();
    } finally {
      await h.app.close();
    }
  });
});
