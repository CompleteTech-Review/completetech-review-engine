import { describe, expect, it } from 'vitest';
import {
  assessQueueRedriveResidenceWindow,
  QUEUE_REDRIVE_RESIDENCE_WINDOW_VERSION,
  type QueueRedriveResidencePair,
  type QueueRedriveResidenceWindowInput,
} from '../src/queue-redrive-residence-window.js';

const sourceLocation = {
  repository: 'service-repo',
  revision: 'base123',
  path: 'infra/queues/orders.yaml',
  line: 12,
};

const destinationLocation = {
  repository: 'service-repo',
  revision: 'base123',
  path: 'infra/queues/orders-dlq.yaml',
  line: 24,
};

type PairOverrides = {
  [K in keyof QueueRedriveResidencePair]?: QueueRedriveResidencePair[K] | undefined;
};

function makePair(overrides: PairOverrides = {}): QueueRedriveResidencePair {
  const base: QueueRedriveResidencePair = {
    sourceQueue: { queueId: 'orders-main', location: sourceLocation },
    destinationQueue: { queueId: 'orders-dlq', location: destinationLocation },
    timestampPolicy: 'original-enqueue',
    maxSourceResidence: { value: 3, unit: 'd' },
    deadLetterRetention: { value: 10, unit: 'd' },
    minInvestigationWindow: { value: 5, unit: 'd' },
  };
  return { ...base, ...overrides } as QueueRedriveResidencePair;
}

const NS_PER_DAY = 86_400_000_000_000n;

