import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runComprehensiveSmoke, type Specialist } from '../src/comprehensive-workflow-smoke.js';

const template: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-comprehensive-v1.json', import.meta.url),
    'utf8',
  ),
);

const specialist = (
  agent: string,
  evidence: string[],
  timeoutMs = 1000,
  maxCostMicrousd = 100_000,
): Specialist => ({
  agent,
  manifestVersion: '1.0.0',
  timeoutMs,
  maxCostMicrousd,
  evidence,
});

const deferred = <T>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('comprehensive specialist deadlines', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('documents the enforced deadline and its limits in the smoke overview', () => {
    const overview = readFileSync(
      new URL('../../../docs/architecture/comprehensive-workflow-smoke.md', import.meta.url),
      'utf8',
    ).replace(/\s+/g, ' ');
    const receipt = readFileSync(
      new URL('../../../docs/architecture/comprehensive-evidence-receipt.md', import.meta.url),
      'utf8',
    ).replace(/\s+/g, ' ');

    expect(overview).toContain("Each specialist's `timeoutMs` is enforced from invocation");
    expect(overview).toContain('an expired branch fails');
    expect(overview).toContain('(comprehensive-specialist-deadlines.md)');
    expect(overview).toContain('stopping the wait does not stop external work');
    expect(overview).toContain('cost is simulated fixture accounting, not provider billing');
    expect(receipt).toContain(
      '`timed_out` means the handler outlived its pinned `timeoutMs` deadline',
    );
    expect(receipt).toContain('all required IDs are reported as missing');
    expect(receipt).toContain(
      "enforces each specialist's `timeoutMs` deadline as described in [comprehensive-specialist-deadlines.md]",
    );
  });

  it('fails a stalled mandatory handler at its deadline while keeping a fast applicable specialist succeeded and preventing finish', async () => {
    const mandatory = specialist('a-mandatory', ['policy-report'], 100);
    const applicable = specialist('b-applicable', ['diff'], 500);
    const later = specialist('c-later', ['test-report'], 200);
    const stalled = deferred<string[]>();

    const run = runComprehensiveSmoke(template, [applicable, later], [mandatory], async (agent) => {
      if (agent.agent === 'a-mandatory') return stalled.promise;
      return agent.evidence;
    });

    await vi.advanceTimersByTimeAsync(99);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    const result = await run;

    expect(result.status).toBe('failed');
    expect(result.trace).toEqual([
      'start',
      'route',
      'branch',
      'agent-a-mandatory',
      'agent-b-applicable',
      'agent-c-later',
    ]);
    expect(result.ledger.records.map((r) => [r.nodeId, r.status])).toEqual([
      ['start', 'succeeded'],
      ['route', 'succeeded'],
      ['branch', 'succeeded'],
      ['agent-a-mandatory', 'failed'],
      ['agent-b-applicable', 'succeeded'],
      ['agent-c-later', 'succeeded'],
    ]);
    expect(result.evidenceReceipt[0]).toEqual({
      agent: 'a-mandatory',
      requiredEvidence: ['policy-report'],
      missingEvidence: ['policy-report'],
      status: 'timed_out',
    });
    expect(result.replay.prevented).toEqual(['finish']);
    expect(vi.getTimerCount()).toBe(0);

    // Late success is discarded without affecting the recorded outcome.
    stalled.resolve(['policy-report']);
    await vi.runAllTimersAsync();
    expect(result.ledger.records.find((r) => r.nodeId === 'agent-a-mandatory')?.status).toBe(
      'failed',
    );
  });

  it('observes late rejections safely without emitting unhandledRejection', async () => {
    const slow = specialist('a-slow', ['diff'], 50);
    const pending = deferred<string[]>();
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);

    try {
      const run = runComprehensiveSmoke(template, [slow], [], () => pending.promise);
      await vi.advanceTimersByTimeAsync(50);
      const result = await run;

      expect(result.status).toBe('failed');
      expect(result.ledger.records).toContainEqual({ nodeId: 'agent-a-slow', status: 'failed' });
      expect(result.evidenceReceipt[0]?.status).toBe('timed_out');
      expect(result.replay.prevented).toEqual(['finish']);

      pending.reject(new Error('late boom'));
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('starts a fresh deadline for each later batch from that batch start', async () => {
    const first = specialist('a-first', ['diff'], 100);
    const second = specialist('b-second', ['diff'], 100);
    const third = specialist('c-third', ['diff'], 100);

    const run = runComprehensiveSmoke(template, [first, second, third], [], async (agent) => {
      if (agent.agent === 'a-first') {
        await new Promise((resolve) => setTimeout(resolve, 90));
        return agent.evidence;
      }
      if (agent.agent === 'c-third') {
        await new Promise((resolve) => setTimeout(resolve, 80));
        return agent.evidence;
      }
      return agent.evidence;
    });

    // Batch 1 finishes at t=90ms (a-first at 90ms, b-second immediately).
    await vi.advanceTimersByTimeAsync(90);
    // Batch 2 (c-third) starts at t=90ms and needs 80ms -> completes at t=170ms,
    // which is past the original t=100ms mark but within its fresh 100ms deadline.
    await vi.advanceTimersByTimeAsync(80);

    const result = await run;
    expect(result.status).toBe('succeeded');
    expect(result.ledger.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'route', status: 'succeeded' },
      { nodeId: 'branch', status: 'succeeded' },
      { nodeId: 'agent-a-first', status: 'succeeded' },
      { nodeId: 'agent-b-second', status: 'succeeded' },
      { nodeId: 'agent-c-third', status: 'succeeded' },
      { nodeId: 'finish', status: 'succeeded' },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ignores attempted mutation of timeoutMs inside the handler', async () => {
    const agent = specialist('a-mutate', ['diff'], 50);
    const pending = deferred<string[]>();

    const run = runComprehensiveSmoke(template, [agent], [], (passed) => {
      passed.timeoutMs = 3_600_000;
      return pending.promise;
    });

    await vi.advanceTimersByTimeAsync(50);
    const result = await run;

    expect(result.status).toBe('failed');
    expect(result.ledger.records).toContainEqual({ nodeId: 'agent-a-mutate', status: 'failed' });
    expect(result.evidenceReceipt[0]?.status).toBe('timed_out');
    expect(result.replay.prevented).toEqual(['finish']);
    expect(vi.getTimerCount()).toBe(0);

    pending.resolve(['diff']);
    await Promise.resolve();
  });

  it('clears the deadline timer on early completion', async () => {
    const fast = specialist('a-fast', ['diff'], 30_000);
    const result = await runComprehensiveSmoke(template, [fast], [], async (agent) => ({
      evidence: agent.evidence,
      costMicrousd: agent.maxCostMicrousd,
    }));

    expect(result.status).toBe('succeeded');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('preserves sorted batch records, cost checks, and legacy evidence arrays', async () => {
    const lowCost = specialist('a-over-budget', ['diff'], 500, 10);
    const legacy = specialist('b-legacy', ['policy-report'], 500, 10);
    const okMeasured = specialist('c-measured', ['test-report'], 500, 10);

    const run = runComprehensiveSmoke(template, [okMeasured, legacy, lowCost], [], async (a) => {
      if (a.agent === 'a-over-budget') return { evidence: a.evidence, costMicrousd: 11 };
      if (a.agent === 'b-legacy') {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return a.evidence;
      }
      return { evidence: a.evidence, costMicrousd: 10 };
    });

    await vi.advanceTimersByTimeAsync(20);
    const result = await run;

    expect(result.status).toBe('failed');
    expect(result.ledger.records.slice(-3)).toEqual([
      { nodeId: 'agent-a-over-budget', status: 'failed' },
      { nodeId: 'agent-b-legacy', status: 'succeeded' },
      { nodeId: 'agent-c-measured', status: 'succeeded' },
    ]);
    expect(result.replay.prevented).toEqual(['finish']);
    expect(vi.getTimerCount()).toBe(0);
  });
});
