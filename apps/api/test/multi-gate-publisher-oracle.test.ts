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

type GateType = 'budget' | 'human' | 'consensus';

interface TestNode extends Record<string, unknown> {
  id: string;
  type: string;
  dependsOn: string[];
  config: Record<string, unknown>;
}

interface ValidationError {
  code: string;
  path: string[];
  message: string;
}

const GATE_TYPES: readonly GateType[] = ['budget', 'human', 'consensus'];
const BASELINE_UNAVAILABLE_CODES = [
  'tier_mappings_unavailable',
  'independence_unavailable',
  'permissions_unavailable',
  'budget_policy_unavailable',
];

const trigger = (): TestNode => ({
  id: 'start',
  type: 'trigger',
  dependsOn: [],
  config: { event: 'pull_request' },
});

const routing = (id: string, dependsOn: string[]): TestNode => ({
  id,
  type: 'routing',
  dependsOn,
  config: { preset: 'default' },
});

const budget = (id: string, dependsOn: string[]): TestNode => ({
  id,
  type: 'budget',
  dependsOn,
  config: { maxCostMicrousd: 1000, exhaustion: 'stop_run' },
});

const human = (id: string, dependsOn: string[]): TestNode => ({
  id,
  type: 'human',
  dependsOn,
  config: { requiredRole: 'repo_admin', timeoutMs: 60_000 },
});

const consensus = (id: string, dependsOn: string[]): TestNode => ({
  id,
  type: 'consensus',
  dependsOn,
  config: { strategy: 'all' },
});

const publisher = (id: string, dependsOn: string[]): TestNode => ({
  id,
  type: 'publisher',
  dependsOn,
  config: { channel: 'github', mode: 'dry_run', timeoutMs: 1000 },
});

const finish = (dependsOn: string[]): TestNode => ({
  id: 'end',
  type: 'finish',
  dependsOn,
  config: {},
});

/**
 * Independent oracle that propagates reached gate types forward in topological order
 * (Kahn's algorithm), contrasting with the endpoint's backward `dependsOn` ancestor walk.
 */
function computeExpectedGateDiagnostics(
  nodes: readonly TestNode[],
  requiredGateTypes: readonly GateType[],
): {
  missing: ValidationError[];
  notBeforePublisher: ValidationError[];
} {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const inDegree = new Map<string, number>();
  const children = new Map<string, string[]>();
  const presentTypes = new Set<string>();

  for (const node of nodes) {
    presentTypes.add(node.type);
    inDegree.set(node.id, node.dependsOn.length);
    children.set(node.id, []);
  }
  for (const node of nodes) {
    for (const dep of node.dependsOn) {
      children.get(dep)!.push(node.id);
    }
  }

  const queue: string[] = [];
  for (const [id, deg] of inDegree) {
    if (deg === 0) queue.push(id);
  }

  const strictAncestors = new Map<string, Set<GateType>>();
  const inclusiveReached = new Map<string, Set<GateType>>();
  const visited: string[] = [];

  while (queue.length > 0) {
    const id = queue.shift()!;
    visited.push(id);
    const node = byId.get(id)!;

    const inherited = new Set<GateType>();
    for (const dep of node.dependsOn) {
      for (const gateType of strictAncestors.get(dep)!) inherited.add(gateType);
      const depType = byId.get(dep)!.type;
      if (GATE_TYPES.includes(depType as GateType)) {
        inherited.add(depType as GateType);
      }
    }
    strictAncestors.set(id, inherited);

    const inclusive = new Set<GateType>(inherited);
    if (GATE_TYPES.includes(node.type as GateType)) {
      inclusive.add(node.type as GateType);
    }
    inclusiveReached.set(id, inclusive);

    for (const childId of children.get(id)!) {
      const next = inDegree.get(childId)! - 1;
      inDegree.set(childId, next);
      if (next === 0) queue.push(childId);
    }
  }

  if (visited.length !== nodes.length) {
    throw new Error('Generated test graph must be acyclic');
  }

  const missing: ValidationError[] = [];
  for (const type of requiredGateTypes) {
    if (!presentTypes.has(type)) {
      missing.push({
        code: 'required_gate_missing',
        path: ['nodes'],
        message: `Required gate type ${type} is missing.`,
      });
    }
  }

  const notBeforePublisher: ValidationError[] = [];
  nodes.forEach((node, index) => {
    if (node.type !== 'publisher') return;
    const reached = strictAncestors.get(node.id)!;
    for (const type of requiredGateTypes) {
      if (presentTypes.has(type) && !reached.has(type)) {
        notBeforePublisher.push({
          code: 'required_gate_not_before_publisher',
          path: ['nodes', String(index), 'dependsOn'],
          message: `Required ${type} gate is not an ancestor of publisher ${node.id}.`,
        });
      }
    }
  });

  return { missing, notBeforePublisher };
}