describe('assessQueueRedriveResidenceWindow', () => {
  it('distinguishes equal retention under original-enqueue versus destination-enqueue clocks', () => {
    const shared = {
      maxSourceResidence: { value: 6, unit: 'd' as const },
      deadLetterRetention: { value: 10, unit: 'd' as const },
      minInvestigationWindow: { value: 5, unit: 'd' as const },
    };

    const originalClock = makePair({
      sourceQueue: { queueId: 'orders-original', location: sourceLocation },
      destinationQueue: { queueId: 'orders-dlq', location: destinationLocation },
      timestampPolicy: 'original-enqueue',
      ...shared,
    });

    const destinationClock = makePair({
      sourceQueue: { queueId: 'orders-fresh', location: sourceLocation },
      destinationQueue: { queueId: 'orders-dlq', location: destinationLocation },
      timestampPolicy: 'destination-enqueue',
      ...shared,
    });

    const result = assessQueueRedriveResidenceWindow({
      base: [
        makePair({
          sourceQueue: { queueId: 'orders-original', location: sourceLocation },
          destinationQueue: { queueId: 'orders-dlq', location: destinationLocation },
          timestampPolicy: 'original-enqueue',
          maxSourceResidence: { value: 4, unit: 'd' },
          deadLetterRetention: { value: 10, unit: 'd' },
          minInvestigationWindow: { value: 5, unit: 'd' },
        }),
        destinationClock,
      ],
      head: [originalClock, destinationClock],
    });

    expect(result.validatorVersion).toBe(QUEUE_REDRIVE_RESIDENCE_WINDOW_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.checks).toHaveLength(2);

    const freshCheck = result.checks.find((c) => c.sourceQueue.queueId === 'orders-fresh')!;
    expect(freshCheck).toMatchObject({
      status: 'meets-window',
      comparison: 'meets-window',
      timestampPolicy: 'destination-enqueue',
      remainingRetentionAfterTransferNs: (10n * NS_PER_DAY).toString(),
      headroomNs: (5n * NS_PER_DAY).toString(),
      shortfallNs: '0',
      expiredBeforeTransfer: false,
      exactBoundary: false,
    });

    const originalCheck = result.checks.find((c) => c.sourceQueue.queueId === 'orders-original')!;
    expect(originalCheck).toMatchObject({
      status: 'unmet',
      comparison: 'newly-unmet',
      baseStatus: 'meets-window',
      timestampPolicy: 'original-enqueue',
      remainingRetentionAfterTransferNs: (4n * NS_PER_DAY).toString(),
      headroomNs: '0',
      shortfallNs: (1n * NS_PER_DAY).toString(),
      expiredBeforeTransfer: false,
      exactBoundary: false,
    });

    expect(result.newlyUnmet).toEqual([originalCheck]);
  });

  it('detects newly unmet windows caused by source residence growth', () => {
    const result = assessQueueRedriveResidenceWindow({
      base: [makePair({ maxSourceResidence: { value: 4, unit: 'd' } })],
      head: [makePair({ maxSourceResidence: { value: 6, unit: 'd' } })],
    });

    expect(result.newlyUnmet).toHaveLength(1);
    expect(result.newlyUnmet[0]).toMatchObject({
      status: 'unmet',
      comparison: 'newly-unmet',
      baseStatus: 'meets-window',
      maxSourceResidenceNs: (6n * NS_PER_DAY).toString(),
      remainingRetentionAfterTransferNs: (4n * NS_PER_DAY).toString(),
      shortfallNs: (1n * NS_PER_DAY).toString(),
      expiredBeforeTransfer: false,
    });
  });

  it('flags destination retention expiring before transfer under original-enqueue clock', () => {
    const result = assessQueueRedriveResidenceWindow({
      base: [
        makePair({
          maxSourceResidence: { value: 3, unit: 'd' },
          deadLetterRetention: { value: 10, unit: 'd' },
          minInvestigationWindow: { value: 2, unit: 'd' },
        }),
      ],
      head: [
        makePair({
          maxSourceResidence: { value: 12, unit: 'd' },
          deadLetterRetention: { value: 10, unit: 'd' },
          minInvestigationWindow: { value: 2, unit: 'd' },
        }),
      ],
    });

    expect(result.newlyUnmet).toHaveLength(1);
    expect(result.newlyUnmet[0]).toMatchObject({
      status: 'unmet',
      comparison: 'newly-unmet',
      expiredBeforeTransfer: true,
      remainingRetentionAfterTransferNs: (-2n * NS_PER_DAY).toString(),
      headroomNs: '0',
      shortfallNs: (4n * NS_PER_DAY).toString(),
      exactBoundary: false,
    });
  });

  it('handles zero required investigation window at exact transfer expiry and beyond', () => {
    const exactBoundary = assessQueueRedriveResidenceWindow({
      base: [],
      head: [
        makePair({
          timestampPolicy: 'original-enqueue',
          maxSourceResidence: { value: 24, unit: 'h' },
          deadLetterRetention: { value: 86_400, unit: 's' },
          minInvestigationWindow: { value: 0, unit: 'ms' },
        }),
      ],
    });

    expect(exactBoundary.checks[0]).toMatchObject({
      status: 'meets-window',
      comparison: 'meets-window',
      remainingRetentionAfterTransferNs: '0',
      headroomNs: '0',
      shortfallNs: '0',
      expiredBeforeTransfer: false,
      exactBoundary: true,
    });
    expect(exactBoundary.newlyUnmet).toHaveLength(0);

    const expiredBeforeTransfer = assessQueueRedriveResidenceWindow({
      base: [],
      head: [
        makePair({
          timestampPolicy: 'original-enqueue',
          maxSourceResidence: { value: 86_401, unit: 's' },
          deadLetterRetention: { value: 24, unit: 'h' },
          minInvestigationWindow: { value: 0, unit: 'ns' },
        }),
      ],
    });

    expect(expiredBeforeTransfer.checks[0]).toMatchObject({
      status: 'unmet',
      comparison: 'newly-unmet',
      remainingRetentionAfterTransferNs: '-1000000000',
      headroomNs: '0',
      shortfallNs: '1000000000',
      expiredBeforeTransfer: true,
      exactBoundary: false,
    });
    expect(expiredBeforeTransfer.newlyUnmet).toHaveLength(1);
  });

  it('tracks retargeted destination queues and reports newly unmet windows against the new pair', () => {
    const baseOld = makePair({
      destinationQueue: { queueId: 'orders-dlq-legacy', location: destinationLocation },
      deadLetterRetention: { value: 12, unit: 'd' },
    });

    const headNewUnmet = makePair({
      destinationQueue: { queueId: 'orders-dlq-short', location: destinationLocation },
      deadLetterRetention: { value: 6, unit: 'd' },
    });

    const unmetResult = assessQueueRedriveResidenceWindow({
      base: [baseOld],
      head: [headNewUnmet],
    });

    expect(unmetResult.checks[0]).toMatchObject({
      status: 'unmet',
      comparison: 'newly-unmet',
      baseStatus: 'absent',
      retargetedFrom: ['orders-dlq-legacy'],
      shortfallNs: (2n * NS_PER_DAY).toString(),
    });
    expect(unmetResult.newlyUnmet).toHaveLength(1);

    const headNewMeets = makePair({
      destinationQueue: { queueId: 'orders-dlq-long', location: destinationLocation },
      deadLetterRetention: { value: 14, unit: 'd' },
    });

    const meetsResult = assessQueueRedriveResidenceWindow({
      base: [baseOld],
      head: [headNewMeets],
    });

    expect(meetsResult.checks[0]).toMatchObject({
      status: 'meets-window',
      comparison: 'meets-window',
      baseStatus: 'absent',
      retargetedFrom: ['orders-dlq-legacy'],
    });
    expect(meetsResult.newlyUnmet).toHaveLength(0);
  });

  it('marks ambiguous, unspecified, and omitted timestamp policies as inconclusive', () => {
    const cases: Array<PairOverrides['timestampPolicy']> = ['ambiguous', 'unspecified', undefined];

    for (const timestampPolicy of cases) {
      const result = assessQueueRedriveResidenceWindow({
        base: [makePair({ timestampPolicy: 'original-enqueue' })],
        head: [makePair({ timestampPolicy })],
      });

      expect(result.checks[0]).toMatchObject({
        status: 'inconclusive',
        reason: 'ambiguous-timestamp-policy',
        comparison: 'inconclusive',
        baseStatus: 'meets-window',
      });
      expect(result.newlyUnmet).toHaveLength(0);
    }
  });

  it('excludes unchanged failures from newlyUnmet', () => {
    const baseFail = makePair({
      maxSourceResidence: { value: 7, unit: 'd' },
      deadLetterRetention: { value: 10, unit: 'd' },
      minInvestigationWindow: { value: 5, unit: 'd' },
    });

    const headStillFailing = makePair({
      maxSourceResidence: { value: 8, unit: 'd' },
      deadLetterRetention: { value: 10, unit: 'd' },
      minInvestigationWindow: { value: 5, unit: 'd' },
    });

    const result = assessQueueRedriveResidenceWindow({
      base: [baseFail],
      head: [headStillFailing],
    });

    expect(result.checks[0]).toMatchObject({
      status: 'unmet',
      comparison: 'unchanged-failure',
      baseStatus: 'unmet',
      shortfallNs: (3n * NS_PER_DAY).toString(),
    });
    expect(result.newlyUnmet).toHaveLength(0);
  });

  it('does not classify unmet-from-inconclusive as newlyUnmet', () => {
    const result = assessQueueRedriveResidenceWindow({
      base: [makePair({ timestampPolicy: 'ambiguous' })],
      head: [
        makePair({
          timestampPolicy: 'original-enqueue',
          maxSourceResidence: { value: 7, unit: 'd' },
          deadLetterRetention: { value: 10, unit: 'd' },
          minInvestigationWindow: { value: 5, unit: 'd' },
        }),
      ],
    });

    expect(result.checks[0]).toMatchObject({
      status: 'unmet',
      comparison: 'unmet-from-inconclusive',
      baseStatus: 'inconclusive',
    });
    expect(result.newlyUnmet).toHaveLength(0);
  });

  it('uses exact normalized nanosecond arithmetic across mixed units and large durations', () => {
    const result = assessQueueRedriveResidenceWindow({
      base: [],
      head: [
        makePair({
          timestampPolicy: 'original-enqueue',
          maxSourceResidence: { value: 200, unit: 'd' },
          deadLetterRetention: { value: 365, unit: 'd' },
          minInvestigationWindow: { value: 165 * 86_400_000, unit: 'ms' },
        }),
        makePair({
          sourceQueue: { queueId: 'sub-millisecond', location: sourceLocation },
          destinationQueue: { queueId: 'sub-dlq', location: destinationLocation },
          timestampPolicy: 'original-enqueue',
          maxSourceResidence: { value: 500, unit: 'us' },
          deadLetterRetention: { value: 1, unit: 'ms' },
          minInvestigationWindow: { value: 500_001, unit: 'ns' },
        }),
      ],
    });

    const yearly = result.checks.find((c) => c.sourceQueue.queueId === 'orders-main')!;
    expect(yearly).toMatchObject({
      status: 'meets-window',
      exactBoundary: true,
      remainingRetentionAfterTransferNs: (165n * NS_PER_DAY).toString(),
      headroomNs: '0',
      shortfallNs: '0',
    });

    const subMs = result.checks.find((c) => c.sourceQueue.queueId === 'sub-millisecond')!;
    expect(subMs).toMatchObject({
      status: 'unmet',
      comparison: 'newly-unmet',
      remainingRetentionAfterTransferNs: '500000',
      shortfallNs: '1',
      expiredBeforeTransfer: false,
    });
  });

  it('marks incomplete or invalid numeric durations as inconclusive', () => {
    const cases: PairOverrides[] = [
      { maxSourceResidence: undefined },
      { deadLetterRetention: undefined },
      { minInvestigationWindow: undefined },
      { maxSourceResidence: { value: -1, unit: 's' } },
      { deadLetterRetention: { value: Number.NaN, unit: 'd' } },
      { minInvestigationWindow: { value: 1.5, unit: 'h' } },
    ];

    for (const overrides of cases) {
      const result = assessQueueRedriveResidenceWindow({
        base: [],
        head: [makePair(overrides)],
      });
      expect(result.checks[0]).toMatchObject({
        status: 'inconclusive',
        reason: 'incomplete-policy',
        comparison: 'inconclusive',
      });
    }
  });

  it('sorts output deterministically and does not mutate caller inputs', () => {
    const pairA = makePair({
      sourceQueue: { queueId: 'alpha-queue', location: sourceLocation },
      destinationQueue: { queueId: 'alpha-dlq', location: destinationLocation },
    });
    const pairB = makePair({
      sourceQueue: { queueId: 'beta-queue', location: sourceLocation },
      destinationQueue: { queueId: 'beta-dlq', location: destinationLocation },
    });

    const forwardInput: QueueRedriveResidenceWindowInput = { base: [], head: [pairA, pairB] };
    const reversedInput: QueueRedriveResidenceWindowInput = { base: [], head: [pairB, pairA] };
    const snapshot = structuredClone(forwardInput);

    const forward = assessQueueRedriveResidenceWindow(forwardInput);
    const reversed = assessQueueRedriveResidenceWindow(reversedInput);

    expect(forward).toEqual(reversed);
    expect(forward.checks.map((c) => c.sourceQueue.queueId)).toEqual(['alpha-queue', 'beta-queue']);
    expect(forwardInput).toEqual(snapshot);
    expect(forward.checks[0]?.sourceQueue.location).not.toBe(pairA.sourceQueue.location);
    expect(forward.checks[0]?.destinationQueue.location).not.toBe(pairA.destinationQueue.location);
  });

  it('rejects malformed structural inputs, duplicates, and out-of-bounds snapshots', () => {
    expect(() =>
      assessQueueRedriveResidenceWindow(null as unknown as QueueRedriveResidenceWindowInput),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveResidenceWindow({ base: [], head: Array(1001).fill(makePair()) }),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveResidenceWindow({ base: [makePair(), makePair()], head: [] }),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveResidenceWindow({
        base: [],
        head: [makePair({ sourceQueue: { queueId: '', location: sourceLocation } })],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveResidenceWindow({
        base: [],
        head: [
          makePair({
            destinationQueue: {
              queueId: 'orders-dlq',
              location: { ...destinationLocation, path: '../escape.yaml' },
            },
          }),
        ],
      }),
    ).toThrow('invalid normalized input');
    expect(() =>
      assessQueueRedriveResidenceWindow({
        base: [],
        head: [
          makePair({
            maxSourceResidence: { value: 1, unit: 'w' as 'd' },
          }),
        ],
      }),
    ).toThrow('invalid normalized input');
  });
});
