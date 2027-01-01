import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  runComprehensiveSmoke,
  type Specialist,
  type SpecialistEvidenceReceipt,
} from '../src/comprehensive-workflow-smoke.js';

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const template: unknown = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-comprehensive-v1.json', import.meta.url),
    'utf8',
  ),
);

const AGENTS = ['alpha', 'beta', 'delta', 'epsilon', 'gamma', 'zeta'] as const;
type AgentName = (typeof AGENTS)[number];

const specialist = (agent: AgentName, evidence: string[], maxCostMicrousd = 100): Specialist => ({
  agent,
  manifestVersion: '1.0.0',
  timeoutMs: 30_000,
  maxCostMicrousd,
  evidence,
});

const requirementsA: Record<AgentName, string[]> = {
  alpha: ['ev-a-alpha', 'ev-shared'],
  beta: ['ev-a-beta'],
  gamma: ['ev-a-gamma', 'ev-shared'],
  delta: ['ev-a-delta'],
  epsilon: ['ev-a-epsilon'],
  zeta: ['ev-a-zeta'],
};

// Intentionally shares identical graph pins (agent, manifestVersion, timeoutMs,
// maxCostMicrousd) with requirementsA while requiring different evidence sets.
// Unsorted/duplicate entries on zeta confirm receipt pinning still normalizes per run.
const requirementsB: Record<AgentName, string[]> = {
  alpha: ['ev-b-alpha', 'ev-shared'],
  beta: ['ev-b-beta', 'ev-a-beta'],
  gamma: ['ev-b-gamma'],
  delta: ['ev-b-delta'],
  epsilon: ['ev-b-epsilon', 'ev-a-epsilon'],
  zeta: ['ev-b-zeta', 'ev-a-zeta', 'ev-b-zeta'],
};

// Alternating legacy string[] arrays and measured { evidence, costMicrousd } results.
// Run A satisfies every one of its own requirements; Run B receives outputs that
// match Run A on alpha/beta/epsilon (so they must NOT satisfy Run B), throws on gamma,
// succeeds on delta/zeta with its own evidence.
const buildResponseA = (agent: AgentName): unknown => {
  switch (agent) {
    case 'alpha':
      return ['ev-a-alpha', 'ev-shared'];
    case 'beta':
      return { evidence: ['ev-a-beta'], costMicrousd: 25 };
    case 'gamma':
      return { evidence: ['ev-a-gamma', 'ev-shared'], costMicrousd: 100 };
    case 'delta':
      return ['ev-a-delta'];
    case 'epsilon':
      return ['ev-a-epsilon'];
    case 'zeta':
      return { evidence: ['ev-a-zeta'], costMicrousd: 40 };
  }
};

const buildResponseB = (agent: AgentName): unknown => {
  switch (agent) {
    case 'alpha':
      // Sufficient for Run A, missing 'ev-b-alpha' for Run B.
      return ['ev-a-alpha', 'ev-shared'];
    case 'beta':
      // Sufficient for Run A, missing 'ev-b-beta' for Run B.
      return { evidence: ['ev-a-beta'], costMicrousd: 25 };
    case 'gamma':
      throw new Error('synthetic gamma failure in run B');
    case 'delta':
      return ['ev-b-delta'];
    case 'epsilon':
      // Sufficient for Run A, missing 'ev-b-epsilon' for Run B.
      return ['ev-a-epsilon'];
    case 'zeta':
      return { evidence: ['ev-a-zeta', 'ev-b-zeta'], costMicrousd: 40 };
  }
};

const makeSpecs = (requirements: Record<AgentName, string[]>): Specialist[] =>
  AGENTS.map((agent) => specialist(agent, requirements[agent]));

