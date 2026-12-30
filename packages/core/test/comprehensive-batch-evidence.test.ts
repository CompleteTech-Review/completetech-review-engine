import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { runComprehensiveSmoke, type Specialist } from '../src/comprehensive-workflow-smoke.js';

const template: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-comprehensive-v1.json', import.meta.url),
    'utf8',
  ),
);
const specialist = (agent: string, evidence: string[]): Specialist => ({
  agent,
  manifestVersion: '1.0.0',
  timeoutMs: 30000,
  maxCostMicrousd: 100000,
  evidence,
});
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe('comprehensive batch evidence', () => {
  it('accounts for required evidence across three full batches and a mandatory tail', async () => {
    const required = [
      specialist('a-alpha', ['alpha-evidence']),
      specialist('b-beta', ['beta-evidence']),
      specialist('c-gamma', ['gamma-evidence']),
      specialist('d-delta', ['delta-evidence']),
      specialist('e-epsilon', ['epsilon-evidence']),
      specialist('f-zeta', ['zeta-evidence']),
    ];
    const mandatory = specialist('z-mandatory', ['mandatory-evidence']);
    const all = [...required, mandatory];

    const failed = await runComprehensiveSmoke(template, required, [mandatory], async (agent) =>
      agent.agent === 'a-alpha' ? ['beta-evidence'] : agent.evidence,
    );

    expect(failed.status).toBe('failed');
    expect(failed.trace).toEqual([
      'start',
      'route',
      'branch',
      'agent-a-alpha',
      'agent-b-beta',
      'agent-c-gamma',
      'agent-d-delta',
      'agent-e-epsilon',
      'agent-f-zeta',
      'agent-z-mandatory',
    ]);
    expect(failed.ledger.records.filter(({ nodeId }) => nodeId.startsWith('agent-'))).toEqual([
      { nodeId: 'agent-a-alpha', status: 'failed' },
      { nodeId: 'agent-b-beta', status: 'succeeded' },
      { nodeId: 'agent-c-gamma', status: 'succeeded' },
      { nodeId: 'agent-d-delta', status: 'succeeded' },
      { nodeId: 'agent-e-epsilon', status: 'succeeded' },
      { nodeId: 'agent-f-zeta', status: 'succeeded' },
      { nodeId: 'agent-z-mandatory', status: 'succeeded' },
    ]);
    expect(failed.ledger.records.some(({ nodeId }) => nodeId === 'finish')).toBe(false);
    expect(failed.replay).toMatchObject({ ready: [], prevented: ['finish'] });

    const batches = [all.slice(0, 2), all.slice(2, 4), all.slice(4, 6), all.slice(6)];
    let active = 0;
    let peak = 0;
    let startedInBatch = 0;
    let nextBatchSize = batches[0]!.length;
    let batchStarted = deferred<void>();
    const releases = new Map<string, (value: unknown) => void>();
    const completionOrder: string[] = [];
    const run = runComprehensiveSmoke(template, required, [mandatory], (agent) => {
      active++;
      peak = Math.max(peak, active);
      startedInBatch++;
      if (startedInBatch === nextBatchSize) batchStarted.resolve();
      return new Promise<unknown>((resolve) => {
        releases.set(agent.agent, (value) => {
          resolve(value);
          completionOrder.push(agent.agent);
          active--;
        });
      });
    });

    for (let index = 0; index < batches.length; index++) {
      await batchStarted.promise;
      const batch = batches[index]!;
      if (index + 1 < batches.length) {
        startedInBatch = 0;
        nextBatchSize = batches[index + 1]!.length;
        batchStarted = deferred<void>();
      }
      for (const agent of [...batch].reverse()) releases.get(agent.agent)!(agent.evidence);
    }

    const repaired = await run;
    expect(repaired.status).toBe('succeeded');
    expect(peak).toBe(2);
    expect(completionOrder).toEqual(
      batches.flatMap((batch) => [...batch].reverse().map(({ agent }) => agent)),
    );
    expect(repaired.ledger.records.filter(({ nodeId }) => nodeId.startsWith('agent-'))).toEqual(
      all.map(({ agent }) => ({ nodeId: `agent-${agent}`, status: 'succeeded' })),
    );
    expect(repaired.ledger.records.at(-1)).toEqual({ nodeId: 'finish', status: 'succeeded' });
    expect(repaired.replay).toEqual({
      ready: [],
      completed: all
        .map(({ agent }) => `agent-${agent}`)
        .concat(['branch', 'finish', 'route', 'start'])
        .sort(),
      waiting: [],
      prevented: [],
    });
  });
});
