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

const MAX_HTTP_BODY_BYTES = 256 * 1024;
const MAX_GRAPH_NODES = 128;
const MULTIBYTE_MODEL_REF = 'model-λ-日本語';

const UNRESOLVED_POLICY_CODES = [
  'tier_mappings_unavailable',
  'independence_unavailable',
  'permissions_unavailable',
  'budget_policy_unavailable',
];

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

function buildChainWorkflow(
  nodeCount: number,
  options: {
    gateBeforePublisher?: boolean;
    model?: string;
    maxCostMicrousd?: number;
  } = {},
): WorkflowDocumentFixture {
  const {
    gateBeforePublisher = true,
    model = MULTIBYTE_MODEL_REF,
    maxCostMicrousd = 100,
  } = options;
  const fixedTailCount = 4; // human-gate, publish, finish, last-turn
  const transformCount = nodeCount - 1 - fixedTailCount;
  if (transformCount < 1) throw new Error(`nodeCount must be at least ${fixedTailCount + 2}`);

  const nodes: WorkflowNodeFixture[] = [
    {
      id: 'start',
      type: 'trigger',
      dependsOn: [],
      config: { event: 'pull_request' },
    },
  ];

  let previousId = 'start';
  for (let index = 1; index <= transformCount; index += 1) {
    const id = `step-${index}`;
    nodes.push({
      id,
      type: 'context_transform',
      dependsOn: [previousId],
      config: { transform: 'truncate', maxCharacters: 1000 },
    });
    previousId = id;
  }

  // Place required gate, publisher, and finish near the end of the graph,
  // and keep the model_turn node at the very last array index (nodeCount - 1).
  nodes.push(
    {
      id: 'human-gate',
      type: 'human',
      dependsOn: [previousId],
      config: { requiredRole: 'contributor_reviewer', timeoutMs: 60_000 },
    },
    {
      id: 'publish',
      type: 'publisher',
      dependsOn: [gateBeforePublisher ? 'human-gate' : previousId],
      config: { channel: 'github', mode: 'dry_run', timeoutMs: 30_000 },
    },
    {
      id: 'finish',
      type: 'finish',
      dependsOn: gateBeforePublisher ? ['last-turn'] : ['last-turn', 'human-gate'],
      config: {},
    },
    {
      id: 'last-turn',
      type: 'model_turn',
      dependsOn: ['publish'],
      config: {
        provider: 'mock',
        model,
        modelRevision: '1',
        context: 'fresh',
        maxOutputTokens: 1000,
        timeoutMs: 30_000,
        maxCostMicrousd,
      },
    },
  );

  return {
    schemaVersion: 1,
    key: 'capacity-workflow',
    version: 1,
    nodes,
  };
}

function buildCompactMultibyteWorkflow(model = MULTIBYTE_MODEL_REF): WorkflowDocumentFixture {
  return {
    schemaVersion: 1,
    key: 'utf8-boundary',
    version: 1,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      {
        id: 'turn',
        type: 'model_turn',
        dependsOn: ['start'],
        config: {
          provider: 'mock',
          model,
          modelRevision: '1',
          context: 'fresh',
          maxOutputTokens: 100,
          timeoutMs: 10_000,
          maxCostMicrousd: 100,
        },
      },
      { id: 'finish', type: 'finish', dependsOn: ['turn'], config: {} },
    ],
  };
}

function padJsonToUtf8Bytes(doc: WorkflowDocumentFixture, targetBytes: number): string {
  const raw = JSON.stringify(doc);
  const currentBytes = Buffer.byteLength(raw, 'utf8');
  if (currentBytes > targetBytes) {
    throw new Error(`Document is already ${currentBytes} UTF-8 bytes, above ${targetBytes}`);
  }
  return raw + ' '.repeat(targetBytes - currentBytes);
}

function setup(
  policiesByTenant: Map<string, WorkflowTenantPolicySnapshot>,
  principalsByTenant: Map<string, VerifiedPrincipal>,
) {
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
  };
  const policyReader = {
    read: vi.fn<WorkflowPolicyReader['read']>(async (tenantId) => {
      const snapshot = policiesByTenant.get(tenantId);
      if (!snapshot) throw new Error(`No policy configured for tenant ${tenantId}`);
      return snapshot;
    }),
  };
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: {
      audit,
      resolve: async (request) => {
        const tenant =
          typeof request.headers['x-tenant-id'] === 'string' ? request.headers['x-tenant-id'] : '';
        return principalsByTenant.get(tenant) ?? null;
      },
    },
    workflowPolicyReader: policyReader,
  });

  const sendJson = (payload: WorkflowDocumentFixture, tenantId: string) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenantId },
      payload,
    });

  const sendRaw = (body: string, tenantId: string) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: {
        'content-type': 'application/json',
        'x-tenant-id': tenantId,
      },
      payload: body,
    });

  return { app, audit, policyReader, sendJson, sendRaw };
}