function reorderNodes(nodes: readonly TestNode[], mode: 'original' | 'reversed' | 'interleaved') {
  if (mode === 'original') {
    return nodes.map((node) => ({ ...node, dependsOn: [...node.dependsOn] }));
  }
  if (mode === 'reversed') {
    return [...nodes]
      .reverse()
      .map((node) => ({ ...node, dependsOn: [...node.dependsOn].reverse() }));
  }
  const evens = nodes.filter((_, idx) => idx % 2 === 0);
  const odds = nodes.filter((_, idx) => idx % 2 === 1).reverse();
  return [...odds, ...evens].map((node) => ({
    ...node,
    dependsOn: [...node.dependsOn].reverse(),
  }));
}

function setup(
  tenantId: string,
  reader: WorkflowPolicyReader,
  actions: VerifiedPrincipal['actions'] = ['workflow_validate'],
) {
  const principal: VerifiedPrincipal = {
    tenantId,
    actor: { type: 'user', id: 'oracle-user-1' },
    actions,
  };
  const audit = {
    writeTenant: vi.fn<AuthorizationAuditStore['writeTenant']>().mockResolvedValue(),
    writeSecurity: vi.fn<AuthorizationAuditStore['writeSecurity']>().mockResolvedValue(),
  };
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: { audit, resolve: async () => principal },
    workflowPolicyReader: reader,
  });
  const send = (nodes: readonly TestNode[], headerTenantId = tenantId) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': headerTenantId },
      payload: { schemaVersion: 1, key: 'multi-gate-oracle', version: 1, nodes },
    });
  return { app, send, audit };
}

function createSyntheticReader(
  tenantId: string,
  requiredGateTypes: readonly GateType[],
): { reader: WorkflowPolicyReader; readSpy: ReturnType<typeof vi.fn> } {
  const readSpy = vi.fn(
    async (requestedTenantId: string): Promise<WorkflowTenantPolicySnapshot> => {
      expect(requestedTenantId).toBe(tenantId);
      return {
        tenantId,
        requiredGateTypes: [...requiredGateTypes],
        nodeCostCeilingsMicrousd: {},
      };
    },
  );
  return { reader: { read: readSpy }, readSpy };
}

function sortDiagnostics(errors: readonly ValidationError[]): ValidationError[] {
  return [...errors].sort((a, b) => {
    const keyA = `${a.code}|${a.path.join('.')}|${a.message}`;
    const keyB = `${b.code}|${b.path.join('.')}|${b.message}`;
    return keyA.localeCompare(keyB);
  });
}

function expectMatchesOracle(
  body: { valid: boolean; graphValid: boolean; complete: boolean; errors: ValidationError[] },
  nodes: readonly TestNode[],
  requiredGateTypes: readonly GateType[],
): void {
  expect(body.valid).toBe(false);
  expect(body.graphValid).toBe(true);
  expect(body.complete).toBe(false);

  const codes = body.errors.map((err) => err.code);
  expect(codes).not.toContain('mandatory_gates_unavailable');
  for (const code of BASELINE_UNAVAILABLE_CODES) {
    expect(codes).toContain(code);
  }

  const expected = computeExpectedGateDiagnostics(nodes, requiredGateTypes);
  const actualMissing = body.errors.filter((err) => err.code === 'required_gate_missing');
  const actualNotBefore = body.errors.filter(
    (err) => err.code === 'required_gate_not_before_publisher',
  );

  expect(sortDiagnostics(actualMissing)).toEqual(sortDiagnostics(expected.missing));
  expect(sortDiagnostics(actualNotBefore)).toEqual(sortDiagnostics(expected.notBeforePublisher));

  const allowedCodes = new Set([
    ...BASELINE_UNAVAILABLE_CODES,
    'required_gate_missing',
    'required_gate_not_before_publisher',
  ]);
  for (const code of codes) {
    expect(allowedCodes.has(code)).toBe(true);
  }
}

interface GeneratedCase {
  name: string;
  nodes: TestNode[];
}

/**
 * Generates a bounded set of valid fork-and-join graphs exercising budget, human, and
 * consensus gate placements (before fork, branch-only, late sibling join, or absent).
 */
