import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { IncrementalReviewInput } from '../src/incremental-plan.js';
import {
  runIncrementalWorkflowSmoke,
  type IncrementalSmokeHandlers,
} from '../src/incremental-workflow-smoke.js';

const document = JSON.parse(
  readFileSync(
    new URL('../../../docs/examples/workflow-incremental-v1.json', import.meta.url),
    'utf8',
  ),
) as unknown;
const pin = '9a6f0e518b1d35bc0ebfdee6f1e45fbf471a9378ca0d45d7f3b38419f14f80e5';

const inventory = {
  agents: [
    { id: 'modern', paths: ['src/modern.ts'] },
    { id: 'unrelated', paths: ['docs/guide.md'] },
    { id: 'legacy', paths: ['src/legacy.ts'] },
    { id: 'common', paths: ['src/shared.ts'] },
    { id: 'rename', paths: ['src/legacy.ts', 'src/shared.ts', 'src/modern.ts'] },
  ],
  findings: [
    { id: 'outside', status: 'open' },
    { id: 'closed-sibling', status: 'closed' },
    { id: 'moved', status: 'open' },
    { id: 'existing', status: 'open' },
  ],
} as const;

const first = {
  ...inventory,
  baseSha: '0'.repeat(40),
  headSha: 'a'.repeat(40),
  changes: [{ previousPath: 'src/legacy.ts', path: 'src/shared.ts' }],
};
const second = {
  ...inventory,
  baseSha: first.headSha,
  headSha: 'b'.repeat(40),
  changes: [{ previousPath: 'src/shared.ts', path: 'src/modern.ts' }],
};

const openIds = ['existing', 'moved', 'outside'];
const stages = ['start', 'previous-findings', 'changed-code-verifier'];
type Result = Awaited<ReturnType<typeof runIncrementalWorkflowSmoke>>;
type SpecialistRequest = Parameters<IncrementalSmokeHandlers['specialist']>[0];
type VerificationRequest = Parameters<IncrementalSmokeHandlers['verify']>[0];

function barrier() {
  let enter!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => {
    enter = resolve;
  });
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    wait() {
      enter();
      return released;
    },
    release,
    async expectEntered(result: Promise<Result>) {
      // Surface an early graph exit instead of waiting for a missing callback.
      await expect(Promise.race([entered, result])).resolves.toBeUndefined();
    },
  };
}

function answer({ findingId, headSha }: VerificationRequest) {
  const status = findingId === 'moved' || headSha === second.headSha ? 'closed' : 'open';
  return { findingId, headSha, status } as const;
}

function start(input: IncrementalReviewInput, movedHead: string) {
  const specialist = barrier();
  const verifier = barrier();
  const calls: (SpecialistRequest | VerificationRequest)[] = [];
  const result = runIncrementalWorkflowSmoke(document, pin, input, {
    async specialist(request) {
      calls.push({ ...request });
      if (request.agentId === 'common') await specialist.wait();
      return { ...request, status: 'completed' };
    },
    async verify(request) {
      calls.push({ ...request });
      if (request.findingId === 'moved') {
        await verifier.wait();
        return answer({ ...request, headSha: movedHead });
      }
      return answer(request);
    },
  });
  return { specialist, verifier, calls, result };
}

function expectedPlan({ baseSha, headSha }: IncrementalReviewInput, agents: string[]) {
  return {
    baseSha,
    headSha,
    agents,
    verifications: openIds.map((findingId) => ({ findingId, headSha })),
  };
}

const firstPlan = expectedPlan(first, ['common', 'legacy', 'rename']);
const secondPlan = expectedPlan(second, ['common', 'modern', 'rename']);

function dispatches(plan: typeof firstPlan) {
  return [
    ...plan.agents.map((agentId) => ({ agentId, headSha: plan.headSha })),
    ...plan.verifications,
  ];
}

async function interleave(secondMovedHead: string) {
  const a = start(first, first.headSha);
  const b = start(second, secondMovedHead);
  const callsA = dispatches(firstPlan);
  const callsB = dispatches(secondPlan);
  try {
    await a.specialist.expectEntered(a.result);
    await b.specialist.expectEntered(b.result);
    expect(a.calls).toEqual(callsA.slice(0, 1));
    expect(b.calls).toEqual(callsB.slice(0, 1));

    a.specialist.release();
    await a.verifier.expectEntered(a.result);
    expect(b.calls).toEqual(callsB.slice(0, 1));
    b.specialist.release();
    await b.verifier.expectEntered(b.result);
    expect(a.calls).toEqual(callsA.slice(0, -1));
    expect(b.calls).toEqual(callsB.slice(0, -1));

    // Finish B's attempt while A still has a private, partially verified batch.
    b.verifier.release();
    const resultB = await b.result;
    expect(a.calls).toEqual(callsA.slice(0, -1));
    a.verifier.release();
    const resultA = await a.result;

    expect(resultA.plan).toEqual(firstPlan);
    expect(resultB.plan).toEqual(secondPlan);
    expect(a.calls).toEqual(callsA);
    expect(b.calls).toEqual(secondMovedHead === second.headSha ? callsB : callsB.slice(0, -1));
    return { resultA, resultB };
  } finally {
    for (const run of [a, b]) {
      run.specialist.release();
      run.verifier.release();
    }
    await Promise.all([a.result, b.result]);
  }
}

function expectCompleted(result: Result, headSha: string, status: 'open' | 'closed') {
  expect(result.outcome).toBe('completed');
  expect(result.trace).toEqual([...stages, 'finish']);
  expect(result.graph).toEqual({
    ready: [],
    waiting: [],
    prevented: [],
    completed: ['changed-code-verifier', 'finish', 'previous-findings', 'start'],
  });
  expect(result.verifications).toEqual([
    { findingId: 'existing', headSha, status },
    { findingId: 'moved', headSha, status: 'closed' },
    { findingId: 'outside', headSha, status },
  ]);
}

function isolated(input: IncrementalReviewInput) {
  return runIncrementalWorkflowSmoke(document, pin, input, {
    specialist: async (request) => ({ ...request, status: 'completed' }),
    verify: async (request) => answer(request),
  });
}

describe('interleaved incremental heads', () => {
  it('prevents finish only on the head that received a stale verification', async () => {
    const { resultA, resultB } = await interleave(first.headSha);
    expectCompleted(resultA, first.headSha, 'open');
    expect(resultB.outcome).toBe('failed');
    expect(resultB.trace).toEqual(stages);
    expect(resultB.graph).toEqual({
      ready: [],
      waiting: [],
      prevented: ['finish'],
      completed: ['changed-code-verifier', 'previous-findings', 'start'],
    });
    expect(resultB.verifications).toEqual([]);
  });

  it('matches both isolated replays when each verifier answers for its own head', async () => {
    const referenceA = structuredClone(await isolated(first));
    const referenceB = structuredClone(await isolated(second));
    const { resultA, resultB } = await interleave(second.headSha);
    expectCompleted(resultA, first.headSha, 'open');
    expectCompleted(resultB, second.headSha, 'closed');
    expect(resultA).toEqual(referenceA);
    expect(resultB).toEqual(referenceB);
  });
});
