import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { runIndependentDualSmoke } from '../src/dual-preset.js';
import { runTripleConsensusSmoke } from '../src/triple-consensus-workflow-smoke.js';
import type { IndependentVoteSelection } from '../src/independence.js';

type Vote = 'agree' | 'disagree' | 'abstain';

interface WorkflowFixture {
  nodes: { id: string; type: string; config: { timeoutMs?: number } }[];
}

const dualFixture: WorkflowFixture = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-independent-dual-v1.json', import.meta.url),
    'utf8',
  ),
);
const tripleFixture: WorkflowFixture = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-triple-consensus-v1.json', import.meta.url),
    'utf8',
  ),
);

function withTimeouts(base: WorkflowFixture, limits: Record<string, number>): WorkflowFixture {
  const copy = structuredClone(base);
  for (const [id, timeoutMs] of Object.entries(limits)) {
    const node = copy.nodes.find((entry) => entry.id === id);
    if (!node) throw new Error(`Missing node ${id}`);
    node.config.timeoutMs = timeoutMs;
  }
  return copy;
}

const dualSelections = (): IndependentVoteSelection[] => [
  { tier: 'deep', modelIdentity: 'model-a', providerFingerprint: `sha256:${'a'.repeat(64)}` },
  { tier: 'verifier', modelIdentity: 'model-b', providerFingerprint: `sha256:${'b'.repeat(64)}` },
];

const tripleTiers = ['deep', 'verifier', 'third'] as const;
const tripleSelections = (): IndependentVoteSelection[] =>
  tripleTiers.map((tier, index) => ({
    tier,
    modelIdentity: `model-${index}`,
    providerFingerprint: `sha256:${String(index + 1).repeat(64)}`,
  }));

