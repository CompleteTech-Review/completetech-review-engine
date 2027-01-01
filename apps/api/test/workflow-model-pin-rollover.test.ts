import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '@ctr/config';
import { buildApp } from '../src/app.js';
import type { VerifiedPrincipal } from '../src/authorization.js';
import type {
  WorkflowModelTurnPin,
  WorkflowPolicyReader,
  WorkflowTenantPolicySnapshot,
} from '../src/workflow-validation.js';

interface ValidationError {
  code: string;
  path: string[];
  message: string;
}

interface ValidationResponse {
  valid: boolean;
  graphValid: boolean;
  complete: boolean;
  errors: ValidationError[];
}

interface ModelTurnSpec {
  id: string;
  provider: string;
  model: string;
  modelRevision: string;
}

const tenantId = randomUUID();
const principal: VerifiedPrincipal = {
  tenantId,
  actor: { type: 'user', id: 'user-rollover' },
  actions: ['workflow_validate'],
};

const UNAVAILABLE_POLICY_DIAGNOSTICS: readonly ValidationError[] = [
  {
    code: 'tier_mappings_unavailable',
    path: [],
    message: 'Tenant tier mappings and model availability must be resolved before activation.',
  },
  {
    code: 'independence_unavailable',
    path: [],
    message:
      'Reviewer independence must be verified against resolved assignments before activation.',
  },
  {
    code: 'permissions_unavailable',
    path: [],
    message: 'Repository, human and publication permissions must be verified before activation.',
  },
  {
    code: 'budget_policy_unavailable',
    path: [],
    message: 'Tenant and run budget policy must be verified before activation.',
  },
];

const pinA1: WorkflowModelTurnPin = {
  provider: 'provider-a',
  model: 'review-model',
  modelRevision: 'rev-1',
};
const pinA2: WorkflowModelTurnPin = {
  provider: 'provider-a',
  model: 'review-model',
  modelRevision: 'rev-2',
};
const pinA3: WorkflowModelTurnPin = {
  provider: 'provider-a',
  model: 'review-model',
  modelRevision: 'rev-3',
};
const pinB2: WorkflowModelTurnPin = {
  provider: 'provider-b',
  model: 'review-model',
  modelRevision: 'rev-2',
};

const baseTurns: readonly ModelTurnSpec[] = [
  { id: 'turn-a-r1', ...pinA1 },
  { id: 'turn-a-r2', ...pinA2 },
  { id: 'turn-a-r3', ...pinA3 },
  { id: 'turn-b-r2', ...pinB2 },
];

const reorderedSharedPinTurns: readonly ModelTurnSpec[] = [
  { id: 'turn-b-r2', ...pinB2 },
  { id: 'turn-a-r2-copy', ...pinA2 },
  { id: 'turn-a-r3', ...pinA3 },
  { id: 'turn-a-r1', ...pinA1 },
  { id: 'turn-a-r2-primary', ...pinA2 },
];

function buildDocument(turns: readonly ModelTurnSpec[]) {
  return {
    schemaVersion: 1,
    key: 'model-pin-rollover',
    version: 1,
    nodes: [
      { id: 'start', type: 'trigger', dependsOn: [], config: { event: 'pull_request' } },
      ...turns.map((turn) => ({
        id: turn.id,
        type: 'model_turn',
        dependsOn: ['start'],
        config: {
          provider: turn.provider,
          model: turn.model,
          modelRevision: turn.modelRevision,
          context: 'fresh',
          maxOutputTokens: 100,
          timeoutMs: 1000,
          maxCostMicrousd: 1000,
        },
      })),
      {
        id: 'end',
        type: 'finish',
        dependsOn: turns.map((turn) => turn.id),
        config: {},
      },
    ],
  };
}

function pinKey(pin: WorkflowModelTurnPin): string {
  return JSON.stringify([pin.provider, pin.model, pin.modelRevision]);
}

