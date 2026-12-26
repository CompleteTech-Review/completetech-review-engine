import { describe, expect, it } from 'vitest';
import { selectFairDispatch, type FairDispatchJob } from '../src/fair-dispatch.js';

const job = (id: string, tenantId: string, endpointId = 'api', priority = 0): FairDispatchJob => ({
  id,
  tenantId,
  endpointId,
  priority,
});
const limits = (
  globalInFlight = 0,
  endpoints = new Map([['api', { inFlight: 0, limit: 10 }]]),
) => ({
  global: { inFlight: globalInFlight, limit: 10 },
  endpoints,
});

describe('fair dispatch', () => {
  it('rotates tenants and picks highest eligible priority with stable input ties', () => {
    const jobs = [
      job('a0', 'a'),
      job('a1', 'a', 'api', 2),
      job('a2', 'a', 'api', 2),
      job('b0', 'b', 'api', 100),
    ];
    const first = selectFairDispatch(jobs, limits());
    expect(first.job?.id).toBe('a1');
    const second = selectFairDispatch(jobs, limits(), first.cursor);
    expect(second.job?.id).toBe('b0');
    expect(selectFairDispatch(jobs, limits(), second.cursor).job?.id).toBe('a1');
    expect(jobs.map((entry) => entry.id)).toEqual(['a0', 'a1', 'a2', 'b0']);
  });

  it('skips saturated endpoints within and across tenants and fails closed for missing limits', () => {
    const jobs = [
      job('blocked', 'a', 'full', 10),
      job('ready', 'a', 'api'),
      job('missing', 'b', 'unknown'),
    ];
    const capacity = limits(
      0,
      new Map([
        ['full', { inFlight: 1, limit: 1 }],
        ['api', { inFlight: 0, limit: 1 }],
      ]),
    );
    expect(selectFairDispatch(jobs, capacity).job?.id).toBe('ready');
    expect(selectFairDispatch([jobs[0]!, jobs[2]!], capacity, 'a')).toEqual({ cursor: 'a' });
  });

  it('preserves cursor when global capacity is exhausted and resumes after completion', () => {
    const jobs = [job('a', 'a'), job('b', 'b')];
    expect(selectFairDispatch(jobs, limits(10), 'a')).toEqual({ cursor: 'a' });
    expect(selectFairDispatch(jobs, limits(9), 'a')).toEqual({ job: jobs[1], cursor: 'b' });
    const busy = limits(0, new Map([['api', { inFlight: 1, limit: 1 }]]));
    expect(selectFairDispatch(jobs, busy, 'a')).toEqual({ cursor: 'a' });
    expect(selectFairDispatch(jobs, limits(), 'a').job?.id).toBe('b');
  });

  it('rejects malformed capacity and priority without mutating inputs', () => {
    const jobs = [job('a', 'a')];
    expect(() => selectFairDispatch(jobs, limits(-1))).toThrow();
    expect(() =>
      selectFairDispatch(jobs, limits(0, new Map([['api', { inFlight: 0, limit: NaN }]]))),
    ).toThrow();
    expect(() => selectFairDispatch([job('a', 'a', 'api', NaN)], limits())).toThrow();
    expect(jobs).toEqual([job('a', 'a')]);
  });

  it('distributes a deterministic backlog when a tenant arrives and an endpoint is saturated', () => {
    const backlog = Array.from({ length: 1000 }, (_, index) => job(`a${index}`, 'a'));
    let cursor: string | undefined;
    const chosen: string[] = [];
    for (let turn = 0; turn < 12; turn++) {
      const jobs =
        turn < 3 ? backlog : [...backlog, job('b-blocked', 'b', 'full', 10), job('b-ready', 'b')];
      const capacity = limits(
        0,
        new Map([
          ['api', { inFlight: 0, limit: 1 }],
          ['full', { inFlight: 1, limit: 1 }],
        ]),
      );
      const result = selectFairDispatch(jobs, capacity, cursor);
      cursor = result.cursor;
      chosen.push(result.job!.id);
    }
    expect(chosen).toEqual([
      'a0',
      'a0',
      'a0',
      'b-ready',
      'a0',
      'b-ready',
      'a0',
      'b-ready',
      'a0',
      'b-ready',
      'a0',
      'b-ready',
    ]);
  });
});
