import { describe, expect, it } from 'vitest';
import { planAgentCheckResume } from '../src/agent-check-resume-plan.js';
import {
  createPerAgentChecks,
  type PerAgentCheckCreateRequest,
  type PerAgentCheckWriter,
} from '../src/per-agent-check.js';
import type { CheckRunRecord } from '../src/check-run.js';

const runId = 'run-restart-1';
const headSha = 'b'.repeat(40);
const dashboardOrigin = 'https://app.example.test';
const detailsUrl = `${dashboardOrigin}/dashboard/runs/${runId}`;

const mixedRoster = [
  { agentId: 'alpha', status: 'completed' as const },
  { agentId: 'skipped-agent', status: 'skipped' as const },
  { agentId: 'beta', status: 'completed' as const },
  { agentId: 'missing-agent', status: 'missing' as const },
  { agentId: 'failed-agent', status: 'failed' as const },
  { agentId: 'gamma', status: 'completed' as const },
  { agentId: 'delta', status: 'completed' as const },
];

const eligibleIds = ['alpha', 'beta', 'gamma', 'delta'];
const ineligibleIds = ['skipped-agent', 'missing-agent', 'failed-agent'];

const baseOptions = {
  enabled: true,
  runId,
  headSha,
  dashboardOrigin,
  specialists: mixedRoster,
};

function makeCheckRecord(
  request: PerAgentCheckCreateRequest,
  id: number,
  overrides: Partial<CheckRunRecord> = {},
): CheckRunRecord {
  return Object.freeze({
    id,
    name: request.name,
    headSha: request.head_sha,
    externalId: request.external_id,
    status: 'queued',
    conclusion: null,
    detailsUrl: request.details_url,
    ...overrides,
  });
}

function externalIdFor(agentId: string): string {
  return `run:${runId}:agent:${agentId}`;
}

interface RecordingWriterConfig {
  readonly loseAckFor?: ReadonlySet<string>;
  readonly dropWithoutRecordingFor?: ReadonlySet<string>;
  readonly onAfterRecord?: (request: PerAgentCheckCreateRequest, callCount: number) => void;
}

function createRecordingWriter(config: RecordingWriterConfig = {}) {
  const requests: PerAgentCheckCreateRequest[] = [];
  const inventory: CheckRunRecord[] = [];
  let nextId = 1;

  const writer: PerAgentCheckWriter = {
    async create(request, signal) {
      signal?.throwIfAborted();
      requests.push(Object.freeze({ ...request }));
      const callCount = requests.length;

      if (config.dropWithoutRecordingFor?.has(request.external_id)) {
        throw new Error(`lost dispatch before observation for ${request.external_id}`);
      }

      const recorded = makeCheckRecord(request, nextId++);
      inventory.push(recorded);
      config.onAfterRecord?.(request, callCount);

      if (config.loseAckFor?.has(request.external_id)) {
        throw new Error(`acknowledgement lost after recording ${request.external_id}`);
      }

      return recorded;
    },
  };

  return {
    writer,
    requests,
    inventory,
    snapshotInventory(): readonly CheckRunRecord[] {
      return Object.freeze(inventory.map((entry) => Object.freeze({ ...entry })));
    },
    countsByExternalId(): ReadonlyMap<string, number> {
      const counts = new Map<string, number>();
      for (const req of requests) {
        counts.set(req.external_id, (counts.get(req.external_id) ?? 0) + 1);
      }
      return counts;
    },
  };
}

