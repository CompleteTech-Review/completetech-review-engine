import { describe, expect, it } from 'vitest';
import {
  assessQueueRedriveHopBudget,
  QUEUE_REDRIVE_HOP_BUDGET_VERSION,
  type QueueRedriveChain,
  type QueueRedriveHopBudgetInput,
  type QueueRedriveHopNode,
} from '../src/queue-redrive-hop-budget.js';

const baseSource = {
  repository: 'service-repo',
  revision: 'abc1234',
  path: 'infra/queues/orders.yaml',
  line: 10,
};

type QueueOverrides = {
  [K in keyof QueueRedriveHopNode]?: QueueRedriveHopNode[K] | undefined;
} & Pick<QueueRedriveHopNode, 'queueId'>;

type ChainOverrides = {
  [K in keyof QueueRedriveChain]?: QueueRedriveChain[K] | undefined;
} & Pick<QueueRedriveChain, 'chainId' | 'entryQueueId'>;

function makeQueue(overrides: QueueOverrides): QueueRedriveHopNode {
  const base: QueueRedriveHopNode = {
    queueId: overrides.queueId,
    source: { ...baseSource },
    maxDeliveries: 1,
    processingAllowanceMs: 100,
    retryDelayMs: 0,
    redriveTargets: [],
  };
  return { ...base, ...overrides } as QueueRedriveHopNode;
}

function makeChain(overrides: ChainOverrides): QueueRedriveChain {
  const base: QueueRedriveChain = {
    chainId: overrides.chainId,
    entryQueueId: overrides.entryQueueId,
    source: { ...baseSource },
    deadlineMs: 1000,
  };
  return { ...base, ...overrides } as QueueRedriveChain;
}

