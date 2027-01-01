import { describe, expect, it } from 'vitest';
import { planAgentCheckResume } from '../src/agent-check-resume-plan.js';
import {
  createPerAgentChecks,
  type PerAgentCheckCreateRequest,
  type PerAgentCheckWriter,
} from '../src/per-agent-check.js';
import type { CheckRunRecord } from '../src/check-run.js';

const headSha = 'c'.repeat(40);
const dashboardOrigin = 'https://app.example.test';

function detailsUrl(runId: string): string {
  return `${dashboardOrigin}/dashboard/runs/${runId}`;
}

function externalId(runId: string, agentId: string): string {
  return `run:${runId}:agent:${agentId}`;
}

function record(request: PerAgentCheckCreateRequest, id: number): CheckRunRecord {
  return {
    id,
    name: request.name,
    headSha: request.head_sha,
    externalId: request.external_id,
    status: 'queued',
    conclusion: null,
    detailsUrl: request.details_url,
  };
}

function recordingWriter(failAfterRecording: string, firstId: number) {
  const requests: PerAgentCheckCreateRequest[] = [];
  const inventory: CheckRunRecord[] = [];
  let nextId = firstId;
  const writer: PerAgentCheckWriter = {
    async create(request, signal) {
      signal?.throwIfAborted();
      requests.push({ ...request });
      const created = record(request, nextId++);
      inventory.push(created);
      if (request.external_id === failAfterRecording) {
        throw new Error(`acknowledgement lost for ${request.external_id}`);
      }
      return created;
    },
  };
  return { writer, requests, inventory };
}

const rosters = {
  runA: [
    { agentId: 'alpha', status: 'completed' as const },
    { agentId: 'skip-a', status: 'skipped' as const },
    { agentId: 'beta', status: 'completed' as const },
    { agentId: 'gamma', status: 'completed' as const },
  ],
  runB: [
    { agentId: 'omega', status: 'completed' as const },
    { agentId: 'alpha', status: 'completed' as const },
    { agentId: 'skip-b', status: 'skipped' as const },
    { agentId: 'beta', status: 'completed' as const },
    { agentId: 'delta', status: 'completed' as const },
  ],
};