function generateBoundedForkJoinGraphs(): GeneratedCase[] {
  const budgetModes = ['before-fork', 'left-only', 'absent'] as const;
  const humanModes = ['before-fork', 'right-only', 'absent'] as const;
  const consensusModes = ['covers-join', 'late-sibling'] as const;

  const cases: GeneratedCase[] = [];
  for (const budgetMode of budgetModes) {
    for (const humanMode of humanModes) {
      for (const consensusMode of consensusModes) {
        const nodes: TestNode[] = [trigger()];
        const finishDeps: string[] = [];

        let rootId = 'start';
        if (budgetMode === 'before-fork') {
          nodes.push(budget('budget-root', [rootId]));
          rootId = 'budget-root';
        }
        if (humanMode === 'before-fork') {
          nodes.push(human('human-root', [rootId]));
          rootId = 'human-root';
        }

        nodes.push(routing('left-work', [rootId]));
        let leftTip = 'left-work';
        if (budgetMode === 'left-only') {
          nodes.push(budget('budget-left', [leftTip]));
          leftTip = 'budget-left';
        }

        nodes.push(routing('right-work', [rootId]));
        let rightTip = 'right-work';
        if (humanMode === 'right-only') {
          nodes.push(human('human-right', [rightTip]));
          rightTip = 'human-right';
        }

        nodes.push(publisher('pub-left', [leftTip]));
        nodes.push(publisher('pub-right', [rightTip]));

        if (consensusMode === 'covers-join') {
          nodes.push(consensus('consensus-join', [leftTip, rightTip]));
          nodes.push(publisher('pub-join', ['consensus-join']));
          finishDeps.push('pub-left', 'pub-right', 'pub-join');
        } else {
          nodes.push(consensus('consensus-late', [leftTip, rightTip]));
          nodes.push(publisher('pub-join', [leftTip, rightTip]));
          finishDeps.push('pub-left', 'pub-right', 'pub-join', 'consensus-late');
        }

        nodes.push(finish(finishDeps));
        cases.push({
          name: `budget=${budgetMode}/human=${humanMode}/consensus=${consensusMode}`,
          nodes,
        });
      }
    }
  }
  return cases;
}

