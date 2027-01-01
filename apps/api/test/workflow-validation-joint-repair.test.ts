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
  actor: { type: 'user', id: 'joint-repair-user' },
  actions: ['workflow_validate'],
};

const fixedPolicy: WorkflowTenantPolicySnapshot = {
  tenantId,
  requiredGateTypes: ['budget', 'consensus'],
  availableModelTurns: [
    { provider: 'mock-a', model: 'review-alpha', modelRevision: '2' },
    { provider: 'mock-b', model: 'review-beta', modelRevision: '1' },
  ],
  nodeCostCeilingsMicrousd: {
    'budget-gate': 500_000,
    'review-primary': 100_000,
    'review-secondary': 100_000,
  },
};

function initialDisconnectedDocument(): WorkflowDocument {
  return {
    schemaVersion: 1,
    key: 'joint-repair-replay',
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
        id: 'review-primary',
        type: 'model_turn',
        dependsOn: ['budget-gate'],
        config: {
          provider: 'mock-a',
          model: 'review-alpha',
          modelRevision: '1',
          context: 'fresh',
          maxOutputTokens: 1000,
          timeoutMs: 10_000,
          maxCostMicrousd: 200_000,
        },
      },
      {
        id: 'review-secondary',
        type: 'model_turn',
        dependsOn: ['budget-gate'],
        config: {
          provider: 'mock-b',
          model: 'review-beta',
          modelRevision: '1',
          context: 'fresh',
          maxOutputTokens: 1000,
          timeoutMs: 10_000,
          maxCostMicrousd: 100_000,
        },
      },
      {
        id: 'consensus-gate',
        type: 'consensus',
        dependsOn: ['review-primary', 'review-secondary'],
        config: { strategy: 'all' },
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
        dependsOn: ['publish'],
        config: {},
      },
    ],
  };
}

function buildRevisions() {
  const rev1 = initialDisconnectedDocument();

  // Revision 2: reconnect the detached gate/review route to finish; publish still bypasses gates.
  const rev2 = structuredClone(rev1);
  rev2.version = 2;
  rev2.nodes.find((node) => node.id === 'end')!.dependsOn = ['consensus-gate', 'publish'];

  // Revision 3: route publish through review-primary so budget-gate becomes reachable,
  // while consensus-gate still joins only at finish.
  const rev3 = structuredClone(rev2);
  rev3.version = 3;
  rev3.nodes.find((node) => node.id === 'publish')!.dependsOn = ['review-primary'];

  // Revision 4: route publish behind consensus-gate (joining both distinct-provider turns).
  const rev4 = structuredClone(rev3);
  rev4.version = 4;
  rev4.nodes.find((node) => node.id === 'publish')!.dependsOn = ['consensus-gate'];
  rev4.nodes.find((node) => node.id === 'end')!.dependsOn = ['publish'];

  // Revision 5: repair review-primary to the eligible pinned model revision.
  const rev5 = structuredClone(rev4);
  rev5.version = 5;
  rev5.nodes.find((node) => node.id === 'review-primary')!.config.modelRevision = '2';

  // Revision 6: repair review-primary cost to its exact configured ceiling.
  const rev6 = structuredClone(rev5);
  rev6.version = 6;
  rev6.nodes.find((node) => node.id === 'review-primary')!.config.maxCostMicrousd = 100_000;

  return { rev1, rev2, rev3, rev4, rev5, rev6 };
}