const expectedReceiptsA: SpecialistEvidenceReceipt[] = [
  {
    agent: 'alpha',
    requiredEvidence: ['ev-a-alpha', 'ev-shared'],
    missingEvidence: [],
    status: 'succeeded',
  },
  {
    agent: 'beta',
    requiredEvidence: ['ev-a-beta'],
    missingEvidence: [],
    status: 'succeeded',
  },
  {
    agent: 'delta',
    requiredEvidence: ['ev-a-delta'],
    missingEvidence: [],
    status: 'succeeded',
  },
  {
    agent: 'epsilon',
    requiredEvidence: ['ev-a-epsilon'],
    missingEvidence: [],
    status: 'succeeded',
  },
  {
    agent: 'gamma',
    requiredEvidence: ['ev-a-gamma', 'ev-shared'],
    missingEvidence: [],
    status: 'succeeded',
  },
  {
    agent: 'zeta',
    requiredEvidence: ['ev-a-zeta'],
    missingEvidence: [],
    status: 'succeeded',
  },
];

const expectedReceiptsB: SpecialistEvidenceReceipt[] = [
  {
    agent: 'alpha',
    requiredEvidence: ['ev-b-alpha', 'ev-shared'],
    missingEvidence: ['ev-b-alpha'],
    status: 'missing_evidence',
  },
  {
    agent: 'beta',
    requiredEvidence: ['ev-a-beta', 'ev-b-beta'],
    missingEvidence: ['ev-b-beta'],
    status: 'missing_evidence',
  },
  {
    agent: 'delta',
    requiredEvidence: ['ev-b-delta'],
    missingEvidence: [],
    status: 'succeeded',
  },
  {
    agent: 'epsilon',
    requiredEvidence: ['ev-a-epsilon', 'ev-b-epsilon'],
    missingEvidence: ['ev-b-epsilon'],
    status: 'missing_evidence',
  },
  {
    agent: 'gamma',
    requiredEvidence: ['ev-b-gamma'],
    missingEvidence: ['ev-b-gamma'],
    status: 'handler_failed',
  },
  {
    agent: 'zeta',
    requiredEvidence: ['ev-a-zeta', 'ev-b-zeta'],
    missingEvidence: [],
    status: 'succeeded',
  },
];

async function settleOrReject(deferred: Deferred<unknown>, run: 'A' | 'B', agent: AgentName) {
  const response = run === 'A' ? buildResponseA : buildResponseB;
  try {
    deferred.resolve(response(agent));
  } catch (error) {
    deferred.reject(error);
  }
}