describe('multi-gate publisher coverage oracle', () => {
  it('matches topological oracle across bounded fork-and-join graphs and reorderings', async () => {
    const tenantId = randomUUID();
    const requiredGateTypes: readonly GateType[] = ['budget', 'human', 'consensus'];
    const { reader, readSpy } = createSyntheticReader(tenantId, requiredGateTypes);
    const { app, send } = setup(tenantId, reader);
    const cases = generateBoundedForkJoinGraphs();
    const modes = ['original', 'reversed', 'interleaved'] as const;

    try {
      expect(cases).toHaveLength(18);
      for (const graphCase of cases) {
        for (const mode of modes) {
          const submitted = reorderNodes(graphCase.nodes, mode);
          const response = await send(submitted);
          expect(response.statusCode).toBe(200);
          expectMatchesOracle(response.json(), submitted, requiredGateTypes);
        }
      }
      expect(readSpy).toHaveBeenCalledTimes(cases.length * modes.length);
    } finally {
      await app.close();
    }
  });

  it('tracks duplicate gate instances covering different publishers', async () => {
    const tenantId = randomUUID();
    const requiredGateTypes: readonly GateType[] = ['budget', 'human', 'consensus'];
    const { reader } = createSyntheticReader(tenantId, requiredGateTypes);
    const { app, send } = setup(tenantId, reader);

    const nodes: TestNode[] = [
      trigger(),
      routing('branch-a', ['start']),
      routing('branch-b', ['start']),
      budget('budget-one', ['branch-a']),
      human('human-one', ['budget-one']),
      publisher('pub-budget-human-only', ['human-one']),
      budget('budget-two', ['branch-b']),
      consensus('consensus-one', ['branch-a', 'branch-b']),
      publisher('pub-budget-consensus-only', ['budget-two', 'consensus-one']),
      human('human-two', ['consensus-one']),
      consensus('consensus-two', ['budget-two', 'human-two']),
      publisher('pub-all-three', ['consensus-two']),
      publisher('pub-none', ['start']),
      finish(['pub-budget-human-only', 'pub-budget-consensus-only', 'pub-all-three', 'pub-none']),
    ];

    try {
      for (const mode of ['original', 'reversed', 'interleaved'] as const) {
        const submitted = reorderNodes(nodes, mode);
        const response = await send(submitted);
        expect(response.statusCode).toBe(200);
        const body = response.json();
        expectMatchesOracle(body, submitted, requiredGateTypes);

        const notBefore = body.errors.filter(
          (err: ValidationError) => err.code === 'required_gate_not_before_publisher',
        );
        expect(notBefore).toHaveLength(5);
      }
    } finally {
      await app.close();
    }
  });

  it('reports late-joining branch and downstream gates without crediting publishers', async () => {
    const tenantId = randomUUID();
    const requiredGateTypes: readonly GateType[] = ['budget', 'human', 'consensus'];
    const { reader } = createSyntheticReader(tenantId, requiredGateTypes);
    const { app, send } = setup(tenantId, reader);

    const nodes: TestNode[] = [
      trigger(),
      routing('lane-a', ['start']),
      routing('lane-b', ['start']),
      consensus('consensus-early', ['lane-a', 'lane-b']),
      publisher('pub-before-budget-human', ['consensus-early']),
      budget('budget-after-pub', ['pub-before-budget-human']),
      human('human-after-pub', ['budget-after-pub']),
      publisher('pub-after-all', ['human-after-pub']),
      finish(['pub-after-all']),
    ];

    try {
      for (const mode of ['original', 'reversed'] as const) {
        const submitted = reorderNodes(nodes, mode);
        const response = await send(submitted);
        expect(response.statusCode).toBe(200);
        const body = response.json();
        expectMatchesOracle(body, submitted, requiredGateTypes);

        const earlyIndex = submitted.findIndex((node) => node.id === 'pub-before-budget-human');
        const notBefore = body.errors.filter(
          (err: ValidationError) => err.code === 'required_gate_not_before_publisher',
        );
        expect(sortDiagnostics(notBefore)).toEqual(
          sortDiagnostics([
            {
              code: 'required_gate_not_before_publisher',
              path: ['nodes', String(earlyIndex), 'dependsOn'],
              message:
                'Required budget gate is not an ancestor of publisher pub-before-budget-human.',
            },
            {
              code: 'required_gate_not_before_publisher',
              path: ['nodes', String(earlyIndex), 'dependsOn'],
              message:
                'Required human gate is not an ancestor of publisher pub-before-budget-human.',
            },
          ]),
        );
      }
    } finally {
      await app.close();
    }
  });

  it('distinguishes global absence from missing ancestor coverage across synthetic readers', async () => {
    const graphWithBudgetAndConsensusOnly: TestNode[] = [
      trigger(),
      routing('left', ['start']),
      routing('right', ['start']),
      budget('budget-one', ['left']),
      consensus('consensus-one', ['left', 'right']),
      publisher('pub-covered', ['budget-one', 'consensus-one']),
      publisher('pub-uncovered', ['right']),
      finish(['pub-covered', 'pub-uncovered']),
    ];

    const policyConfigs: Array<{
      requiredGateTypes: readonly GateType[];
      expectedMissingTypes: readonly GateType[];
    }> = [
      {
        requiredGateTypes: ['budget', 'human', 'consensus'],
        expectedMissingTypes: ['human'],
      },
      {
        requiredGateTypes: ['consensus', 'budget'],
        expectedMissingTypes: [],
      },
      {
        requiredGateTypes: ['human'],
        expectedMissingTypes: ['human'],
      },
    ];

    for (const config of policyConfigs) {
      const tenantId = randomUUID();
      const { reader, readSpy } = createSyntheticReader(tenantId, config.requiredGateTypes);
      const { app, send } = setup(tenantId, reader);
      try {
        const submitted = reorderNodes(graphWithBudgetAndConsensusOnly, 'interleaved');
        const response = await send(submitted);
        expect(response.statusCode).toBe(200);
        const body = response.json();
        expectMatchesOracle(body, submitted, config.requiredGateTypes);

        const missing = body.errors.filter(
          (err: ValidationError) => err.code === 'required_gate_missing',
        );
        expect(missing.map((err: ValidationError) => err.message)).toEqual(
          config.expectedMissingTypes.map((type) => `Required gate type ${type} is missing.`),
        );
        expect(readSpy).toHaveBeenCalledTimes(1);
      } finally {
        await app.close();
      }
    }
  });

  it('refuses unauthorized callers without invoking the policy reader', async () => {
    const tenantId = randomUUID();
    const { reader, readSpy } = createSyntheticReader(tenantId, ['budget', 'human', 'consensus']);
    const { app, send, audit } = setup(tenantId, reader, []);

    try {
      const response = await send([
        trigger(),
        publisher('pub-only', ['start']),
        finish(['pub-only']),
      ]);
      expect(response.statusCode).toBe(403);
      expect(readSpy).not.toHaveBeenCalled();
      expect(audit.writeTenant).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId,
          action: 'workflow_validate',
          outcome: 'deny',
          reason: 'access_denied',
        }),
        expect.anything(),
      );
    } finally {
      await app.close();
    }
  });
});
