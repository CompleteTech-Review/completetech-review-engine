import { describe, expect, it } from 'vitest';
import { mapWorkflowStateToCheck } from '@ctr/core';
import {
  AGGREGATE_CHECK_NAME,
  createAggregateCheckLifecycle,
  type CheckRunCreateRequest,
  type CheckRunRecord,
  type CheckRunUpdateRequest,
  type CheckRunWriter,
} from '../src/check-run.js';
import { projectResultHistory, type HistoricalResult } from '../src/result-history.js';

const origin = 'https://app.example.test';
const runId = 'history-head-change';
const requiredAgents = ['security', 'quality'];
const heads = ['a', 'b', 'c', 'd'].map((char) => char.repeat(40));

function inMemoryWriter() {
  const records = new Map<number, CheckRunRecord>();
  const writes: { id: number; status: string; headSha: string; conclusion: string | null }[] = [];
  let nextId = 1;
  const writer: CheckRunWriter = {
    async create(request: CheckRunCreateRequest) {
      const record: CheckRunRecord = {
        id: nextId++,
        name: request.name,
        headSha: request.head_sha,
        externalId: request.external_id,
        status: 'queued',
        conclusion: null,
        detailsUrl: request.details_url,
      };
      records.set(record.id, record);
      writes.push({
        id: record.id,
        status: record.status,
        headSha: record.headSha,
        conclusion: null,
      });
      return record;
    },
    async get(id) {
      const record = records.get(id);
      if (!record) throw new Error(`unknown check ${id}`);
      return record;
    },
    async update(id: number, request: CheckRunUpdateRequest) {
      const previous = records.get(id);
      if (!previous) throw new Error(`unknown check ${id}`);
      const record: CheckRunRecord = {
        ...previous,
        status: request.status,
        conclusion: request.status === 'completed' ? request.conclusion : null,
      };
      records.set(id, record);
      writes.push({
        id,
        status: record.status,
        headSha: record.headSha,
        conclusion: record.conclusion,
      });
      return record;
    },
  };
  return { writer, records, writes };
}

function result(
  id: string,
  agentId: string,
  headSha: string,
  outcome: HistoricalResult['outcome'],
): HistoricalResult {
  return { id, agentId, headSha, outcome };
}

function checkFor(
  headSha: string,
  state: 'approved' | 'incomplete' | 'changes_requested',
  blocking: boolean,
) {
  const mapping = mapWorkflowStateToCheck({
    state,
    failureMode: 'fail_closed',
    mandatoryAgentAffected: state === 'incomplete',
    blockingFindingPresent: blocking,
  });
  return {
    name: AGGREGATE_CHECK_NAME,
    head_sha: headSha,
    status: 'completed' as const,
    conclusion: mapping.checkConclusion,
    output: { title: AGGREGATE_CHECK_NAME, summary: state, text: state },
  };
}