function reverseNodes(doc: WorkflowDocument): WorkflowDocument {
  return { ...doc, nodes: structuredClone(doc.nodes).reverse() };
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

function nodeAtDiagnosticPath(doc: WorkflowDocument, path: readonly string[]): WorkflowNode {
  expect(path[0]).toBe('nodes');
  const index = Number(path[1]);
  expect(Number.isInteger(index)).toBe(true);
  const node = doc.nodes[index];
  expect(node).toBeDefined();
  return node!;
}

function findDiagnostic(
  errors: readonly Diagnostic[],
  code: string,
  messageSubstring?: string,
): Diagnostic {
  const match = errors.find(
    (issue) =>
      issue.code === code &&
      (messageSubstring === undefined || issue.message.includes(messageSubstring)),
  );
  expect(
    match,
    `expected diagnostic ${code}${messageSubstring ? ` containing "${messageSubstring}"` : ''}`,
  ).toBeDefined();
  return match!;
}

function expectUnavailablePathsAtRoot(errors: readonly Diagnostic[], codes: readonly string[]) {
  for (const code of codes) {
    const diagnostic = findDiagnostic(errors, code);
    expect(diagnostic.path).toEqual([]);
  }
}

function setup(
  options: {
    user?: VerifiedPrincipal | null;
    failAudit?: boolean;
    readPolicy?: WorkflowPolicyReader['read'];
  } = {},
) {
  const user = options.user === undefined ? principal : options.user;
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
  };
  if (options.failAudit) audit.writeTenant.mockRejectedValue(new Error('private audit detail'));
  else audit.writeTenant.mockResolvedValue();

  const resolve = vi.fn(async () => user);
  const readPolicy = vi.fn<WorkflowPolicyReader['read']>(
    options.readPolicy ?? (async () => fixedPolicy),
  );
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: { audit, resolve },
    workflowPolicyReader: { read: readPolicy },
  });
  const send = (document: WorkflowDocument, targetTenantId = tenantId) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': targetTenantId },
      payload: document,
    });
  return { app, audit, resolve, readPolicy, send };
}

function expectAllowAudits(
  audit: ReturnType<typeof setup>['audit'],
  resolve: ReturnType<typeof setup>['resolve'],
  expectedCount: number,
) {
  expect(resolve).toHaveBeenCalledTimes(expectedCount);
  expect(audit.writeTenant).toHaveBeenCalledTimes(expectedCount);
  expect(audit.writeSecurity).not.toHaveBeenCalled();
  for (const [entry] of audit.writeTenant.mock.calls) {
    expect(entry).toMatchObject({
      tenantId,
      actor: principal.actor,
      action: 'workflow_validate',
      scope: 'tenant',
      outcome: 'allow',
      reason: 'permitted',
    });
  }
}

