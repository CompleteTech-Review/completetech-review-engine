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

interface WorkflowNodeFixture {
  id: string;
  type: string;
  dependsOn: string[];
  config: Record<string, unknown>;
}

interface WorkflowDocumentFixture {
  schemaVersion: 1;
  key: string;
  version: number;
  nodes: WorkflowNodeFixture[];
}

function loadExample(name: string): WorkflowDocumentFixture {
  const path = new URL(`../../../docs/examples/${name}`, import.meta.url);
  return JSON.parse(readFileSync(path, 'utf8')) as WorkflowDocumentFixture;
}

function redirectDependency(
  doc: WorkflowDocumentFixture,
  nodeId: string,
  dependsOn: string[],
): WorkflowDocumentFixture {
  return {
    ...doc,
    nodes: doc.nodes.map((node) => (node.id === nodeId ? { ...node, dependsOn } : node)),
  };
}

function reverseNodes(doc: WorkflowDocumentFixture): WorkflowDocumentFixture {
  return { ...doc, nodes: [...doc.nodes].reverse() };
}

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'user-1' },
  actions: ['workflow_validate'],
};

const policySnapshot: WorkflowTenantPolicySnapshot = {
  tenantId,
  requiredGateTypes: [],
  nodeCostCeilingsMicrousd: {},
};

const UNRESOLVED_POLICY_CODES = [
  'tier_mappings_unavailable',
  'independence_unavailable',
  'permissions_unavailable',
  'budget_policy_unavailable',
];

function setup(
  user: VerifiedPrincipal | null = principal,
  options: { failAudit?: boolean; readPolicy?: WorkflowPolicyReader['read'] } = {},
) {
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>(),
  };
  if (options.failAudit) audit.writeTenant.mockRejectedValue(new Error('private audit failure'));
  else audit.writeTenant.mockResolvedValue();
  audit.writeSecurity.mockResolvedValue();
  const policyReader = {
    read: vi.fn<WorkflowPolicyReader['read']>(options.readPolicy ?? (async () => policySnapshot)),
  };
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: { audit, resolve: async () => user },
    workflowPolicyReader: policyReader,
  });
  const send = (payload: WorkflowDocumentFixture, tenant = tenantId) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenant },
      payload,
    });
  return { app, audit, policyReader, send };
}