describe('history projection and aggregate check across successive heads', () => {
  it('keeps stale results visible while each independent lifecycle publishes only its head conclusion', async () => {
    const { writer, records, writes } = inMemoryWriter();
    const snapshots = [
      [
        result('a-security', 'security', heads[0]!, 'non_blocking'),
        result('a-quality', 'quality', heads[0]!, 'non_blocking'),
      ],
      [
        result('a-security', 'security', heads[0]!, 'non_blocking'),
        result('a-quality', 'quality', heads[0]!, 'non_blocking'),
        result('b-security', 'security', heads[1]!, 'non_blocking'),
      ],
      [
        result('a-security', 'security', heads[0]!, 'non_blocking'),
        result('a-quality', 'quality', heads[0]!, 'non_blocking'),
        result('b-security', 'security', heads[1]!, 'non_blocking'),
        result('c-security', 'security', heads[2]!, 'blocking'),
        result('c-quality', 'quality', heads[2]!, 'non_blocking'),
      ],
      [
        result('a-security', 'security', heads[0]!, 'non_blocking'),
        result('a-quality', 'quality', heads[0]!, 'non_blocking'),
        result('b-security', 'security', heads[1]!, 'non_blocking'),
        result('c-security', 'security', heads[2]!, 'blocking'),
        result('c-quality', 'quality', heads[2]!, 'non_blocking'),
        result('d-security', 'security', heads[3]!, 'non_blocking'),
        result('d-quality', 'quality', heads[3]!, 'non_blocking'),
      ],
    ];
    const projections = snapshots.map((results, index) =>
      projectResultHistory({ headSha: heads[index]!, requiredAgents, results }),
    );
    expect(projections.map(({ conclusion }) => conclusion)).toEqual([
      'non_blocking',
      'incomplete',
      'blocking',
      'non_blocking',
    ]);
    expect(projections[1]!.history.filter(({ stale }) => stale)).toHaveLength(2);
    expect(projections[2]!.history.filter(({ stale }) => stale)).toHaveLength(3);
    expect(projections[3]!.history.find(({ id }) => id === 'c-security')).toMatchObject({
      stale: true,
      outcome: 'blocking',
    });

    const lifecycles = heads.map((headSha, index) =>
      createAggregateCheckLifecycle(writer, {
        runId: `${runId}-${index}`,
        headSha,
        dashboardOrigin: origin,
        now: () => new Date('2027-01-01T00:00:00.000Z'),
      }),
    );
    await Promise.all(lifecycles.map((lifecycle) => lifecycle.queue()));
    await Promise.all(lifecycles.map((lifecycle) => lifecycle.start()));

    const states = ['approved', 'incomplete', 'changes_requested', 'approved'] as const;
    const checkConclusions = ['success', 'action_required', 'failure', 'success'];
    for (let index = 1; index < lifecycles.length; index += 1) {
      const completed = await lifecycles[index]!.complete({
        runId: `${runId}-${index}`,
        check: checkFor(
          heads[index]!,
          states[index]!,
          projections[index]!.conclusion === 'blocking',
        ),
      });
      expect(completed).toMatchObject({
        id: index + 1,
        name: AGGREGATE_CHECK_NAME,
        headSha: heads[index],
        externalId: `run:${runId}-${index}`,
        status: 'completed',
        conclusion: checkConclusions[index],
        detailsUrl: `${origin}/dashboard/runs/${runId}-${index}`,
      });
    }

    // The first head finishes after later heads; its own identity and conclusion remain intact.
    const delayed = await lifecycles[0]!.complete({
      runId: `${runId}-0`,
      check: checkFor(heads[0]!, states[0], false),
    });
    expect(delayed).toMatchObject({
      id: 1,
      headSha: heads[0],
      externalId: `run:${runId}-0`,
      status: 'completed',
      conclusion: 'success',
      detailsUrl: `${origin}/dashboard/runs/${runId}-0`,
    });
    expect(writes).toEqual([
      ...heads.map((headSha, index) => ({
        id: index + 1,
        status: 'queued',
        headSha,
        conclusion: null,
      })),
      ...heads.map((headSha, index) => ({
        id: index + 1,
        status: 'in_progress',
        headSha,
        conclusion: null,
      })),
      ...[1, 2, 3].map((index) => ({
        id: index + 1,
        status: 'completed',
        headSha: heads[index]!,
        conclusion: checkConclusions[index]!,
      })),
      { id: 1, status: 'completed', headSha: heads[0]!, conclusion: 'success' },
    ]);
    expect(
      [...records.values()].map(({ id, headSha, status, conclusion }) => ({
        id,
        headSha,
        status,
        conclusion,
      })),
    ).toEqual([
      { id: 1, headSha: heads[0], status: 'completed', conclusion: 'success' },
      { id: 2, headSha: heads[1], status: 'completed', conclusion: 'action_required' },
      { id: 3, headSha: heads[2], status: 'completed', conclusion: 'failure' },
      { id: 4, headSha: heads[3], status: 'completed', conclusion: 'success' },
    ]);
  });

  it('does not publish success for a roster missing a current required agent', () => {
    const projected = projectResultHistory({
      headSha: heads[1]!,
      requiredAgents,
      results: [result('current-security', 'security', heads[1]!, 'non_blocking')],
    });
    expect(projected.conclusion).toBe('incomplete');
    expect(checkFor(heads[1]!, 'incomplete', false).conclusion).toBe('action_required');
    expect(checkFor(heads[1]!, 'incomplete', false).conclusion).not.toBe('success');
  });
});