describe('comprehensive run evidence isolation', () => {
  it('isolates evidence requirements, receipts, ledgers and finish eligibility across interleaved concurrent batches', async () => {
    const specsA = makeSpecs(requirementsA);
    const specsB = makeSpecs(requirementsB);

    const gatesA = new Map<AgentName, Deferred<unknown>>();
    const gatesB = new Map<AgentName, Deferred<unknown>>();
    const startedA = new Map<AgentName, Deferred<void>>();
    const startedB = new Map<AgentName, Deferred<void>>();

    for (const agent of AGENTS) {
      gatesA.set(agent, createDeferred<unknown>());
      gatesB.set(agent, createDeferred<unknown>());
      startedA.set(agent, createDeferred<void>());
      startedB.set(agent, createDeferred<void>());
    }

    let activeA = 0;
    let peakA = 0;
    let activeB = 0;
    let peakB = 0;

    const runAPromise = runComprehensiveSmoke(template, specsA, [], async (agent) => {
      const name = agent.agent as AgentName;
      activeA++;
      peakA = Math.max(peakA, activeA);
      // Mutate the handler-supplied copy to confirm it cannot leak into Run B.
      agent.evidence.push('injected-from-handler-a');
      startedA.get(name)!.resolve();
      try {
        return await gatesA.get(name)!.promise;
      } finally {
        activeA--;
      }
    });

    const runBPromise = runComprehensiveSmoke(template, specsB, [], async (agent) => {
      const name = agent.agent as AgentName;
      activeB++;
      peakB = Math.max(peakB, activeB);
      startedB.get(name)!.resolve();
      try {
        return await gatesB.get(name)!.promise;
      } finally {
        activeB--;
      }
    });

    // Batch 1 (alpha, beta): both runs start concurrently; settle out of order across runs.
    await Promise.all([
      startedA.get('alpha')!.promise,
      startedA.get('beta')!.promise,
      startedB.get('alpha')!.promise,
      startedB.get('beta')!.promise,
    ]);
    await settleOrReject(gatesB.get('beta')!, 'B', 'beta');
    await settleOrReject(gatesA.get('alpha')!, 'A', 'alpha');
    await settleOrReject(gatesA.get('beta')!, 'A', 'beta');
    await settleOrReject(gatesB.get('alpha')!, 'B', 'alpha');

    // Batch 2 (delta, epsilon in sorted order): interleaved legacy array returns across runs.
    await Promise.all([
      startedA.get('delta')!.promise,
      startedA.get('epsilon')!.promise,
      startedB.get('delta')!.promise,
      startedB.get('epsilon')!.promise,
    ]);
    await settleOrReject(gatesB.get('delta')!, 'B', 'delta');
    await settleOrReject(gatesA.get('epsilon')!, 'A', 'epsilon');
    await settleOrReject(gatesA.get('delta')!, 'A', 'delta');
    await settleOrReject(gatesB.get('epsilon')!, 'B', 'epsilon');

    // Batch 3 (gamma, zeta in sorted order): gamma fails only in Run B; Run A finishes first.
    await Promise.all([
      startedA.get('gamma')!.promise,
      startedA.get('zeta')!.promise,
      startedB.get('gamma')!.promise,
      startedB.get('zeta')!.promise,
    ]);
    await settleOrReject(gatesA.get('zeta')!, 'A', 'zeta');
    await settleOrReject(gatesA.get('gamma')!, 'A', 'gamma');

    const resultA = await runAPromise;
    const snapshotReceiptA = structuredClone(resultA.evidenceReceipt);
    const snapshotLedgerA = structuredClone(resultA.ledger);

    // Mutate Run A's returned receipts while Run B is still in flight.
    for (const receipt of resultA.evidenceReceipt) {
      receipt.requiredEvidence.push('mutated-required');
      receipt.missingEvidence.push('mutated-missing');
      receipt.status = 'handler_failed';
      receipt.agent = 'mutated-agent';
    }

    // Now finish Run B's final batch (gamma rejects, zeta succeeds with measured result).
    await settleOrReject(gatesB.get('gamma')!, 'B', 'gamma');
    await settleOrReject(gatesB.get('zeta')!, 'B', 'zeta');
    const resultB = await runBPromise;

    // Template maxConcurrency=2 is enforced independently per run.
    expect(peakA).toBe(2);
    expect(peakB).toBe(2);

    // Graph pins and content digest match because the digest excludes required evidence.
    expect(resultA.contentDigest).toBe(resultB.contentDigest);
    expect(resultA.document).toEqual(resultB.document);

    // Run A checks (using pre-mutation snapshot for receipt assertions).
    expect(resultA.status).toBe('succeeded');
    expect(snapshotReceiptA).toEqual(expectedReceiptsA);
    expect(snapshotLedgerA.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'route', status: 'succeeded' },
      { nodeId: 'branch', status: 'succeeded' },
      { nodeId: 'agent-alpha', status: 'succeeded' },
      { nodeId: 'agent-beta', status: 'succeeded' },
      { nodeId: 'agent-delta', status: 'succeeded' },
      { nodeId: 'agent-epsilon', status: 'succeeded' },
      { nodeId: 'agent-gamma', status: 'succeeded' },
      { nodeId: 'agent-zeta', status: 'succeeded' },
      { nodeId: 'finish', status: 'succeeded' },
    ]);
    expect(resultA.trace).toEqual([
      'start',
      'route',
      'branch',
      'agent-alpha',
      'agent-beta',
      'agent-delta',
      'agent-epsilon',
      'agent-gamma',
      'agent-zeta',
      'finish',
    ]);
    expect(resultA.replay).toMatchObject({ ready: [], waiting: [], prevented: [] });

    // Run B checks: unaffected by Run A's satisfying evidence or Run A's receipt mutations.
    expect(resultB.status).toBe('failed');
    expect(resultB.evidenceReceipt).toEqual(expectedReceiptsB);
    expect(resultB.ledger.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'route', status: 'succeeded' },
      { nodeId: 'branch', status: 'succeeded' },
      { nodeId: 'agent-alpha', status: 'failed' },
      { nodeId: 'agent-beta', status: 'failed' },
      { nodeId: 'agent-delta', status: 'succeeded' },
      { nodeId: 'agent-epsilon', status: 'failed' },
      { nodeId: 'agent-gamma', status: 'failed' },
      { nodeId: 'agent-zeta', status: 'succeeded' },
    ]);
    expect(resultB.trace).toEqual([
      'start',
      'route',
      'branch',
      'agent-alpha',
      'agent-beta',
      'agent-delta',
      'agent-epsilon',
      'agent-gamma',
      'agent-zeta',
    ]);
    expect(resultB.replay).toMatchObject({ ready: [], waiting: [], prevented: ['finish'] });

    // Standalone parity: running each configuration alone yields the exact same result.
    const standaloneA = await runComprehensiveSmoke(template, specsA, [], async (agent) =>
      buildResponseA(agent.agent as AgentName),
    );
    const standaloneB = await runComprehensiveSmoke(template, specsB, [], async (agent) =>
      buildResponseB(agent.agent as AgentName),
    );

    expect(standaloneA.contentDigest).toBe(resultA.contentDigest);
    expect(standaloneA.document).toEqual(resultA.document);
    expect(standaloneA.status).toBe(resultA.status);
    expect(standaloneA.evidenceReceipt).toEqual(snapshotReceiptA);
    expect(standaloneA.ledger).toEqual(snapshotLedgerA);
    expect(standaloneA.trace).toEqual(resultA.trace);
    expect(standaloneA.replay).toEqual(resultA.replay);

    expect(standaloneB).toEqual(resultB);

    // Mutating Run B's returned receipt does not affect standalone Run B or Run A snapshot.
    resultB.evidenceReceipt[0]!.missingEvidence.push('mutated-b');
    expect(standaloneB.evidenceReceipt).toEqual(expectedReceiptsB);
    expect(snapshotReceiptA).toEqual(expectedReceiptsA);
  });

  it('keeps sibling runs independent when identical handler output satisfies only one requirement set', async () => {
    const sharedOutput = ['only-for-first'];
    const gateFirst = createDeferred<void>();
    const gateSecond = createDeferred<void>();
    const startedFirst = createDeferred<void>();
    const startedSecond = createDeferred<void>();

    const firstSpecs = [specialist('alpha', ['only-for-first'])];
    const secondSpecs = [specialist('alpha', ['only-for-second'])];

    const firstPromise = runComprehensiveSmoke(template, firstSpecs, [], async () => {
      startedFirst.resolve();
      await gateFirst.promise;
      return sharedOutput;
    });
    const secondPromise = runComprehensiveSmoke(template, secondSpecs, [], async () => {
      startedSecond.resolve();
      await gateSecond.promise;
      return sharedOutput;
    });

    await Promise.all([startedFirst.promise, startedSecond.promise]);
    gateFirst.resolve();
    const first = await firstPromise;

    // Mutate the returned receipt of the first run before the second resolves.
    first.evidenceReceipt[0]!.requiredEvidence[0] = 'tampered';
    first.evidenceReceipt[0]!.missingEvidence.push('tampered-missing');

    gateSecond.resolve();
    const second = await secondPromise;

    expect(first.contentDigest).toBe(second.contentDigest);
    expect(first.status).toBe('succeeded');
    expect(first.replay.prevented).toEqual([]);
    expect(second.status).toBe('failed');
    expect(second.evidenceReceipt).toEqual([
      {
        agent: 'alpha',
        requiredEvidence: ['only-for-second'],
        missingEvidence: ['only-for-second'],
        status: 'missing_evidence',
      },
    ]);
    expect(second.ledger.records).toEqual([
      { nodeId: 'start', status: 'succeeded' },
      { nodeId: 'route', status: 'succeeded' },
      { nodeId: 'branch', status: 'succeeded' },
      { nodeId: 'agent-alpha', status: 'failed' },
    ]);
    expect(second.replay.prevented).toEqual(['finish']);
  });
});