describe('per-agent check cross-run recovery', () => {
  it('keeps mixed same-head observations scoped to their run and resumes to the uninterrupted rosters', async () => {
    const runA = 'cross-run-a';
    const runB = 'cross-run-b';
    const storeA = recordingWriter(externalId(runA, 'beta'), 101);
    const storeB = recordingWriter(externalId(runB, 'beta'), 201);
    const optionsA = {
      enabled: true,
      runId: runA,
      headSha,
      dashboardOrigin,
      specialists: rosters.runA,
    };
    const optionsB = {
      enabled: true,
      runId: runB,
      headSha,
      dashboardOrigin,
      specialists: rosters.runB,
    };
    const firstA = createPerAgentChecks(storeA.writer, optionsA);
    const firstB = createPerAgentChecks(storeB.writer, optionsB);

    await expect(firstA.create()).rejects.toThrow(
      `acknowledgement lost for ${externalId(runA, 'beta')}`,
    );
    await expect(firstB.create()).rejects.toThrow(
      `acknowledgement lost for ${externalId(runB, 'beta')}`,
    );
    expect(firstA.created.map(({ agentId }) => agentId)).toEqual(['alpha']);
    expect(firstA.uncertainAgentId).toBe('beta');
    expect(firstB.created.map(({ agentId }) => agentId)).toEqual(['omega', 'alpha']);
    expect(firstB.uncertainAgentId).toBe('beta');

    const mixedInventory = [...storeA.inventory, ...storeB.inventory];
    const mixedA = planAgentCheckResume({
      ...optionsA,
      inventoryComplete: true,
      priorConfirmations: firstA.created,
      ...(firstA.uncertainAgentId !== undefined
        ? { uncertainAgentId: firstA.uncertainAgentId }
        : {}),
      inventory: mixedInventory,
    });
    const mixedB = planAgentCheckResume({
      ...optionsB,
      inventoryComplete: true,
      priorConfirmations: firstB.created,
      ...(firstB.uncertainAgentId !== undefined
        ? { uncertainAgentId: firstB.uncertainAgentId }
        : {}),
      inventory: mixedInventory,
    });
    expect(mixedA.confirmedAgentIds).toEqual(['alpha', 'beta']);
    expect(mixedA.unresolvedAgentIds).toEqual([]);
    expect(mixedA.remainingSpecialists).toEqual([{ agentId: 'gamma', status: 'completed' }]);
    expect(mixedB.confirmedAgentIds).toEqual(['omega', 'alpha', 'beta']);
    expect(mixedB.unresolvedAgentIds).toEqual([]);
    expect(mixedB.remainingSpecialists).toEqual([{ agentId: 'delta', status: 'completed' }]);

    const onlyOtherRun = planAgentCheckResume({
      ...optionsA,
      inventoryComplete: true,
      uncertainAgentId: 'beta',
      inventory: storeB.inventory,
    });
    expect(onlyOtherRun.confirmedAgentIds).toEqual([]);
    expect(onlyOtherRun.unresolvedAgentIds).toEqual(['beta']);
    expect(onlyOtherRun.remainingSpecialists.map(({ agentId }) => agentId)).toEqual([
      'alpha',
      'gamma',
    ]);

    const partitionedA = planAgentCheckResume({
      ...optionsA,
      inventoryComplete: true,
      priorConfirmations: firstA.created,
      ...(firstA.uncertainAgentId !== undefined
        ? { uncertainAgentId: firstA.uncertainAgentId }
        : {}),
      inventory: storeA.inventory,
    });
    const partitionedB = planAgentCheckResume({
      ...optionsB,
      inventoryComplete: true,
      priorConfirmations: firstB.created,
      ...(firstB.uncertainAgentId !== undefined
        ? { uncertainAgentId: firstB.uncertainAgentId }
        : {}),
      inventory: storeB.inventory,
    });
    expect(partitionedA).toEqual(mixedA);
    expect(partitionedB).toEqual(mixedB);

    const resumedA = createPerAgentChecks(storeA.writer, {
      ...optionsA,
      specialists: partitionedA.remainingSpecialists,
    });
    const resumedB = createPerAgentChecks(storeB.writer, {
      ...optionsB,
      specialists: partitionedB.remainingSpecialists,
    });
    await resumedA.create();
    await resumedB.create();

    expect(storeA.requests.map(({ external_id }) => external_id)).toEqual(
      ['alpha', 'beta', 'gamma'].map((agentId) => externalId(runA, agentId)),
    );
    expect(storeB.requests.map(({ external_id }) => external_id)).toEqual(
      ['omega', 'alpha', 'beta', 'delta'].map((agentId) => externalId(runB, agentId)),
    );
    expect([...storeA.inventory, ...storeB.inventory].map(({ id }) => id)).toEqual([
      101, 102, 103, 201, 202, 203, 204,
    ]);
    for (const [runId, records] of [
      [runA, storeA.inventory],
      [runB, storeB.inventory],
    ] as const) {
      for (const check of records) {
        expect(check.headSha).toBe(headSha);
        expect(check.detailsUrl).toBe(detailsUrl(runId));
      }
    }
    expect(
      storeA.requests.filter(({ external_id }) => external_id === externalId(runA, 'beta')),
    ).toHaveLength(1);
    expect(
      storeB.requests.filter(({ external_id }) => external_id === externalId(runB, 'beta')),
    ).toHaveLength(1);
    expect(
      storeA.requests.some(({ external_id }) => external_id === externalId(runA, 'skip-a')),
    ).toBe(false);
    expect(
      storeB.requests.some(({ external_id }) => external_id === externalId(runB, 'skip-b')),
    ).toBe(false);
  });

  it('keeps a disabled publication empty beside enabled evidence on the same head', async () => {
    const enabledOptions = {
      enabled: true,
      runId: 'enabled-run',
      headSha,
      dashboardOrigin,
      specialists: rosters.runA,
    };
    const disabledOptions = {
      enabled: false,
      runId: 'disabled-run',
      headSha,
      dashboardOrigin,
      specialists: rosters.runB,
    };
    const enabledStore = recordingWriter(externalId('enabled-run', 'beta'), 301);
    const disabledStore = recordingWriter('', 401);
    const enabled = createPerAgentChecks(enabledStore.writer, enabledOptions);
    const disabled = createPerAgentChecks(disabledStore.writer, disabledOptions);
    await expect(enabled.create()).rejects.toThrow('acknowledgement lost');
    expect(await disabled.create()).toEqual([]);

    const plan = planAgentCheckResume({
      ...disabledOptions,
      inventoryComplete: true,
      inventory: [...enabledStore.inventory, ...disabledStore.inventory],
    });
    expect(plan).toEqual({
      confirmedAgentIds: [],
      unresolvedAgentIds: [],
      remainingSpecialists: [],
    });
    expect(disabledStore.requests).toEqual([]);
  });
});
