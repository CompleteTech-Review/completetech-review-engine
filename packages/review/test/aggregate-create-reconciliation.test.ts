import { describe, expect, it } from 'vitest';
import {
  AGGREGATE_CHECK_NAME,
  createAggregateCheckLifecycle,
  type CheckRunRecord,
  type CheckRunWriter,
} from '../src/check-run.js';
import { reconcileAggregateCheckCreation } from '../src/aggregate-create-reconciliation.js';

const runId = '0123456789abcdef0123456789abcdef';
const headSha = 'a'.repeat(40);
const origin = 'https://app.example.test';
const externalId = `run:${runId}`;
const detailsUrl = `${origin}/dashboard/runs/${runId}`;

function queued(id = 41): CheckRunRecord {
  return {
    id,
    name: AGGREGATE_CHECK_NAME,
    headSha,
    externalId,
    status: 'queued',
    conclusion: null,
    detailsUrl,
  };
}

const resolve = (records: readonly CheckRunRecord[], complete = true, dashboardOrigin = origin) =>
  reconcileAggregateCheckCreation({
    runId,
    headSha,
    dashboardOrigin,
    inventory: { complete, records },
  });

describe('aggregate create reconciliation', () => {
  it('recovers an accepted create with a fresh lifecycle and creates only once', async () => {
    let current: CheckRunRecord | undefined;
    const creates: unknown[] = [];
    const updates: string[] = [];
    const writer: CheckRunWriter = {
      async create(request) {
        creates.push(request);
        current = {
          id: 41,
          name: request.name,
          headSha: request.head_sha,
          externalId: request.external_id,
          status: 'queued',
          conclusion: null,
          detailsUrl: request.details_url,
        };
        throw new Error('response lost');
      },
      async get(id) {
        if (!current || current.id !== id) throw new Error('missing record');
        return current;
      },
      async update(id, request) {
        updates.push(request.status);
        current = {
          ...current!,
          id,
          status: request.status,
          conclusion: request.status === 'completed' ? request.conclusion : null,
          detailsUrl: request.details_url,
        };
        return current;
      },
    };

    const initial = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
    });
    await expect(initial.queue()).rejects.toThrow('response lost');
    expect(initial.status).toBe('create_uncertain');

    const existing = reconcileAggregateCheckCreation({
      runId,
      headSha,
      dashboardOrigin: origin,
      inventory: { complete: true, records: [current!] },
    });
    expect(existing).toEqual({ id: 41, status: 'queued' });
    if (!existing) throw new Error('expected reconciled queued check');
    const recovered = createAggregateCheckLifecycle(writer, {
      runId,
      headSha,
      dashboardOrigin: origin,
      existing,
      now: () => new Date('2026-11-17T12:00:00.000Z'),
    });
    await recovered.start();
    await recovered.complete({
      runId,
      check: {
        name: AGGREGATE_CHECK_NAME,
        head_sha: headSha,
        status: 'completed',
        conclusion: 'success',
        output: { title: AGGREGATE_CHECK_NAME, summary: 'Done', text: '' },
      },
    });

    expect(creates).toHaveLength(1);
    expect(updates).toEqual(['in_progress', 'completed']);
    expect(recovered.status).toBe('completed');
  });

  it('returns detached existing state only for one exact queued candidate', () => {
    const input = queued();
    const result = resolve([input]);
    expect(result).toEqual({ id: 41, status: 'queued' });
    expect(result).not.toBe(input);
    expect(Object.isFrozen(result)).toBe(true);
    expect(resolve([])).toBeUndefined();
    expect(resolve([input], false)).toBeUndefined();
    expect(resolve([input, queued(42)])).toBeUndefined();
  });

  it.each([
    ['wrong name', { name: 'Other check' }],
    ['wrong head', { headSha: 'b'.repeat(40) }],
    ['advanced status', { status: 'in_progress' as const }],
    ['concluded', { conclusion: 'success' }],
    [
      'wrong dashboard origin',
      { detailsUrl: `https://other.example.test/dashboard/runs/${runId}` },
    ],
  ])('keeps a conflicting or advanced record unresolved: %s', (_label, changes) => {
    expect(resolve([{ ...queued(), ...changes }])).toBeUndefined();
  });

  it('keeps a duplicate external ID unresolved even when one candidate is exact', () => {
    expect(
      resolve([queued(), { ...queued(42), detailsUrl: 'https://other.example.test/run' }]),
    ).toBeUndefined();
  });
});