describe('workflow route graph connectivity', () => {
  it.each(['workflow-document-v1.json', 'workflow-fast-v1.json', 'workflow-balanced-v1.json'])(
    'accepts graph connectivity for reordered %s while keeping certification incomplete',
    async (file) => {
      const { app, audit, policyReader, send } = setup();
      try {
        const response = await send(reverseNodes(loadExample(file)));
        expect(response.statusCode).toBe(200);
        const body = response.json();
        expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });
        expect(body.errors.map((issue: { code: string }) => issue.code)).not.toContain(
          'invalid_document',
        );
        expect(body.errors.map((issue: { code: string }) => issue.code)).toEqual(
          expect.arrayContaining(UNRESOLVED_POLICY_CODES),
        );
        expect(policyReader.read).toHaveBeenCalledTimes(1);
        expect(policyReader.read).toHaveBeenCalledWith(tenantId);
        expect(audit.writeTenant).toHaveBeenCalledWith(
          expect.objectContaining({ outcome: 'allow', action: 'workflow_validate' }),
          expect.any(AbortSignal),
        );
      } finally {
        await app.close();
      }
    },
  );

  it('rejects a detached branch and skips policy reads until reconnected', async () => {
    const { app, audit, policyReader, send } = setup();
    try {
      const base = loadExample('workflow-document-v1.json');
      const detached = redirectDependency(base, 'agreement', ['model-b', 'parallel']);
      const invalid = await send(detached);
      expect(invalid.statusCode).toBe(200);
      expect(invalid.json()).toMatchObject({ valid: false, graphValid: false, complete: false });
      expect(invalid.json().errors).toContainEqual({
        code: 'invalid_document',
        path: ['nodes'],
        message: 'Every node must contribute to the finish node',
      });
      expect(invalid.json().errors.map((issue: { code: string }) => issue.code)).toContain(
        'mandatory_gates_unavailable',
      );
      expect(policyReader.read).not.toHaveBeenCalled();
      expect(audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({ outcome: 'allow', action: 'workflow_validate' }),
        expect.any(AbortSignal),
      );

      const reconnected = reverseNodes(
        redirectDependency(detached, 'agreement', ['model-b', 'correctness']),
      );
      const valid = await send(reconnected);
      expect(valid.statusCode).toBe(200);
      expect(valid.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(valid.json().errors.map((issue: { code: string }) => issue.code)).toEqual(
        expect.arrayContaining(UNRESOLVED_POLICY_CODES),
      );
      expect(policyReader.read).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('rejects a cycle reaching finish and skips policy reads until reconnected', async () => {
    const { app, policyReader, send } = setup();
    try {
      const base = loadExample('workflow-fast-v1.json');
      const cyclic = redirectDependency(base, 'route', ['finish']);
      const invalid = await send(cyclic);
      expect(invalid.statusCode).toBe(200);
      expect(invalid.json()).toMatchObject({ valid: false, graphValid: false, complete: false });
      expect(invalid.json().errors).toContainEqual({
        code: 'invalid_document',
        path: ['nodes'],
        message: 'Workflow dependencies must be acyclic',
      });
      expect(policyReader.read).not.toHaveBeenCalled();

      const restored = reverseNodes(redirectDependency(cyclic, 'route', ['start']));
      const valid = await send(restored);
      expect(valid.statusCode).toBe(200);
      expect(valid.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(valid.json().errors.map((issue: { code: string }) => issue.code)).toEqual(
        expect.arrayContaining(UNRESOLVED_POLICY_CODES),
      );
      expect(policyReader.read).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('rejects an extra root and skips policy reads until reconnected', async () => {
    const { app, policyReader, send } = setup();
    try {
      const base = loadExample('workflow-fast-v1.json');
      const extraRoot = redirectDependency(base, 'route', []);
      const invalid = await send(extraRoot);
      expect(invalid.statusCode).toBe(200);
      expect(invalid.json()).toMatchObject({ valid: false, graphValid: false, complete: false });
      expect(invalid.json().errors).toContainEqual({
        code: 'invalid_document',
        path: ['nodes'],
        message: 'Only the trigger may have no dependencies',
      });
      expect(policyReader.read).not.toHaveBeenCalled();

      const restored = reverseNodes(redirectDependency(extraRoot, 'route', ['start']));
      const valid = await send(restored);
      expect(valid.statusCode).toBe(200);
      expect(valid.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(valid.json().errors.map((issue: { code: string }) => issue.code)).toEqual(
        expect.arrayContaining(UNRESOLVED_POLICY_CODES),
      );
      expect(policyReader.read).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('rejects an unknown dependency reference and skips policy reads until reconnected', async () => {
    const { app, policyReader, send } = setup();
    try {
      const base = loadExample('workflow-balanced-v1.json');
      const unknownRef = redirectDependency(base, 'finish', ['missing-node']);
      const invalid = await send(unknownRef);
      expect(invalid.statusCode).toBe(200);
      expect(invalid.json()).toMatchObject({ valid: false, graphValid: false, complete: false });
      expect(invalid.json().errors).toContainEqual({
        code: 'invalid_document',
        path: ['nodes'],
        message: 'Unknown or self dependency on finish',
      });
      expect(policyReader.read).not.toHaveBeenCalled();

      const restored = reverseNodes(redirectDependency(unknownRef, 'finish', ['verify']));
      const valid = await send(restored);
      expect(valid.statusCode).toBe(200);
      expect(valid.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(valid.json().errors.map((issue: { code: string }) => issue.code)).toEqual(
        expect.arrayContaining(UNRESOLVED_POLICY_CODES),
      );
      expect(policyReader.read).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it('rejects a node downstream of finish both as a cycle and when acyclic', async () => {
    const { app, policyReader, send } = setup();
    try {
      const base = loadExample('workflow-document-v1.json');

      // Redirecting only publish -> end while end still depends on publish forms a cycle reaching finish.
      const cyclicDownstream = redirectDependency(base, 'publish', ['end']);
      const cyclicResponse = await send(cyclicDownstream);
      expect(cyclicResponse.statusCode).toBe(200);
      expect(cyclicResponse.json()).toMatchObject({
        valid: false,
        graphValid: false,
        complete: false,
      });
      expect(cyclicResponse.json().errors).toContainEqual({
        code: 'invalid_document',
        path: ['nodes'],
        message: 'Workflow dependencies must be acyclic',
      });
      expect(policyReader.read).not.toHaveBeenCalled();

      // Moving end's dependency to human places publish strictly downstream of finish without a cycle.
      const acyclicDownstream = redirectDependency(cyclicDownstream, 'end', ['human']);
      const acyclicResponse = await send(acyclicDownstream);
      expect(acyclicResponse.statusCode).toBe(200);
      expect(acyclicResponse.json()).toMatchObject({
        valid: false,
        graphValid: false,
        complete: false,
      });
      expect(acyclicResponse.json().errors).toContainEqual({
        code: 'invalid_document',
        path: ['nodes'],
        message: 'Every node must contribute to the finish node',
      });
      expect(policyReader.read).not.toHaveBeenCalled();

      const restored = reverseNodes(
        redirectDependency(redirectDependency(acyclicDownstream, 'publish', ['human']), 'end', [
          'publish',
        ]),
      );
      const valid = await send(restored);
      expect(valid.statusCode).toBe(200);
      expect(valid.json()).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(valid.json().errors.map((issue: { code: string }) => issue.code)).toEqual(
        expect.arrayContaining(UNRESOLVED_POLICY_CODES),
      );
      expect(policyReader.read).toHaveBeenCalledTimes(1);
    } finally {
      await app.close();
    }
  });

  it.each([
    ['missing identity', null, tenantId, 403],
    ['missing permission', { ...principal, actions: [] }, tenantId, 403],
    ['different tenant', principal, randomUUID(), 403],
  ] as const)(
    'denies %s before connectivity validation or policy reads',
    async (_label, user, tenant, status) => {
      const { app, policyReader, send } = setup(user);
      try {
        const response = await send(loadExample('workflow-fast-v1.json'), tenant);
        expect(response.statusCode).toBe(status);
        expect(response.body).not.toContain('graphValid');
        expect(policyReader.read).not.toHaveBeenCalled();
      } finally {
        await app.close();
      }
    },
  );

  it('fails closed without reading policy when audit persistence fails', async () => {
    const { app, policyReader, send } = setup(principal, { failAudit: true });
    try {
      const response = await send(loadExample('workflow-fast-v1.json'));
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain('private audit failure');
      expect(response.body).not.toContain('graphValid');
      expect(policyReader.read).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  });
});