describe('workflow validation joint repair replay', () => {
  it('repairs connectivity, mandatory gate reachability, model eligibility and budget one step at a time and catches no retained state on replay', async () => {
    const { app, audit, resolve, readPolicy, send } = setup();
    try {
      // Revision 1: disconnected route prevents policy evaluation.
      const rev1Doc = initialDisconnectedDocument();
      const rev1Res = await send(rev1Doc);
      expect(rev1Res.statusCode).toBe(200);
      const rev1 = rev1Res.json<ValidateResponse>();
      expect(rev1).toMatchObject({ valid: false, graphValid: false, complete: false });

      const disconnectErr = findDiagnostic(
        rev1.errors,
        'invalid_document',
        'Every node must contribute to the finish node',
      );
      expect(disconnectErr.path).toEqual(['nodes']);
      expect(resolveAtPath(rev1Doc, disconnectErr.path)).toBe(rev1Doc.nodes);

      const rev1Codes = rev1.errors.map((issue) => issue.code);
      expect(rev1Codes).toContain('mandatory_gates_unavailable');
      expect(rev1Codes).not.toContain('required_gate_not_before_publisher');
      expect(rev1Codes).not.toContain('model_turn_unavailable');
      expect(rev1Codes).not.toContain('node_cost_limit_exceeded');
      expectUnavailablePathsAtRoot(rev1.errors, [
        ...ALWAYS_UNAVAILABLE_CODES,
        'mandatory_gates_unavailable',
      ]);
      expect(readPolicy).not.toHaveBeenCalled();
      expectAllowAudits(audit, resolve, 1);

      // Revision 2: repair connectivity at finish; policy evaluation now surfaces gate, model and budget violations.
      const rev2Doc = structuredClone(rev1Doc);
      rev2Doc.version = 2;
      const nodesAtRev1Err = resolveAtPath(rev2Doc, disconnectErr.path) as WorkflowNode[];
      nodesAtRev1Err.find((node) => node.id === 'end')!.dependsOn = ['consensus-gate', 'publish'];

      const rev2Res = await send(rev2Doc);
      expect(rev2Res.statusCode).toBe(200);
      const rev2 = rev2Res.json<ValidateResponse>();
      expect(rev2).toMatchObject({ valid: false, graphValid: true, complete: false });

      const budgetGateErr2 = findDiagnostic(
        rev2.errors,
        'required_gate_not_before_publisher',
        'Required budget gate is not an ancestor of publisher publish.',
      );
      const consensusGateErr2 = findDiagnostic(
        rev2.errors,
        'required_gate_not_before_publisher',
        'Required consensus gate is not an ancestor of publisher publish.',
      );
      const modelErr2 = findDiagnostic(
        rev2.errors,
        'model_turn_unavailable',
        'review-primary (mock-a/review-alpha@1)',
      );
      const costErr2 = findDiagnostic(
        rev2.errors,
        'node_cost_limit_exceeded',
        'Node review-primary exceeds its configured cost ceiling.',
      );

      expect(budgetGateErr2.path).toEqual(['nodes', '5', 'dependsOn']);
      expect(consensusGateErr2.path).toEqual(['nodes', '5', 'dependsOn']);
      expect(modelErr2.path).toEqual(['nodes', '2', 'config']);
      expect(costErr2.path).toEqual(['nodes', '2', 'config', 'maxCostMicrousd']);

      expect(nodeAtDiagnosticPath(rev2Doc, budgetGateErr2.path).id).toBe('publish');
      expect(resolveAtPath(rev2Doc, budgetGateErr2.path)).toEqual(['start']);
      expect(nodeAtDiagnosticPath(rev2Doc, consensusGateErr2.path).id).toBe('publish');
      expect(resolveAtPath(rev2Doc, consensusGateErr2.path)).toEqual(['start']);
      expect(nodeAtDiagnosticPath(rev2Doc, modelErr2.path).id).toBe('review-primary');
      expect(resolveAtPath(rev2Doc, modelErr2.path)).toMatchObject({
        provider: 'mock-a',
        model: 'review-alpha',
        modelRevision: '1',
      });
      expect(nodeAtDiagnosticPath(rev2Doc, costErr2.path).id).toBe('review-primary');
      expect(resolveAtPath(rev2Doc, costErr2.path)).toBe(200_000);

      // review-secondary uses an eligible pin and compliant ceiling, so it emits neither error.
      expect(rev2.errors.filter((issue) => issue.code === 'model_turn_unavailable')).toHaveLength(
        1,
      );
      expect(rev2.errors.filter((issue) => issue.code === 'node_cost_limit_exceeded')).toHaveLength(
        1,
      );
      expect(rev2.errors.map((issue) => issue.code)).not.toContain('invalid_document');
      expect(rev2.errors.map((issue) => issue.code)).not.toContain('mandatory_gates_unavailable');
      expect(rev2.errors.map((issue) => issue.code)).not.toContain('required_gate_missing');
      expectUnavailablePathsAtRoot(rev2.errors, ALWAYS_UNAVAILABLE_CODES);
      expect(readPolicy).toHaveBeenCalledTimes(1);
      expect(readPolicy).toHaveBeenLastCalledWith(tenantId);
      expectAllowAudits(audit, resolve, 2);

      // Revision 3: reroute publish through review-primary; budget-gate becomes reachable while consensus-gate stays off-route.
      const rev3Doc = structuredClone(rev2Doc);
      rev3Doc.version = 3;
      const pubParent3 = resolveAtPath(rev3Doc, budgetGateErr2.path.slice(0, -1)) as Record<
        string,
        unknown
      >;
      pubParent3[budgetGateErr2.path[budgetGateErr2.path.length - 1]!] = ['review-primary'];

      const rev3Res = await send(rev3Doc);
      expect(rev3Res.statusCode).toBe(200);
      const rev3 = rev3Res.json<ValidateResponse>();
      expect(rev3).toMatchObject({ valid: false, graphValid: true, complete: false });

      expect(
        rev3.errors.filter((issue) => issue.code === 'required_gate_not_before_publisher'),
      ).toHaveLength(1);
      const consensusGateErr3 = findDiagnostic(
        rev3.errors,
        'required_gate_not_before_publisher',
        'Required consensus gate is not an ancestor of publisher publish.',
      );
      expect(consensusGateErr3.path).toEqual(['nodes', '5', 'dependsOn']);
      expect(nodeAtDiagnosticPath(rev3Doc, consensusGateErr3.path).id).toBe('publish');
      expect(resolveAtPath(rev3Doc, consensusGateErr3.path)).toEqual(['review-primary']);

      const modelErr3 = findDiagnostic(rev3.errors, 'model_turn_unavailable');
      const costErr3 = findDiagnostic(rev3.errors, 'node_cost_limit_exceeded');
      expect(resolveAtPath(rev3Doc, modelErr3.path)).toMatchObject({ modelRevision: '1' });
      expect(resolveAtPath(rev3Doc, costErr3.path)).toBe(200_000);
      expectUnavailablePathsAtRoot(rev3.errors, ALWAYS_UNAVAILABLE_CODES);
      expect(readPolicy).toHaveBeenCalledTimes(2);
      expectAllowAudits(audit, resolve, 3);

      // Revision 4: route publish behind consensus-gate (joining both distinct-provider turns).
      // Mandatory gates clear, while independence_unavailable, model_turn_unavailable and cost violations remain.
      const rev4Doc = structuredClone(rev3Doc);
      rev4Doc.version = 4;
      const pubParent4 = resolveAtPath(rev4Doc, consensusGateErr3.path.slice(0, -1)) as Record<
        string,
        unknown
      >;
      pubParent4[consensusGateErr3.path[consensusGateErr3.path.length - 1]!] = ['consensus-gate'];
      rev4Doc.nodes.find((node) => node.id === 'end')!.dependsOn = ['publish'];

      const rev4Res = await send(rev4Doc);
      expect(rev4Res.statusCode).toBe(200);
      const rev4 = rev4Res.json<ValidateResponse>();
      expect(rev4).toMatchObject({ valid: false, graphValid: true, complete: false });

      expect(rev4.errors.map((issue) => issue.code)).not.toContain(
        'required_gate_not_before_publisher',
      );
      const modelErr4 = findDiagnostic(rev4.errors, 'model_turn_unavailable');
      const costErr4 = findDiagnostic(rev4.errors, 'node_cost_limit_exceeded');
      expect(modelErr4.path).toEqual(['nodes', '2', 'config']);
      expect(costErr4.path).toEqual(['nodes', '2', 'config', 'maxCostMicrousd']);
      expect(nodeAtDiagnosticPath(rev4Doc, modelErr4.path).id).toBe('review-primary');
      expect(resolveAtPath(rev4Doc, modelErr4.path)).toMatchObject({ modelRevision: '1' });
      expect(nodeAtDiagnosticPath(rev4Doc, costErr4.path).id).toBe('review-primary');
      expect(resolveAtPath(rev4Doc, costErr4.path)).toBe(200_000);
      expectUnavailablePathsAtRoot(rev4.errors, ALWAYS_UNAVAILABLE_CODES);
      expect(readPolicy).toHaveBeenCalledTimes(3);
      expectAllowAudits(audit, resolve, 4);

      // Revision 5: repair review-primary model pin using the returned config path.
      const rev5Doc = structuredClone(rev4Doc);
      rev5Doc.version = 5;
      (resolveAtPath(rev5Doc, modelErr4.path) as Record<string, unknown>).modelRevision = '2';

      const rev5Res = await send(rev5Doc);
      expect(rev5Res.statusCode).toBe(200);
      const rev5 = rev5Res.json<ValidateResponse>();
      expect(rev5).toMatchObject({ valid: false, graphValid: true, complete: false });

      expect(rev5.errors.map((issue) => issue.code)).not.toContain('model_turn_unavailable');
      expect(rev5.errors.map((issue) => issue.code)).not.toContain(
        'required_gate_not_before_publisher',
      );
      const costErr5 = findDiagnostic(rev5.errors, 'node_cost_limit_exceeded');
      expect(costErr5.path).toEqual(['nodes', '2', 'config', 'maxCostMicrousd']);
      expect(nodeAtDiagnosticPath(rev5Doc, costErr5.path).id).toBe('review-primary');
      expect(resolveAtPath(rev5Doc, costErr5.path)).toBe(200_000);
      expectUnavailablePathsAtRoot(rev5.errors, ALWAYS_UNAVAILABLE_CODES);
      expect(readPolicy).toHaveBeenCalledTimes(4);
      expectAllowAudits(audit, resolve, 5);

      // Revision 6: repair review-primary cost ceiling to its exact limit using the returned path.
      const rev6Doc = structuredClone(rev5Doc);
      rev6Doc.version = 6;
      const costParent6 = resolveAtPath(rev6Doc, costErr5.path.slice(0, -1)) as Record<
        string,
        unknown
      >;
      costParent6[costErr5.path[costErr5.path.length - 1]!] = 100_000;

      const rev6Res = await send(rev6Doc);
      expect(rev6Res.statusCode).toBe(200);
      const rev6 = rev6Res.json<ValidateResponse>();
      expect(rev6).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(rev6.errors.map((issue) => issue.code)).toEqual([...ALWAYS_UNAVAILABLE_CODES]);
      expectUnavailablePathsAtRoot(rev6.errors, ALWAYS_UNAVAILABLE_CODES);
      expect(readPolicy).toHaveBeenCalledTimes(5);
      expectAllowAudits(audit, resolve, 6);

      // Replay original Revision 1 after locally valid Revision 6 to verify no retained graph or policy state.
      const replay1Res = await send(rev1Doc);
      expect(replay1Res.statusCode).toBe(200);
      const replay1 = replay1Res.json<ValidateResponse>();
      expect(replay1).toEqual(rev1);
      expect(readPolicy).toHaveBeenCalledTimes(5);
      expectAllowAudits(audit, resolve, 7);

      // Replay original Revision 2 after Revision 6 to verify no retained policy-clear state.
      const replay2Res = await send(rev2Doc);
      expect(replay2Res.statusCode).toBe(200);
      const replay2 = replay2Res.json<ValidateResponse>();
      expect(replay2).toEqual(rev2);
      expect(readPolicy).toHaveBeenCalledTimes(6);
      expectAllowAudits(audit, resolve, 8);
    } finally {
      await app.close();
    }
  });

  it('produces equivalent validation outcomes and accurate shifted paths for reordered documents', async () => {
    const { app, readPolicy, send } = setup();
    try {
      const { rev1, rev2, rev6 } = buildRevisions();

      // Reordered disconnected Revision 1 stays graph-invalid and skips policy reads.
      const reorderedRev1Res = await send(reverseNodes(rev1));
      expect(reorderedRev1Res.statusCode).toBe(200);
      const reorderedRev1 = reorderedRev1Res.json<ValidateResponse>();
      expect(reorderedRev1).toMatchObject({ valid: false, graphValid: false, complete: false });
      expect(
        findDiagnostic(
          reorderedRev1.errors,
          'invalid_document',
          'Every node must contribute to the finish node',
        ).path,
      ).toEqual(['nodes']);
      expect(reorderedRev1.errors.map((issue) => issue.code)).toContain(
        'mandatory_gates_unavailable',
      );
      expect(readPolicy).not.toHaveBeenCalled();

      // Reordered Revision 2 emits the same policy codes/messages with indices shifted to the new positions.
      const reorderedRev2Doc = reverseNodes(rev2);
      const reorderedRev2Res = await send(reorderedRev2Doc);
      expect(reorderedRev2Res.statusCode).toBe(200);
      const reorderedRev2 = reorderedRev2Res.json<ValidateResponse>();
      expect(reorderedRev2).toMatchObject({ valid: false, graphValid: true, complete: false });

      const expectedModelIdx = String(
        reorderedRev2Doc.nodes.findIndex((node) => node.id === 'review-primary'),
      );
      const expectedPublishIdx = String(
        reorderedRev2Doc.nodes.findIndex((node) => node.id === 'publish'),
      );
      expect(expectedModelIdx).toBe('4');
      expect(expectedPublishIdx).toBe('1');

      const budgetErr = findDiagnostic(
        reorderedRev2.errors,
        'required_gate_not_before_publisher',
        'Required budget gate is not an ancestor of publisher publish.',
      );
      const consensusErr = findDiagnostic(
        reorderedRev2.errors,
        'required_gate_not_before_publisher',
        'Required consensus gate is not an ancestor of publisher publish.',
      );
      const modelErr = findDiagnostic(reorderedRev2.errors, 'model_turn_unavailable');
      const costErr = findDiagnostic(reorderedRev2.errors, 'node_cost_limit_exceeded');

      expect(budgetErr.path).toEqual(['nodes', expectedPublishIdx, 'dependsOn']);
      expect(consensusErr.path).toEqual(['nodes', expectedPublishIdx, 'dependsOn']);
      expect(modelErr.path).toEqual(['nodes', expectedModelIdx, 'config']);
      expect(costErr.path).toEqual(['nodes', expectedModelIdx, 'config', 'maxCostMicrousd']);

      expect(nodeAtDiagnosticPath(reorderedRev2Doc, budgetErr.path).id).toBe('publish');
      expect(resolveAtPath(reorderedRev2Doc, budgetErr.path)).toEqual(['start']);
      expect(nodeAtDiagnosticPath(reorderedRev2Doc, modelErr.path).id).toBe('review-primary');
      expect(resolveAtPath(reorderedRev2Doc, modelErr.path)).toMatchObject({
        provider: 'mock-a',
        model: 'review-alpha',
        modelRevision: '1',
      });
      expect(nodeAtDiagnosticPath(reorderedRev2Doc, costErr.path).id).toBe('review-primary');
      expect(resolveAtPath(reorderedRev2Doc, costErr.path)).toBe(200_000);
      expect(readPolicy).toHaveBeenCalledTimes(1);

      // Reordered repaired Revision 6 matches the canonical repaired Revision 6 response identically.
      const canonicalRev6 = (await send(rev6)).json<ValidateResponse>();
      const reorderedRev6 = (await send(reverseNodes(rev6))).json<ValidateResponse>();
      expect(reorderedRev6).toEqual(canonicalRev6);
      expect(reorderedRev6.errors.map((issue) => issue.code)).toEqual([
        ...ALWAYS_UNAVAILABLE_CODES,
      ]);
      expect(readPolicy).toHaveBeenCalledTimes(3);
    } finally {
      await app.close();
    }
  });

  it('prevents an unavailable alternative model, unrequired gate or single-input consensus from rescuing a route', async () => {
    const { app, readPolicy, send } = setup();
    try {
      const { rev6 } = buildRevisions();

      // 1. Replacing review-primary with an unavailable cross-provider model tuple cannot rescue the route.
      const wrongProviderAlternative = structuredClone(rev6);
      wrongProviderAlternative.version = 7;
      const primaryIndex = wrongProviderAlternative.nodes.findIndex(
        (node) => node.id === 'review-primary',
      );
      wrongProviderAlternative.nodes[primaryIndex] = {
        id: 'review-alternative',
        type: 'model_turn',
        dependsOn: ['budget-gate'],
        config: {
          provider: 'mock-b',
          model: 'review-alpha',
          modelRevision: '2',
          context: 'fresh',
          maxOutputTokens: 1000,
          timeoutMs: 10_000,
          maxCostMicrousd: 100_000,
        },
      };
      wrongProviderAlternative.nodes.find((node) => node.id === 'consensus-gate')!.dependsOn = [
        'review-alternative',
        'review-secondary',
      ];

      const altRes = await send(wrongProviderAlternative);
      expect(altRes.statusCode).toBe(200);
      const altBody = altRes.json<ValidateResponse>();
      expect(altBody).toMatchObject({ valid: false, graphValid: true, complete: false });
      const altErr = findDiagnostic(
        altBody.errors,
        'model_turn_unavailable',
        'review-alternative (mock-b/review-alpha@2)',
      );
      expect(altErr.path).toEqual(['nodes', String(primaryIndex), 'config']);
      expect(nodeAtDiagnosticPath(wrongProviderAlternative, altErr.path).id).toBe(
        'review-alternative',
      );
      expect(resolveAtPath(wrongProviderAlternative, altErr.path)).toMatchObject({
        provider: 'mock-b',
        model: 'review-alpha',
        modelRevision: '2',
      });
      expect(altBody.errors.map((issue) => issue.code)).not.toContain(
        'required_gate_not_before_publisher',
      );
      expect(altBody.errors.map((issue) => issue.code)).not.toContain('node_cost_limit_exceeded');
      expect(readPolicy).toHaveBeenCalledTimes(1);

      // 2. Adding an eligible backup turn alongside an unavailable turn on a connected route still fails.
      const backupAlongsideUnavailable = structuredClone(rev6);
      backupAlongsideUnavailable.version = 8;
      backupAlongsideUnavailable.nodes.find((node) => node.id === 'review-primary')!.config = {
        ...backupAlongsideUnavailable.nodes.find((node) => node.id === 'review-primary')!.config,
        modelRevision: '1',
      };
      backupAlongsideUnavailable.nodes.splice(4, 0, {
        id: 'review-backup',
        type: 'model_turn',
        dependsOn: ['budget-gate'],
        config: {
          provider: 'mock-a',
          model: 'review-alpha',
          modelRevision: '2',
          context: 'fresh',
          maxOutputTokens: 1000,
          timeoutMs: 10_000,
          maxCostMicrousd: 100_000,
        },
      });
      backupAlongsideUnavailable.nodes.find((node) => node.id === 'consensus-gate')!.dependsOn = [
        'review-backup',
        'review-secondary',
      ];
      backupAlongsideUnavailable.nodes.find((node) => node.id === 'end')!.dependsOn = [
        'publish',
        'review-primary',
      ];

      const backupRes = await send(backupAlongsideUnavailable);
      expect(backupRes.statusCode).toBe(200);
      const backupBody = backupRes.json<ValidateResponse>();
      expect(backupBody).toMatchObject({ valid: false, graphValid: true, complete: false });
      const retainedModelErr = findDiagnostic(
        backupBody.errors,
        'model_turn_unavailable',
        'review-primary (mock-a/review-alpha@1)',
      );
      expect(nodeAtDiagnosticPath(backupAlongsideUnavailable, retainedModelErr.path).id).toBe(
        'review-primary',
      );
      expect(resolveAtPath(backupAlongsideUnavailable, retainedModelErr.path)).toMatchObject({
        provider: 'mock-a',
        model: 'review-alpha',
        modelRevision: '1',
      });
      expect(readPolicy).toHaveBeenCalledTimes(2);

      // 3. Substituting an unrequired human gate before publish cannot rescue a bypassed consensus gate.
      const wrongGateAlternative = structuredClone(rev6);
      wrongGateAlternative.version = 9;
      wrongGateAlternative.nodes.splice(5, 0, {
        id: 'human-gate',
        type: 'human',
        dependsOn: ['review-primary'],
        config: { requiredRole: 'contributor_reviewer', timeoutMs: 60_000 },
      });
      wrongGateAlternative.nodes.find((node) => node.id === 'publish')!.dependsOn = ['human-gate'];
      wrongGateAlternative.nodes.find((node) => node.id === 'end')!.dependsOn = [
        'consensus-gate',
        'publish',
      ];

      const wrongGateRes = await send(wrongGateAlternative);
      expect(wrongGateRes.statusCode).toBe(200);
      const wrongGateBody = wrongGateRes.json<ValidateResponse>();
      expect(wrongGateBody).toMatchObject({ valid: false, graphValid: true, complete: false });
      const missingConsensusErr = findDiagnostic(
        wrongGateBody.errors,
        'required_gate_not_before_publisher',
        'Required consensus gate is not an ancestor of publisher publish.',
      );
      expect(nodeAtDiagnosticPath(wrongGateAlternative, missingConsensusErr.path).id).toBe(
        'publish',
      );
      expect(resolveAtPath(wrongGateAlternative, missingConsensusErr.path)).toEqual(['human-gate']);
      expect(readPolicy).toHaveBeenCalledTimes(3);

      // 4. Reducing consensus-gate to a single input fails graph validation and skips policy reads.
      const singleInputConsensus = structuredClone(rev6);
      singleInputConsensus.version = 10;
      singleInputConsensus.nodes.find((node) => node.id === 'consensus-gate')!.dependsOn = [
        'review-primary',
      ];
      singleInputConsensus.nodes.find((node) => node.id === 'end')!.dependsOn = [
        'publish',
        'review-secondary',
      ];

      const singleInputRes = await send(singleInputConsensus);
      expect(singleInputRes.statusCode).toBe(200);
      const singleInputBody = singleInputRes.json<ValidateResponse>();
      expect(singleInputBody).toMatchObject({ valid: false, graphValid: false, complete: false });
      const consensusArityErr = findDiagnostic(
        singleInputBody.errors,
        'invalid_document',
        'Consensus requires at least two inputs',
      );
      expect(consensusArityErr.path).toEqual(['nodes']);
      expect(singleInputBody.errors.map((issue) => issue.code)).toContain(
        'mandatory_gates_unavailable',
      );
      expect(readPolicy).toHaveBeenCalledTimes(3);
    } finally {
      await app.close();
    }
  });

  it.each([
    ['missing identity', null, tenantId, 'security', 'unauthenticated'],
    [
      'missing workflow_validate permission',
      { ...principal, actions: [] },
      tenantId,
      'tenant',
      'access_denied',
    ],
    ['cross-tenant target', principal, randomUUID(), 'tenant', 'tenant_mismatch'],
  ] as const)(
    'denies %s before graph or policy evaluation with no side effects',
    async (_label, user, targetTenant, auditChannel, expectedReason) => {
      const { app, audit, readPolicy, send } = setup({ user });
      try {
        const { rev6 } = buildRevisions();
        const response = await send(rev6, targetTenant);
        expect(response.statusCode).toBe(403);
        expect(response.body).not.toContain('graphValid');
        expect(readPolicy).not.toHaveBeenCalled();

        if (auditChannel === 'security') {
          expect(audit.writeSecurity).toHaveBeenCalledTimes(1);
          expect(audit.writeSecurity).toHaveBeenCalledWith(
            expect.objectContaining({
              action: 'workflow_validate',
              scope: 'tenant',
              reason: expectedReason,
            }),
            expect.any(AbortSignal),
          );
          expect(audit.writeTenant).not.toHaveBeenCalled();
        } else {
          expect(audit.writeTenant).toHaveBeenCalledTimes(1);
          expect(audit.writeTenant).toHaveBeenCalledWith(
            expect.objectContaining({
              tenantId: principal.tenantId,
              actor: principal.actor,
              action: 'workflow_validate',
              scope: 'tenant',
              outcome: 'deny',
              reason: expectedReason,
            }),
            expect.any(AbortSignal),
          );
          expect(audit.writeSecurity).not.toHaveBeenCalled();
        }
      } finally {
        await app.close();
      }
    },
  );

  it('fails closed on audit errors and degrades to mandatory_gates_unavailable on policy reader failure', async () => {
    const { rev6 } = buildRevisions();

    const auditFailure = setup({ failAudit: true });
    try {
      const response = await auditFailure.send(rev6);
      expect(response.statusCode).toBe(503);
      expect(response.body).not.toContain('private audit detail');
      expect(response.body).not.toContain('graphValid');
      expect(auditFailure.readPolicy).not.toHaveBeenCalled();
    } finally {
      await auditFailure.app.close();
    }

    const readerFailure = setup({
      readPolicy: async () => {
        throw new Error('private policy store detail');
      },
    });
    try {
      const response = await readerFailure.send(rev6);
      expect(response.statusCode).toBe(200);
      expect(response.body).not.toContain('private policy store detail');
      const body = response.json<ValidateResponse>();
      expect(body).toMatchObject({ valid: false, graphValid: true, complete: false });
      expect(body.errors.map((issue) => issue.code)).toEqual([
        'tier_mappings_unavailable',
        'independence_unavailable',
        'permissions_unavailable',
        'mandatory_gates_unavailable',
        'budget_policy_unavailable',
      ]);
      expect(readerFailure.readPolicy).toHaveBeenCalledTimes(1);
    } finally {
      await readerFailure.app.close();
    }
  });
});