describe('per-agent check restart replay', () => {
  it('completes an interrupted mixed-roster publication across two fresh instances with one create per eligible agent', async () => {
    const store = createRecordingWriter({
      loseAckFor: new Set([externalIdFor('beta')]),
    });

    const firstAttempt = createPerAgentChecks(store.writer, baseOptions);
    await expect(firstAttempt.create()).rejects.toThrow(
      `acknowledgement lost after recording ${externalIdFor('beta')}`,
    );

    expect(firstAttempt.created.map((entry) => entry.agentId)).toEqual(['alpha']);
    expect(firstAttempt.uncertainAgentId).toBe('beta');
    expect(store.inventory.map((entry) => entry.externalId)).toEqual([
      externalIdFor('alpha'),
      externalIdFor('beta'),
    ]);

    const resumePlan = planAgentCheckResume({
      ...baseOptions,
      inventoryComplete: true,
      priorConfirmations: firstAttempt.created,
      ...(firstAttempt.uncertainAgentId !== undefined
        ? { uncertainAgentId: firstAttempt.uncertainAgentId }
        : {}),
      inventory: store.snapshotInventory(),
    });

    expect(resumePlan.confirmedAgentIds).toEqual(['alpha', 'beta']);
    expect(resumePlan.unresolvedAgentIds).toEqual([]);
    expect(resumePlan.remainingSpecialists).toEqual([
      { agentId: 'gamma', status: 'completed' },
      { agentId: 'delta', status: 'completed' },
    ]);

    const secondAttempt = createPerAgentChecks(store.writer, {
      ...baseOptions,
      specialists: resumePlan.remainingSpecialists,
    });
    const resumedCreated = await secondAttempt.create();

    expect(resumedCreated.map((entry) => entry.agentId)).toEqual(['gamma', 'delta']);
    expect(secondAttempt.uncertainAgentId).toBeUndefined();

    expect(store.requests.map((req) => req.external_id)).toEqual(eligibleIds.map(externalIdFor));
    expect(store.inventory).toHaveLength(eligibleIds.length);
    for (const agentId of eligibleIds) {
      expect(store.countsByExternalId().get(externalIdFor(agentId))).toBe(1);
    }
    for (const agentId of ineligibleIds) {
      expect(store.countsByExternalId().get(externalIdFor(agentId))).toBeUndefined();
    }
    for (const record of store.inventory) {
      expect(record.status).toBe('queued');
      expect(record.conclusion).toBeNull();
      expect(record.headSha).toBe(headSha);
      expect(record.detailsUrl).toBe(detailsUrl);
    }
  });

  it('holds a missing uncertain observation unresolved and never retries it on resume', async () => {
    const store = createRecordingWriter({
      dropWithoutRecordingFor: new Set([externalIdFor('beta')]),
    });

    const firstAttempt = createPerAgentChecks(store.writer, baseOptions);
    await expect(firstAttempt.create()).rejects.toThrow(
      `lost dispatch before observation for ${externalIdFor('beta')}`,
    );

    expect(firstAttempt.created.map((entry) => entry.agentId)).toEqual(['alpha']);
    expect(firstAttempt.uncertainAgentId).toBe('beta');
    expect(store.inventory.map((entry) => entry.externalId)).toEqual([externalIdFor('alpha')]);

    const resumePlan = planAgentCheckResume({
      ...baseOptions,
      inventoryComplete: true,
      priorConfirmations: firstAttempt.created,
      ...(firstAttempt.uncertainAgentId !== undefined
        ? { uncertainAgentId: firstAttempt.uncertainAgentId }
        : {}),
      inventory: store.snapshotInventory(),
    });

    expect(resumePlan.confirmedAgentIds).toEqual(['alpha']);
    expect(resumePlan.unresolvedAgentIds).toEqual(['beta']);
    expect(resumePlan.remainingSpecialists).toEqual([
      { agentId: 'gamma', status: 'completed' },
      { agentId: 'delta', status: 'completed' },
    ]);

    const secondAttempt = createPerAgentChecks(store.writer, {
      ...baseOptions,
      specialists: resumePlan.remainingSpecialists,
    });
    await secondAttempt.create();

    expect(store.requests.map((req) => req.external_id)).toEqual([
      externalIdFor('alpha'),
      externalIdFor('beta'),
      externalIdFor('gamma'),
      externalIdFor('delta'),
    ]);
    expect(store.inventory.map((entry) => entry.externalId)).toEqual([
      externalIdFor('alpha'),
      externalIdFor('gamma'),
      externalIdFor('delta'),
    ]);
    expect(store.countsByExternalId().get(externalIdFor('beta'))).toBe(1);
  });

  it('holds conflicting and duplicate external identities unresolved and never retries them', async () => {
    const store = createRecordingWriter({
      loseAckFor: new Set([externalIdFor('beta')]),
    });

    const firstAttempt = createPerAgentChecks(store.writer, baseOptions);
    await expect(firstAttempt.create()).rejects.toThrow(
      `acknowledgement lost after recording ${externalIdFor('beta')}`,
    );

    const conflictingInventory: CheckRunRecord[] = [
      store.inventory[0]!,
      {
        ...store.inventory[1]!,
        detailsUrl: `${dashboardOrigin}/dashboard/runs/other-run`,
      },
      {
        id: 90,
        name: `CompleteTech Review / gamma`,
        headSha,
        externalId: externalIdFor('gamma'),
        status: 'queued',
        conclusion: null,
        detailsUrl,
      },
      {
        id: 91,
        name: `CompleteTech Review / gamma`,
        headSha,
        externalId: externalIdFor('gamma'),
        status: 'queued',
        conclusion: null,
        detailsUrl,
      },
    ];

    const resumePlan = planAgentCheckResume({
      ...baseOptions,
      inventoryComplete: true,
      priorConfirmations: firstAttempt.created,
      ...(firstAttempt.uncertainAgentId !== undefined
        ? { uncertainAgentId: firstAttempt.uncertainAgentId }
        : {}),
      inventory: conflictingInventory,
    });

    expect(resumePlan.confirmedAgentIds).toEqual(['alpha']);
    expect(resumePlan.unresolvedAgentIds).toEqual(['beta', 'gamma']);
    expect(resumePlan.remainingSpecialists).toEqual([{ agentId: 'delta', status: 'completed' }]);

    const secondAttempt = createPerAgentChecks(store.writer, {
      ...baseOptions,
      specialists: resumePlan.remainingSpecialists,
    });
    await secondAttempt.create();

    expect(store.requests.map((req) => req.external_id)).toEqual([
      externalIdFor('alpha'),
      externalIdFor('beta'),
      externalIdFor('delta'),
    ]);
    expect(store.countsByExternalId().get(externalIdFor('beta'))).toBe(1);
    expect(store.countsByExternalId().get(externalIdFor('gamma'))).toBeUndefined();
  });

  it('resumes cleanly after cancellation before the next create', async () => {
    const controller = new AbortController();
    const cancelReason = new Error('cancelled before beta');
    const store = createRecordingWriter({
      onAfterRecord(request) {
        if (request.external_id === externalIdFor('alpha')) {
          controller.abort(cancelReason);
        }
      },
    });

    const firstAttempt = createPerAgentChecks(store.writer, baseOptions);
    await expect(firstAttempt.create(controller.signal)).rejects.toBe(cancelReason);

    expect(firstAttempt.created.map((entry) => entry.agentId)).toEqual(['alpha']);
    expect(firstAttempt.uncertainAgentId).toBeUndefined();
    expect(store.requests.map((req) => req.external_id)).toEqual([externalIdFor('alpha')]);

    const resumePlan = planAgentCheckResume({
      ...baseOptions,
      inventoryComplete: true,
      priorConfirmations: firstAttempt.created,
      ...(firstAttempt.uncertainAgentId !== undefined
        ? { uncertainAgentId: firstAttempt.uncertainAgentId }
        : {}),
      inventory: store.snapshotInventory(),
    });

    expect(resumePlan.confirmedAgentIds).toEqual(['alpha']);
    expect(resumePlan.unresolvedAgentIds).toEqual([]);
    expect(resumePlan.remainingSpecialists).toEqual([
      { agentId: 'beta', status: 'completed' },
      { agentId: 'gamma', status: 'completed' },
      { agentId: 'delta', status: 'completed' },
    ]);

    const secondAttempt = createPerAgentChecks(store.writer, {
      ...baseOptions,
      specialists: resumePlan.remainingSpecialists,
    });
    await secondAttempt.create();

    expect(store.requests.map((req) => req.external_id)).toEqual(eligibleIds.map(externalIdFor));
    for (const agentId of eligibleIds) {
      expect(store.countsByExternalId().get(externalIdFor(agentId))).toBe(1);
    }
    for (const agentId of ineligibleIds) {
      expect(store.countsByExternalId().get(externalIdFor(agentId))).toBeUndefined();
    }
  });

  it('sends no creates when cancelled before the first request and allows a clean restart', async () => {
    const controller = new AbortController();
    const cancelReason = new Error('cancelled before start');
    controller.abort(cancelReason);
    const store = createRecordingWriter();

    const firstAttempt = createPerAgentChecks(store.writer, baseOptions);
    await expect(firstAttempt.create(controller.signal)).rejects.toBe(cancelReason);

    expect(firstAttempt.created).toEqual([]);
    expect(firstAttempt.uncertainAgentId).toBeUndefined();
    expect(store.requests).toEqual([]);

    const resumePlan = planAgentCheckResume({
      ...baseOptions,
      inventoryComplete: true,
      priorConfirmations: firstAttempt.created,
      ...(firstAttempt.uncertainAgentId !== undefined
        ? { uncertainAgentId: firstAttempt.uncertainAgentId }
        : {}),
      inventory: store.snapshotInventory(),
    });

    expect(resumePlan.confirmedAgentIds).toEqual([]);
    expect(resumePlan.unresolvedAgentIds).toEqual([]);
    expect(resumePlan.remainingSpecialists).toEqual(
      eligibleIds.map((agentId) => ({ agentId, status: 'completed' as const })),
    );

    const secondAttempt = createPerAgentChecks(store.writer, {
      ...baseOptions,
      specialists: resumePlan.remainingSpecialists,
    });
    await secondAttempt.create();

    expect(store.requests.map((req) => req.external_id)).toEqual(eligibleIds.map(externalIdFor));
  });

  it('performs no creates when disabled or omitted', async () => {
    const store = createRecordingWriter();
    const { enabled: _ignored, ...defaultOptions } = baseOptions;

    const disabledAttempt = createPerAgentChecks(store.writer, {
      ...baseOptions,
      enabled: false,
    });
    expect(await disabledAttempt.create()).toEqual([]);

    const disabledPlan = planAgentCheckResume({
      ...baseOptions,
      enabled: false,
      inventoryComplete: true,
      inventory: store.snapshotInventory(),
    });
    expect(disabledPlan).toEqual({
      confirmedAgentIds: [],
      unresolvedAgentIds: [],
      remainingSpecialists: [],
    });

    const defaultAttempt = createPerAgentChecks(store.writer, defaultOptions);
    expect(await defaultAttempt.create()).toEqual([]);

    const defaultPlan = planAgentCheckResume({
      ...defaultOptions,
      inventoryComplete: true,
      inventory: store.snapshotInventory(),
    });
    expect(defaultPlan).toEqual({
      confirmedAgentIds: [],
      unresolvedAgentIds: [],
      remainingSpecialists: [],
    });

    expect(store.requests).toEqual([]);
    expect(store.inventory).toEqual([]);
  });

  it('excludes skipped, missing, and failed specialists across both attempts and resume planning', async () => {
    const store = createRecordingWriter();
    const ineligibleOnly = [
      { agentId: 'skipped-agent', status: 'skipped' as const },
      { agentId: 'missing-agent', status: 'missing' as const },
      { agentId: 'failed-agent', status: 'failed' as const },
    ];
    const options = {
      ...baseOptions,
      specialists: ineligibleOnly,
    };

    const firstAttempt = createPerAgentChecks(store.writer, options);
    expect(await firstAttempt.create()).toEqual([]);

    const resumePlan = planAgentCheckResume({
      ...options,
      inventoryComplete: true,
      priorConfirmations: firstAttempt.created,
      ...(firstAttempt.uncertainAgentId !== undefined
        ? { uncertainAgentId: firstAttempt.uncertainAgentId }
        : {}),
      inventory: store.snapshotInventory(),
    });
    expect(resumePlan).toEqual({
      confirmedAgentIds: [],
      unresolvedAgentIds: [],
      remainingSpecialists: [],
    });

    const secondAttempt = createPerAgentChecks(store.writer, {
      ...options,
      specialists: resumePlan.remainingSpecialists,
    });
    expect(await secondAttempt.create()).toEqual([]);

    expect(store.requests).toEqual([]);
    expect(store.inventory).toEqual([]);
  });
});