describe('workflow route capacity and boundary limits', () => {
  it('validates a connected 128-node workflow, preserves last-node diagnostic paths, and stays non-activating after fixing them', async () => {
    const tenantId = randomUUID();
    const policy: WorkflowTenantPolicySnapshot = {
      tenantId,
      requiredGateTypes: ['human'],
      nodeCostCeilingsMicrousd: { 'last-turn': 100 },
      availableModelTurns: [{ provider: 'mock', model: MULTIBYTE_MODEL_REF, modelRevision: '1' }],
    };
    const principal: VerifiedPrincipal = {
      tenantId,
      actor: { type: 'user', id: 'user-1' },
      actions: ['workflow_validate'],
    };
    const { app, policyReader, sendJson } = setup(
      new Map([[tenantId, policy]]),
      new Map([[tenantId, principal]]),
    );

    try {
      const invalidDoc = buildChainWorkflow(MAX_GRAPH_NODES, {
        gateBeforePublisher: false,
        model: MULTIBYTE_MODEL_REF,
        maxCostMicrousd: 101,
      });
      expect(invalidDoc.nodes).toHaveLength(128);
      expect(invalidDoc.nodes[127]?.id).toBe('last-turn');
      expect(Buffer.byteLength(JSON.stringify(invalidDoc), 'utf8')).toBeLessThan(
        MAX_HTTP_BODY_BYTES,
      );

      const invalidResponse = await sendJson(invalidDoc, tenantId);
      expect(invalidResponse.statusCode).toBe(200);
      const invalidBody = invalidResponse.json();
      expect(invalidBody).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(invalidBody.errors).toContainEqual(
        expect.objectContaining({
          code: 'node_cost_limit_exceeded',
          path: ['nodes', '127', 'config', 'maxCostMicrousd'],
        }),
      );
      expect(invalidBody.errors).toContainEqual(
        expect.objectContaining({
          code: 'required_gate_not_before_publisher',
          path: ['nodes', '125', 'dependsOn'],
        }),
      );
      expect(policyReader.read).toHaveBeenCalledTimes(1);
      expect(policyReader.read).toHaveBeenCalledWith(tenantId);

      // Fix the cost ceiling violation on the last node and place the gate before publisher.
      const fixedDoc = buildChainWorkflow(MAX_GRAPH_NODES, {
        gateBeforePublisher: true,
        model: MULTIBYTE_MODEL_REF,
        maxCostMicrousd: 100,
      });
      const fixedResponse = await sendJson(fixedDoc, tenantId);
      expect(fixedResponse.statusCode).toBe(200);
      const fixedBody = fixedResponse.json();
      expect(fixedBody).toMatchObject({ valid: false, graphValid: true, complete: false });
      const codes = fixedBody.errors.map((issue: { code: string }) => issue.code);
      expect(codes).not.toContain('node_cost_limit_exceeded');
      expect(codes).not.toContain('required_gate_not_before_publisher');
      expect(codes).not.toContain('invalid_document');
      expect(codes).not.toContain('model_turn_unavailable');
      expect(codes).not.toContain('mandatory_gates_unavailable');
      expect(codes).toEqual(expect.arrayContaining(UNRESOLVED_POLICY_CODES));
      expect(policyReader.read).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });

  it('reports model_turn_unavailable at the last node index with a multibyte model reference and clears it when pinned', async () => {
    const tenantId = randomUUID();
    const policy: WorkflowTenantPolicySnapshot = {
      tenantId,
      requiredGateTypes: ['human'],
      nodeCostCeilingsMicrousd: { 'last-turn': 100 },
      availableModelTurns: [{ provider: 'mock', model: MULTIBYTE_MODEL_REF, modelRevision: '1' }],
    };
    const principal: VerifiedPrincipal = {
      tenantId,
      actor: { type: 'user', id: 'user-1' },
      actions: ['workflow_validate'],
    };
    const { app, policyReader, sendJson } = setup(
      new Map([[tenantId, policy]]),
      new Map([[tenantId, principal]]),
    );

    try {
      const unpinnedDoc = buildChainWorkflow(MAX_GRAPH_NODES, {
        model: `${MULTIBYTE_MODEL_REF}-δ`,
      });
      const badResponse = await sendJson(unpinnedDoc, tenantId);
      expect(badResponse.statusCode).toBe(200);
      const badBody = badResponse.json();
      expect(badBody).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(badBody.errors).toContainEqual(
        expect.objectContaining({
          code: 'model_turn_unavailable',
          path: ['nodes', '127', 'config'],
        }),
      );

      const pinnedDoc = buildChainWorkflow(MAX_GRAPH_NODES, {
        model: MULTIBYTE_MODEL_REF,
      });
      const goodResponse = await sendJson(pinnedDoc, tenantId);
      expect(goodResponse.statusCode).toBe(200);
      const goodBody = goodResponse.json();
      expect(goodBody).toMatchObject({ valid: false, graphValid: true, complete: false });
      const codes = goodBody.errors.map((issue: { code: string }) => issue.code);
      expect(codes).not.toContain('model_turn_unavailable');
      expect(codes).toEqual(expect.arrayContaining(UNRESOLVED_POLICY_CODES));
      expect(policyReader.read).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  });

  it('contrasts a 129-node graph rejection with exact 256 KiB and 256 KiB + 1 UTF-8 byte payloads, then isolates subsequent tenant reads', async () => {
    const tenantA = randomUUID();
    const tenantB = randomUUID();
    const policyA: WorkflowTenantPolicySnapshot = {
      tenantId: tenantA,
      requiredGateTypes: [],
      nodeCostCeilingsMicrousd: {},
      availableModelTurns: [{ provider: 'mock', model: MULTIBYTE_MODEL_REF, modelRevision: '1' }],
    };
    const policyB: WorkflowTenantPolicySnapshot = {
      tenantId: tenantB,
      requiredGateTypes: ['human'],
      nodeCostCeilingsMicrousd: {},
      availableModelTurns: [{ provider: 'mock', model: MULTIBYTE_MODEL_REF, modelRevision: '1' }],
    };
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
    const { app, policyReader, sendJson, sendRaw } = setup(
      new Map([
        [tenantA, policyA],
        [tenantB, policyB],
      ]),
      new Map([
        [tenantA, principalA],
        [tenantB, principalB],
      ]),
    );

    try {
      // 1. 129-node graph: well below HTTP body limit, rejected by schema validation, skips policy reader.
      const tooManyNodesDoc = buildChainWorkflow(MAX_GRAPH_NODES + 1);
      expect(tooManyNodesDoc.nodes).toHaveLength(129);
      expect(Buffer.byteLength(JSON.stringify(tooManyNodesDoc), 'utf8')).toBeLessThan(
        MAX_HTTP_BODY_BYTES,
      );
      const tooManyNodesResponse = await sendJson(tooManyNodesDoc, tenantA);
      expect(tooManyNodesResponse.statusCode).toBe(200);
      const tooManyNodesBody = tooManyNodesResponse.json();
      expect(tooManyNodesBody).toMatchObject({ valid: false, graphValid: false, complete: false });
      expect(tooManyNodesBody.errors).toContainEqual(
        expect.objectContaining({
          code: 'invalid_document',
          path: ['nodes'],
          message: expect.stringMatching(/128/),
        }),
      );
      expect(policyReader.read).not.toHaveBeenCalled();

      // 2. Schema-valid payload with multibyte model ref padded to exactly 256 KiB in UTF-8 bytes.
      const compactDoc = buildCompactMultibyteWorkflow(MULTIBYTE_MODEL_REF);
      expect(Buffer.byteLength(MULTIBYTE_MODEL_REF, 'utf8')).toBeGreaterThan(
        MULTIBYTE_MODEL_REF.length,
      );
      const exact256KiB = padJsonToUtf8Bytes(compactDoc, MAX_HTTP_BODY_BYTES);
      expect(Buffer.byteLength(exact256KiB, 'utf8')).toBe(MAX_HTTP_BODY_BYTES);
      expect(exact256KiB.length).toBeLessThan(MAX_HTTP_BODY_BYTES);

      const exactResponse = await sendRaw(exact256KiB, tenantA);
      expect(exactResponse.statusCode).toBe(200);
      const exactBody = exactResponse.json();
      expect(exactBody).toMatchObject({ valid: false, graphValid: true, complete: false });
      const exactCodes = exactBody.errors.map((issue: { code: string }) => issue.code);
      expect(exactCodes).not.toContain('invalid_document');
      expect(exactCodes).not.toContain('required_gate_missing');
      expect(exactCodes).toEqual(expect.arrayContaining(UNRESOLVED_POLICY_CODES));
      expect(policyReader.read).toHaveBeenCalledTimes(1);
      expect(policyReader.read).toHaveBeenLastCalledWith(tenantA);

      // 3. Same schema-valid document padded to 256 KiB + 1 UTF-8 byte (still <= 256 KiB JS string length).
      const overByOneByte = `${exact256KiB} `;
      expect(Buffer.byteLength(overByOneByte, 'utf8')).toBe(MAX_HTTP_BODY_BYTES + 1);
      expect(overByOneByte.length).toBeLessThanOrEqual(MAX_HTTP_BODY_BYTES);

      const overResponse = await sendRaw(overByOneByte, tenantA);
      expect(overResponse.statusCode).toBe(413);
      expect(overResponse.json()).toEqual({
        error: 'request_error',
        message: 'Request body is too large',
      });
      expect(overResponse.body).not.toContain('graphValid');
      expect(policyReader.read).toHaveBeenCalledTimes(1);

      // 4. Subsequent valid request for tenant B still reads tenant B's own policy cleanly.
      const tenantBResponse = await sendJson(compactDoc, tenantB);
      expect(tenantBResponse.statusCode).toBe(200);
      const tenantBBody = tenantBResponse.json();
      expect(tenantBBody).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(tenantBBody.errors).toContainEqual(
        expect.objectContaining({
          code: 'required_gate_missing',
          path: ['nodes'],
        }),
      );
      expect(policyReader.read).toHaveBeenCalledTimes(2);
      expect(policyReader.read).toHaveBeenLastCalledWith(tenantB);
    } finally {
      await app.close();
    }
  });
});