function expectedUnavailableErrors(
  turns: readonly ModelTurnSpec[],
  availableModelTurns: readonly WorkflowModelTurnPin[] | undefined,
): ValidationError[] {
  if (!availableModelTurns) return [];
  const available = new Set(availableModelTurns.map(pinKey));
  return turns.flatMap((turn, turnIndex) => {
    if (available.has(pinKey(turn))) return [];
    return [
      {
        code: 'model_turn_unavailable',
        path: ['nodes', String(turnIndex + 1), 'config'],
        message: `Model turn ${turn.id} (${turn.provider}/${turn.model}@${turn.modelRevision}) is not in the tenant's available pinned model inventory.`,
      },
    ];
  });
}

function makeSnapshot(
  availableModelTurns: readonly WorkflowModelTurnPin[] | undefined,
): WorkflowTenantPolicySnapshot {
  const base: WorkflowTenantPolicySnapshot = {
    tenantId,
    requiredGateTypes: [],
    nodeCostCeilingsMicrousd: {},
  };
  return availableModelTurns === undefined ? base : { ...base, availableModelTurns };
}

interface RolloverStep {
  label: string;
  availableModelTurns: readonly WorkflowModelTurnPin[] | undefined;
  expectedUnavailableIds: readonly string[];
}

const rolloverSequence: readonly RolloverStep[] = [
  {
    label: 'initial full inventory',
    availableModelTurns: [pinA1, pinA2, pinA3, pinB2],
    expectedUnavailableIds: [],
  },
  {
    label: 'overlapping rev-1 and rev-2 with provider-b rev-2',
    availableModelTurns: [pinA1, pinA2, pinB2],
    expectedUnavailableIds: ['turn-a-r3'],
  },
  {
    label: 'overlapping rev-2 and rev-3 after rev-1 retires',
    availableModelTurns: [pinA2, pinA3],
    expectedUnavailableIds: ['turn-a-r1', 'turn-b-r2'],
  },
  {
    label: 'provider-b rev-2 does not satisfy provider-a rev-2',
    availableModelTurns: [pinB2],
    expectedUnavailableIds: ['turn-a-r1', 'turn-a-r2', 'turn-a-r3'],
  },
  {
    label: 'rollback restores rev-1 and rev-2 only',
    availableModelTurns: [pinA1, pinA2],
    expectedUnavailableIds: ['turn-a-r3', 'turn-b-r2'],
  },
  {
    label: 'explicit empty list marks every model turn unavailable',
    availableModelTurns: [],
    expectedUnavailableIds: ['turn-a-r1', 'turn-a-r2', 'turn-a-r3', 'turn-b-r2'],
  },
  {
    label: 'omitted inventory reports no model_turn_unavailable diagnostics',
    availableModelTurns: undefined,
    expectedUnavailableIds: [],
  },
];

function setup(read: WorkflowPolicyReader['read']) {
  const reader = { read: vi.fn(read) };
  const audit = {
    writeTenant: vi.fn().mockResolvedValue(undefined),
    writeSecurity: vi.fn().mockResolvedValue(undefined),
  };
  const app = buildApp({
    config: parseConfig({ NODE_ENV: 'test', LOG_LEVEL: 'silent' }),
    authorization: {
      audit,
      resolve: async () => principal,
    },
    workflowPolicyReader: reader,
  });
  const send = (payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: '/workflow-versions/validate',
      headers: { 'x-tenant-id': tenantId },
      payload,
    });
  return { app, reader, audit, send };
}