describe('assessQueueRedriveHopBudget', () => {
  it('handles one attempt with no retry delay when omitted or zero', () => {
    const omitted = makeQueue({
      queueId: 'single-omitted',
      maxDeliveries: 1,
      processingAllowanceMs: 250,
      retryDelayMs: undefined,
    });
    const explicitZero = makeQueue({
      queueId: 'single-zero',
      maxDeliveries: 1,
      processingAllowanceMs: 250,
      retryDelayMs: 0,
    });

    const result = assessQueueRedriveHopBudget({
      queues: [omitted, explicitZero],
      chains: [
        makeChain({ chainId: 'chain-omitted', entryQueueId: 'single-omitted', deadlineMs: 400 }),
        makeChain({ chainId: 'chain-zero', entryQueueId: 'single-zero', deadlineMs: 400 }),
      ],
    });

    expect(result.validatorVersion).toBe(QUEUE_REDRIVE_HOP_BUDGET_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.checks).toEqual([
      {
        chainId: 'chain-omitted',
        entryQueueId: 'single-omitted',
        source: baseSource,
        evidenceLevel: 'model_inferred',
        validatorVersion: QUEUE_REDRIVE_HOP_BUDGET_VERSION,
        status: 'within-deadline',
        deadlineMs: 400,
        totalWorstCaseMs: 250,
        headroomMs: 150,
        excessMs: 0,
        exactMatch: false,
        hopCount: 1,
        hops: [
          {
            hopIndex: 1,
            queueId: 'single-omitted',
            source: baseSource,
            maxDeliveries: 1,
            processingAllowanceMs: 250,
            retryDelayMs: 0,
            transferDelayInMs: 0,
            hopDurationMs: 250,
            cumulativeMs: 250,
            exceedsDeadline: false,
          },
        ],
        firstExceedingHop: null,
      },
      {
        chainId: 'chain-zero',
        entryQueueId: 'single-zero',
        source: baseSource,
        evidenceLevel: 'model_inferred',
        validatorVersion: QUEUE_REDRIVE_HOP_BUDGET_VERSION,
        status: 'within-deadline',
        deadlineMs: 400,
        totalWorstCaseMs: 250,
        headroomMs: 150,
        excessMs: 0,
        exactMatch: false,
        hopCount: 1,
        hops: [
          {
            hopIndex: 1,
            queueId: 'single-zero',
            source: baseSource,
            maxDeliveries: 1,
            processingAllowanceMs: 250,
            retryDelayMs: 0,
            transferDelayInMs: 0,
            hopDurationMs: 250,
            cumulativeMs: 250,
            exceedsDeadline: false,
          },
        ],
        firstExceedingHop: null,
      },
    ]);
  });

  it('treats exact deadline equality as within deadline with zero headroom', () => {
    const queue = makeQueue({
      queueId: 'orders-main',
      maxDeliveries: 3,
      processingAllowanceMs: 100,
      retryDelayMs: 50,
      redriveTargets: [{ targetQueueId: 'orders-retry', transferDelayMs: 25 }],
    });
    const retry = makeQueue({
      queueId: 'orders-retry',
      maxDeliveries: 2,
      processingAllowanceMs: 80,
      retryDelayMs: 40,
    });
    // orders-main: 3 * 100 + 2 * 50 = 400
    // transfer: 25
    // orders-retry: 2 * 80 + 1 * 40 = 200
    // total: 625
    const result = assessQueueRedriveHopBudget({
      queues: [queue, retry],
      chains: [makeChain({ chainId: 'orders', entryQueueId: 'orders-main', deadlineMs: 625 })],
    });

    expect(result.checks[0]).toMatchObject({
      status: 'within-deadline',
      deadlineMs: 625,
      totalWorstCaseMs: 625,
      headroomMs: 0,
      excessMs: 0,
      exactMatch: true,
      hopCount: 2,
      firstExceedingHop: null,
    });
  });

  it('flags two individually fitting hops whose sum exceeds the deadline', () => {
    const hop1 = makeQueue({
      queueId: 'hop-1',
      maxDeliveries: 2,
      processingAllowanceMs: 150,
      retryDelayMs: 100,
      redriveTargets: [{ targetQueueId: 'hop-2', transferDelayMs: 50 }],
      source: { ...baseSource, line: 12 },
    });
    const hop2 = makeQueue({
      queueId: 'hop-2',
      maxDeliveries: 2,
      processingAllowanceMs: 120,
      retryDelayMs: 80,
      source: { ...baseSource, line: 24 },
    });
    // hop-1: 2 * 150 + 1 * 100 = 400 (<= 700)
    // transfer: 50
    // hop-2: 2 * 120 + 1 * 80 = 320 (<= 700)
    // total: 770 (> 700)
    const result = assessQueueRedriveHopBudget({
      queues: [hop1, hop2],
      chains: [makeChain({ chainId: 'two-hop', entryQueueId: 'hop-1', deadlineMs: 700 })],
    });

    expect(result.checks[0]).toMatchObject({
      status: 'exceeds-deadline',
      deadlineMs: 700,
      totalWorstCaseMs: 770,
      headroomMs: 0,
      excessMs: 70,
      exactMatch: false,
      hopCount: 2,
      firstExceedingHop: {
        hopIndex: 2,
        queueId: 'hop-2',
        cumulativeMs: 770,
        excessMs: 70,
      },
    });
    if (result.checks[0]?.status === 'exceeds-deadline') {
      expect(result.checks[0].hops.map((hop) => hop.exceedsDeadline)).toEqual([false, true]);
      expect(result.checks[0].hops.map((hop) => hop.transferDelayInMs)).toEqual([0, 50]);
    }
  });

  it('records the first exceeding hop when multiple hops exceed the deadline', () => {
    const q1 = makeQueue({
      queueId: 'q1',
      maxDeliveries: 3,
      processingAllowanceMs: 200,
      retryDelayMs: 100, // 800
      redriveTargets: [{ targetQueueId: 'q2', transferDelayMs: 10 }],
    });
    const q2 = makeQueue({
      queueId: 'q2',
      maxDeliveries: 1,
      processingAllowanceMs: 50,
      redriveTargets: [{ targetQueueId: 'q3', transferDelayMs: 20 }],
    });
    const q3 = makeQueue({
      queueId: 'q3',
      maxDeliveries: 1,
      processingAllowanceMs: 30,
    });

    const result = assessQueueRedriveHopBudget({
      queues: [q1, q2, q3],
      chains: [makeChain({ chainId: 'early-excess', entryQueueId: 'q1', deadlineMs: 500 })],
    });

    expect(result.checks[0]).toMatchObject({
      status: 'exceeds-deadline',
      totalWorstCaseMs: 910,
      excessMs: 410,
      hopCount: 3,
      firstExceedingHop: {
        hopIndex: 1,
        queueId: 'q1',
        cumulativeMs: 800,
        excessMs: 300,
      },
    });
  });

  it('evaluates independent chains that share a downstream queue without false cycles', () => {
    const sharedDlq = makeQueue({
      queueId: 'shared-dlq',
      maxDeliveries: 2,
      processingAllowanceMs: 150,
      retryDelayMs: 100, // 400
      source: { ...baseSource, path: 'infra/queues/shared.yaml', line: 5 },
    });
    const orders = makeQueue({
      queueId: 'orders-main',
      maxDeliveries: 1,
      processingAllowanceMs: 100,
      redriveTargets: [{ targetQueueId: 'shared-dlq', transferDelayMs: 50 }],
      source: { ...baseSource, path: 'infra/queues/orders.yaml', line: 10 },
    });
    const billing = makeQueue({
      queueId: 'billing-main',
      maxDeliveries: 2,
      processingAllowanceMs: 150,
      retryDelayMs: 100, // 400
      redriveTargets: [{ targetQueueId: 'shared-dlq', transferDelayMs: 50 }],
      source: { ...baseSource, path: 'infra/queues/billing.yaml', line: 10 },
    });

    const result = assessQueueRedriveHopBudget({
      queues: [sharedDlq, orders, billing],
      chains: [
        makeChain({ chainId: 'orders', entryQueueId: 'orders-main', deadlineMs: 600 }),
        makeChain({ chainId: 'billing', entryQueueId: 'billing-main', deadlineMs: 600 }),
      ],
    });

    // Sorted deterministically by chainId: billing, orders
    expect(result.checks.map((check) => check.chainId)).toEqual(['billing', 'orders']);
    // billing: 400 + 50 + 400 = 850 > 600
    expect(result.checks[0]).toMatchObject({
      chainId: 'billing',
      status: 'exceeds-deadline',
      totalWorstCaseMs: 850,
      excessMs: 250,
      firstExceedingHop: {
        hopIndex: 2,
        queueId: 'shared-dlq',
        cumulativeMs: 850,
        excessMs: 250,
      },
    });
    // orders: 100 + 50 + 400 = 550 <= 600
    expect(result.checks[1]).toMatchObject({
      chainId: 'orders',
      status: 'within-deadline',
      totalWorstCaseMs: 550,
      headroomMs: 50,
      firstExceedingHop: null,
    });
  });

  it('distinguishes missing timing evidence from measured excess', () => {
    const cases: Array<{ name: string; input: QueueRedriveHopBudgetInput; atQueueId?: string }> = [
      {
        name: 'missing deadline',
        input: {
          queues: [makeQueue({ queueId: 'q1' })],
          chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1', deadlineMs: undefined })],
        },
      },
      {
        name: 'missing maxDeliveries',
        input: {
          queues: [makeQueue({ queueId: 'q1', maxDeliveries: undefined })],
          chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
        },
        atQueueId: 'q1',
      },
      {
        name: 'zero maxDeliveries',
        input: {
          queues: [makeQueue({ queueId: 'q1', maxDeliveries: 0 })],
          chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
        },
        atQueueId: 'q1',
      },
      {
        name: 'missing processingAllowanceMs',
        input: {
          queues: [makeQueue({ queueId: 'q1', processingAllowanceMs: undefined })],
          chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
        },
        atQueueId: 'q1',
      },
      {
        name: 'missing retryDelayMs with multiple deliveries',
        input: {
          queues: [makeQueue({ queueId: 'q1', maxDeliveries: 2, retryDelayMs: undefined })],
          chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
        },
        atQueueId: 'q1',
      },
      {
        name: 'negative retryDelayMs on single delivery',
        input: {
          queues: [makeQueue({ queueId: 'q1', maxDeliveries: 1, retryDelayMs: -5 })],
          chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
        },
        atQueueId: 'q1',
      },
      {
        name: 'missing transferDelayMs',
        input: {
          queues: [
            makeQueue({
              queueId: 'q1',
              redriveTargets: [{ targetQueueId: 'q2' }],
            }),
            makeQueue({ queueId: 'q2' }),
          ],
          chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
        },
        atQueueId: 'q1',
      },
      {
        name: 'NaN processingAllowanceMs',
        input: {
          queues: [makeQueue({ queueId: 'q1', processingAllowanceMs: Number.NaN })],
          chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
        },
        atQueueId: 'q1',
      },
    ];

    for (const testCase of cases) {
      const result = assessQueueRedriveHopBudget(testCase.input);
      expect(result.checks[0], testCase.name).toMatchObject({
        status: 'inconclusive',
        reason: 'missing-timing-evidence',
        ...(testCase.atQueueId ? { atQueueId: testCase.atQueueId } : {}),
      });
    }
  });

  it('distinguishes unresolved queues, branching routes, cycles, and unsafe arithmetic', () => {
    const missingEntry = assessQueueRedriveHopBudget({
      queues: [],
      chains: [makeChain({ chainId: 'c1', entryQueueId: 'missing' })],
    });
    expect(missingEntry.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unresolved-queue',
      atQueueId: 'missing',
    });

    const missingTarget = assessQueueRedriveHopBudget({
      queues: [
        makeQueue({
          queueId: 'q1',
          redriveTargets: [{ targetQueueId: 'missing-target', transferDelayMs: 10 }],
        }),
      ],
      chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
    });
    expect(missingTarget.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unresolved-queue',
      atQueueId: 'missing-target',
    });

    const branching = assessQueueRedriveHopBudget({
      queues: [
        makeQueue({
          queueId: 'q1',
          redriveTargets: [
            { targetQueueId: 'q2', transferDelayMs: 10 },
            { targetQueueId: 'q3', transferDelayMs: 10 },
          ],
        }),
        makeQueue({ queueId: 'q2' }),
        makeQueue({ queueId: 'q3' }),
      ],
      chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
    });
    expect(branching.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'branching-route',
      atQueueId: 'q1',
    });

    const selfCycle = assessQueueRedriveHopBudget({
      queues: [
        makeQueue({
          queueId: 'q1',
          redriveTargets: [{ targetQueueId: 'q1', transferDelayMs: 10 }],
        }),
      ],
      chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
    });
    expect(selfCycle.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'cycle-detected',
      atQueueId: 'q1',
    });

    const twoHopCycle = assessQueueRedriveHopBudget({
      queues: [
        makeQueue({
          queueId: 'q1',
          redriveTargets: [{ targetQueueId: 'q2', transferDelayMs: 10 }],
        }),
        makeQueue({
          queueId: 'q2',
          redriveTargets: [{ targetQueueId: 'q1', transferDelayMs: 10 }],
        }),
      ],
      chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
    });
    expect(twoHopCycle.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'cycle-detected',
      atQueueId: 'q1',
    });

    const hopOverflow = assessQueueRedriveHopBudget({
      queues: [
        makeQueue({
          queueId: 'q1',
          maxDeliveries: 2,
          processingAllowanceMs: Number.MAX_SAFE_INTEGER,
          retryDelayMs: 0,
        }),
      ],
      chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
    });
    expect(hopOverflow.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unsafe-arithmetic',
      atQueueId: 'q1',
    });

    const cumulativeOverflow = assessQueueRedriveHopBudget({
      queues: [
        makeQueue({
          queueId: 'q1',
          maxDeliveries: 1,
          processingAllowanceMs: Number.MAX_SAFE_INTEGER,
          redriveTargets: [{ targetQueueId: 'q2', transferDelayMs: 1 }],
        }),
        makeQueue({
          queueId: 'q2',
          maxDeliveries: 1,
          processingAllowanceMs: 0,
        }),
      ],
      chains: [makeChain({ chainId: 'c1', entryQueueId: 'q1' })],
    });
    expect(cumulativeOverflow.checks[0]).toMatchObject({
      status: 'inconclusive',
      reason: 'unsafe-arithmetic',
      atQueueId: 'q2',
    });
  });

  it('sorts checks deterministically and does not mutate caller inputs', () => {
    const q1 = makeQueue({ queueId: 'alpha' });
    const q2 = makeQueue({ queueId: 'beta' });
    const c1 = makeChain({ chainId: 'chain-a', entryQueueId: 'alpha' });
    const c2 = makeChain({ chainId: 'chain-b', entryQueueId: 'beta' });
    const input: QueueRedriveHopBudgetInput = { queues: [q1, q2], chains: [c2, c1] };
    const snapshot = structuredClone(input);

    const forward = assessQueueRedriveHopBudget(input);
    const reversed = assessQueueRedriveHopBudget({ queues: [q2, q1], chains: [c1, c2] });

    expect(forward).toEqual(reversed);
    expect(forward.checks.map((check) => check.chainId)).toEqual(['chain-a', 'chain-b']);
    expect(input).toEqual(snapshot);
    expect(forward.checks[0]?.source).not.toBe(c1.source);
    expect(forward.checks[0]?.source).toEqual(c1.source);
  });

  it('rejects malformed structural inputs, duplicate queue ids, and excess bounds', () => {
    expect(() =>
      assessQueueRedriveHopBudget(null as unknown as QueueRedriveHopBudgetInput),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveHopBudget({
        queues: [makeQueue({ queueId: 'dup' }), makeQueue({ queueId: 'dup' })],
        chains: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveHopBudget({
        queues: Array.from({ length: 1001 }, (_, i) => makeQueue({ queueId: `q-${i}` })),
        chains: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveHopBudget({
        queues: [makeQueue({ queueId: 'q1' })],
        chains: Array.from({ length: 1001 }, (_, i) =>
          makeChain({ chainId: `c-${i}`, entryQueueId: 'q1' }),
        ),
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveHopBudget({
        queues: [makeQueue({ queueId: '' })],
        chains: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveHopBudget({
        queues: [makeQueue({ queueId: 'q1', source: { ...baseSource, path: '../bad.yaml' } })],
        chains: [],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveHopBudget({
        queues: [makeQueue({ queueId: 'q1', source: { ...baseSource, line: 0 } })],
        chains: [],
      }),
    ).toThrow('invalid normalized input');
  });
});