const pr = { title: 'Guard empty input', diff: '+ if (!input) return null;' };

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('consensus smoke turn deadlines', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('bounds sequential dual branches by each branch start and configured timeoutMs, ignoring late agreement', async () => {
    const document = withTimeouts(dualFixture, { deep: 100, verifier: 250 });
    const deepDeferred = createDeferred<{ finding: string; vote: Vote }>();
    const verifierDeferred = createDeferred<{ finding: string; vote: Vote }>();
    const started: string[] = [];

    const run = runIndependentDualSmoke({
      document,
      pr,
      select: dualSelections,
      executionMode: 'sequential',
      turn: ({ tier }) => {
        started.push(tier);
        return tier === 'deep' ? deepDeferred.promise : verifierDeferred.promise;
      },
    });

    await vi.advanceTimersByTimeAsync(99);
    expect(started).toEqual(['deep']);

    await vi.advanceTimersByTimeAsync(1);
    expect(started).toEqual(['deep', 'verifier']);

    // Late agreement from deep must not rescue the timed-out branch.
    deepDeferred.resolve({ finding: 'late deep', vote: 'agree' });
    await vi.advanceTimersByTimeAsync(249);
    verifierDeferred.resolve({ finding: 'timely verifier', vote: 'agree' });

    const result = await run;
    expect(result.consensus).toBeNull();
    expect(result.graph.prevented).toEqual(['consensus', 'finish']);
    expect(result.graph.completed).toEqual(['deep', 'parallel', 'start', 'verifier']);
    expect(result.graph.ready).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears timers when sequential dual turns settle on time', async () => {
    const document = withTimeouts(dualFixture, { deep: 100, verifier: 250 });
    const deepDeferred = createDeferred<{ finding: string; vote: Vote }>();
    const verifierDeferred = createDeferred<{ finding: string; vote: Vote }>();

    const run = runIndependentDualSmoke({
      document,
      pr,
      select: dualSelections,
      executionMode: 'sequential',
      turn: ({ tier }) => (tier === 'deep' ? deepDeferred.promise : verifierDeferred.promise),
    });

    await vi.advanceTimersByTimeAsync(50);
    deepDeferred.resolve({ finding: 'deep', vote: 'agree' });
    await vi.advanceTimersByTimeAsync(0);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(200);
    verifierDeferred.resolve({ finding: 'verifier', vote: 'agree' });

    const result = await run;
    expect(result.consensus?.outcome).toBe('accepted');
    expect(result.graph.ready).toEqual(['finish']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds concurrent dual branches independently while preserving timely sibling results and late rejections', async () => {
    const document = withTimeouts(dualFixture, { deep: 120, verifier: 300 });
    const deepDeferred = createDeferred<{ finding: string; vote: Vote }>();
    const verifierDeferred = createDeferred<{ finding: string; vote: Vote }>();

    const run = runIndependentDualSmoke({
      document,
      pr,
      select: dualSelections,
      executionMode: 'concurrent',
      turn: ({ tier }) => (tier === 'deep' ? deepDeferred.promise : verifierDeferred.promise),
    });

    await vi.advanceTimersByTimeAsync(80);
    verifierDeferred.resolve({ finding: 'timely verifier', vote: 'agree' });
    await vi.advanceTimersByTimeAsync(39);
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(1);
    const result = await run;

    // Late agreement and late rejection after expiry must be ignored safely.
    deepDeferred.resolve({ finding: 'late deep', vote: 'agree' });
    await vi.advanceTimersByTimeAsync(0);

    expect(result.consensus).toBeNull();
    expect(result.graph.prevented).toEqual(['consensus', 'finish']);
    expect(result.graph.completed).toEqual(['deep', 'parallel', 'start', 'verifier']);
    expect(result.graph.ready).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps concurrent dual runs isolated with separate deadlines and outcomes', async () => {
    const fastDoc = withTimeouts(dualFixture, { deep: 100, verifier: 200 });
    const slowDoc = withTimeouts(dualFixture, { deep: 400, verifier: 400 });

    const fastDeep = createDeferred<{ finding: string; vote: Vote }>();
    const fastVerifier = createDeferred<{ finding: string; vote: Vote }>();
    const slowDeep = createDeferred<{ finding: string; vote: Vote }>();
    const slowVerifier = createDeferred<{ finding: string; vote: Vote }>();

    const fastRun = runIndependentDualSmoke({
      document: fastDoc,
      pr,
      select: dualSelections,
      executionMode: 'concurrent',
      turn: ({ tier }) => (tier === 'deep' ? fastDeep.promise : fastVerifier.promise),
    });
    const slowRun = runIndependentDualSmoke({
      document: slowDoc,
      pr,
      select: dualSelections,
      executionMode: 'concurrent',
      turn: ({ tier }) => (tier === 'deep' ? slowDeep.promise : slowVerifier.promise),
    });

    await vi.advanceTimersByTimeAsync(50);
    fastVerifier.resolve({ finding: 'fast verifier', vote: 'agree' });

    await vi.advanceTimersByTimeAsync(50);
    const fastResult = await fastRun;
    expect(fastResult.consensus).toBeNull();
    expect(fastResult.graph.prevented).toEqual(['consensus', 'finish']);
    expect(fastResult.graph.completed).toEqual(['deep', 'parallel', 'start', 'verifier']);
    expect(fastResult.graph.ready).toEqual([]);

    await vi.advanceTimersByTimeAsync(150);
    slowDeep.resolve({ finding: 'slow deep', vote: 'agree' });
    slowVerifier.resolve({ finding: 'slow verifier', vote: 'agree' });
    const slowResult = await slowRun;
    expect(slowResult.consensus?.outcome).toBe('accepted');
    expect(slowResult.graph.ready).toEqual(['finish']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('bounds triple consensus branches independently, preserves completion order, and prevents consensus on stall', async () => {
    const document = withTimeouts(tripleFixture, { deep: 300, verifier: 120, third: 250 });
    const deferred = Object.fromEntries(
      tripleTiers.map((tier) => [tier, createDeferred<{ vote: Vote }>()]),
    ) as Record<(typeof tripleTiers)[number], ReturnType<typeof createDeferred<{ vote: Vote }>>>;

    const run = runTripleConsensusSmoke({
      document,
      pr,
      select: tripleSelections,
      turn: ({ tier }) => deferred[tier].promise,
    });

    await vi.advanceTimersByTimeAsync(50);
    deferred.third.resolve({ vote: 'agree' });

    await vi.advanceTimersByTimeAsync(70);
    // At 120ms, verifier expires while deep is still pending.
    await vi.advanceTimersByTimeAsync(80);
    deferred.deep.resolve({ vote: 'agree' });

    const result = await run;

    // Late agreement from verifier after timeout must not allow consensus.
    deferred.verifier.resolve({ vote: 'agree' });
    await vi.advanceTimersByTimeAsync(0);

    expect(result.consensus).toBeNull();
    expect(result.graph.prevented).toEqual(['consensus', 'finish']);
    expect(result.ledger.records.map(({ nodeId, status }) => [nodeId, status])).toEqual([
      ['start', 'succeeded'],
      ['parallel', 'succeeded'],
      ['third', 'succeeded'],
      ['verifier', 'failed'],
      ['deep', 'succeeded'],
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('swallows late rejections after timeout without failing the run or leaking timers', async () => {
    const document = withTimeouts(tripleFixture, { deep: 100, verifier: 100, third: 100 });
    const deferred = Object.fromEntries(
      tripleTiers.map((tier) => [tier, createDeferred<{ vote: Vote }>()]),
    ) as Record<(typeof tripleTiers)[number], ReturnType<typeof createDeferred<{ vote: Vote }>>>;

    const run = runTripleConsensusSmoke({
      document,
      pr,
      select: tripleSelections,
      turn: ({ tier }) => deferred[tier].promise,
    });

    deferred.deep.resolve({ vote: 'agree' });
    deferred.verifier.resolve({ vote: 'agree' });
    await vi.advanceTimersByTimeAsync(100);

    const result = await run;
    deferred.third.reject(new Error('late failure after deadline'));
    await vi.advanceTimersByTimeAsync(0);

    expect(result.consensus).toBeNull();
    expect(result.graph.prevented).toEqual(['consensus', 'finish']);
    expect(result.ledger.records).toContainEqual({ nodeId: 'third', status: 'failed' });
    expect(vi.getTimerCount()).toBe(0);
  });
});