function assertRolloverResponse(
  body: ValidationResponse,
  turns: readonly ModelTurnSpec[],
  step: RolloverStep,
) {
  expect(body.valid, step.label).toBe(false);
  expect(body.graphValid, step.label).toBe(true);
  expect(body.complete, step.label).toBe(false);

  const expectedErrors = [
    ...UNAVAILABLE_POLICY_DIAGNOSTICS,
    ...expectedUnavailableErrors(turns, step.availableModelTurns),
  ];
  expect(body.errors, step.label).toEqual(expectedErrors);
  expect(
    body.errors.filter((issue) => issue.code === 'mandatory_gates_unavailable'),
    step.label,
  ).toEqual([]);

  const unavailableNodes = turns
    .filter((turn) => {
      if (!step.availableModelTurns) return false;
      const available = new Set(step.availableModelTurns.map(pinKey));
      return !available.has(pinKey(turn));
    })
    .map((turn) => turn.id);
  expect(unavailableNodes, step.label).toEqual(step.expectedUnavailableIds);
}

describe('workflow model pin rollover', () => {
  it('rotates one tenant inventory through overlap, retirement, rollback, empty and omitted states', async () => {
    const snapshots = rolloverSequence.map((step) => makeSnapshot(step.availableModelTurns));
    let callIndex = 0;
    const h = setup(async (requestedTenantId) => {
      expect(requestedTenantId).toBe(tenantId);
      const snapshot = snapshots[callIndex++];
      if (!snapshot) throw new Error('unexpected policy read');
      return snapshot;
    });
    try {
      const doc = buildDocument(baseTurns);
      for (const step of rolloverSequence) {
        const response = await h.send(doc);
        expect(response.statusCode, step.label).toBe(200);
        assertRolloverResponse(response.json() as ValidationResponse, baseTurns, step);
      }
      expect(h.reader.read).toHaveBeenCalledTimes(rolloverSequence.length);
      expect(h.audit.writeTenant).toHaveBeenCalledTimes(rolloverSequence.length);
    } finally {
      await h.app.close();
    }
  });

  it('tracks reordered nodes and two nodes sharing the same pin without carrying availability forward', async () => {
    const sequence: readonly RolloverStep[] = [
      {
        label: 'initial full inventory for reordered shared-pin graph',
        availableModelTurns: [pinA1, pinA2, pinA3, pinB2],
        expectedUnavailableIds: [],
      },
      {
        label: 'overlapping rev-1 and rev-3 retires shared pin on both nodes',
        availableModelTurns: [pinA1, pinA3],
        expectedUnavailableIds: ['turn-b-r2', 'turn-a-r2-copy', 'turn-a-r2-primary'],
      },
      {
        label: 'provider-b rev-2 leaves both provider-a rev-2 nodes unavailable',
        availableModelTurns: [pinB2],
        expectedUnavailableIds: ['turn-a-r2-copy', 'turn-a-r3', 'turn-a-r1', 'turn-a-r2-primary'],
      },
      {
        label: 'rollback to provider-a rev-2 restores both shared-pin nodes together',
        availableModelTurns: [pinA2],
        expectedUnavailableIds: ['turn-b-r2', 'turn-a-r3', 'turn-a-r1'],
      },
      {
        label: 'explicit empty list rejects every node including both shared-pin nodes',
        availableModelTurns: [],
        expectedUnavailableIds: [
          'turn-b-r2',
          'turn-a-r2-copy',
          'turn-a-r3',
          'turn-a-r1',
          'turn-a-r2-primary',
        ],
      },
      {
        label: 'omitted inventory yields no model_turn_unavailable errors after prior inventories',
        availableModelTurns: undefined,
        expectedUnavailableIds: [],
      },
    ];
    let callIndex = 0;
    const h = setup(async () => {
      const step = sequence[callIndex++];
      if (!step) throw new Error('unexpected policy read');
      return makeSnapshot(step.availableModelTurns);
    });
    try {
      const doc = buildDocument(reorderedSharedPinTurns);
      for (const step of sequence) {
        const response = await h.send(doc);
        expect(response.statusCode, step.label).toBe(200);
        assertRolloverResponse(
          response.json() as ValidationResponse,
          reorderedSharedPinTurns,
          step,
        );
      }
      expect(h.reader.read).toHaveBeenCalledTimes(sequence.length);
    } finally {
      await h.app.close();
    }
  });
});
