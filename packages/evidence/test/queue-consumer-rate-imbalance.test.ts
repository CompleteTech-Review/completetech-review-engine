import { describe, expect, it } from 'vitest';
import { compareQueueConsumerRateImbalance as compare } from '../src/queue-consumer-rate-imbalance.js';

const unit = 'messages/s';
const rate = (value: number, label = unit) => ({ value, unit: label });
const partition = (id: string, arrival: number, processing: number) => ({
  id,
  arrivalRate: rate(arrival),
  processingRate: rate(processing),
  location: { file: `${id}.yaml`, line: 5 },
});
const queue = (id: string, ...partitions: unknown[]) => ({ id, inventory: 'complete', partitions });
const balanced = queue('orders', partition('a', 4, 5), partition('b', 4, 5));
const shifted = queue('orders', partition('a', 7, 5), partition('b', 1, 5));

describe('compareQueueConsumerRateImbalance', () => {
  it('attributes a new local deficit after a traffic shift with unchanged queue totals', () => {
    const head = queue(
      'orders',
      { ...partition('a', 7, 5), location: { file: 'new.yaml' } },
      partition('b', 1, 5),
    );
    const result = compare({ base: [balanced], head: [head] });
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.findings).toStrictEqual([
      {
        queueId: 'orders',
        partitionId: 'a',
        unit,
        base: { arrivalRate: 4, processingRate: 5, location: { file: 'a.yaml', line: 5 } },
        head: { arrivalRate: 7, processingRate: 5, location: { file: 'new.yaml' } },
        totalArrivalRate: 8,
        totalProcessingRate: 10,
        localDeficit: 2,
        aggregateSpareCapacity: 2,
        evidenceLevel: 'model_inferred',
      },
    ]);
    expect(result.aggregateOverloads).toEqual([]);
    expect(result.inconclusiveQueues).toEqual([]);
  });

  it('counts idle capacity without moving it to a zero-service partition at exact queue saturation', () => {
    const base = queue('q', partition('hot', 0, 0), partition('idle', 5, 5));
    const head = queue('q', partition('hot', 5, 0), partition('idle', 0, 5));
    expect(compare({ base: [base], head: [head] }).findings).toMatchObject([
      { partitionId: 'hot', localDeficit: 5, aggregateSpareCapacity: 0 },
    ]);
  });

  it('accepts exact local saturation and idle zero-service partitions', () => {
    const head = queue('orders', partition('a', 5, 5), partition('b', 0, 0));
    expect(compare({ base: [balanced], head: [head] })).toMatchObject({
      findings: [],
      aggregateOverloads: [],
      inconclusiveQueues: [],
    });
  });

  it('reports queue overload separately even if only one partition crosses the boundary', () => {
    const head = queue('orders', partition('b', 4, 5), partition('a', 7, 5));
    const result = compare({ base: [balanced], head: [head] });
    expect(result.findings).toEqual([]);
    expect(result.inconclusiveQueues).toEqual([]);
    expect(result.aggregateOverloads).toEqual([
      {
        queueId: 'orders',
        unit,
        totalArrivalRate: 11,
        totalProcessingRate: 10,
        aggregateDeficit: 1,
        evidenceLevel: 'model_inferred',
        sourceLocations: [
          { file: 'a.yaml', line: 5 },
          { file: 'b.yaml', line: 5 },
        ],
      },
    ]);
  });

  it('ignores existing and worsening excesses, recoveries and unretained identities', () => {
    const base = [shifted, queue('gone', partition('a', 0, 0))];
    const head = [
      queue('new', ...shifted.partitions),
      queue('orders', partition('a', 8, 5), partition('added', 1, 0), partition('idle', 0, 5)),
    ];
    for (const input of [
      { base, head },
      { base: head, head: base },
      { base: [shifted], head: [shifted] },
      { base: [shifted], head: [balanced] },
    ]) {
      expect(compare(input)).toMatchObject({
        findings: [],
        aggregateOverloads: [],
        inconclusiveQueues: [],
      });
    }
  });

  it('uses the full head inventory for totals and only retained partitions for transitions', () => {
    const head = queue('orders', partition('a', 7, 5), partition('added', 0, 3));
    expect(compare({ base: [balanced], head: [head] }).findings).toMatchObject([
      { partitionId: 'a', aggregateSpareCapacity: 1 },
    ]);
  });

  it('matches the baseline by queue as well as partition ID', () => {
    const base = [balanced, queue('returns', ...shifted.partitions)];
    const head = [queue('returns', ...shifted.partitions), shifted];
    expect(compare({ base, head }).findings).toMatchObject([
      { queueId: 'orders', partitionId: 'a' },
    ]);
  });

  it('orders all outcomes and their sources independently of input order', () => {
    const base = ['z', 'x', 'b', 'a', 'y', 'c'].map((id) =>
      queue(id, partition('p', 1, 1), partition('q', 0, 0), partition('idle', 0, 5)),
    );
    const overloaded = [partition('q', 1, 0), partition('p', 2, 1)];
    const idle = partition('idle', 0, 5);
    const unknown = { ...idle, processingRate: 'unknown' };
    const head = [
      queue('z', ...overloaded),
      queue('b', ...overloaded, idle),
      queue('y', ...overloaded, unknown),
      queue('a', ...overloaded, idle),
      queue('x', ...overloaded, unknown),
      queue('c', ...overloaded),
    ];
    const reverse = (queues: typeof base) =>
      queues.toReversed().map((q) => queue(q.id, ...q.partitions.toReversed()));
    const original = structuredClone({ base, head });
    const result = compare({ base, head });
    expect({ base, head }).toStrictEqual(original);
    expect(result.findings.map((f) => [f.queueId, f.partitionId])).toEqual([
      ['a', 'p'],
      ['a', 'q'],
      ['b', 'p'],
      ['b', 'q'],
    ]);
    expect(result.aggregateOverloads.map((q) => q.queueId)).toEqual(['c', 'z']);
    expect(result.inconclusiveQueues.map((q) => q.queueId)).toEqual(['x', 'y']);
    expect(compare({ base: reverse(base), head: reverse(head) })).toStrictEqual(result);
  });

  const idle = partition('b', 0, 10);
  const incomplete = (fields: object) =>
    queue('orders', partition('a', 7, 5), { ...idle, ...fields });
  it.each([
    ['partial-inventory', { ...shifted, inventory: 'partial' }],
    ['empty-inventory', queue('orders')],
    ['unknown-assignment', incomplete({ processingRate: 'unknown' })],
    ['unknown-assignment', incomplete({ arrivalRate: 'unknown' })],
    [
      'unknown-assignment',
      queue('orders', partition('a', 7, 5), { id: 'b', location: idle.location }),
    ],
    ['unit-mismatch', incomplete({ processingRate: rate(10, 'bytes/s') })],
    [
      'unit-mismatch',
      incomplete({ arrivalRate: rate(0, 'bytes/s'), processingRate: rate(10, 'bytes/s') }),
    ],
    [
      'unit-mismatch',
      queue('orders', {
        ...idle,
        arrivalRate: rate(1, 'bytes/s'),
        processingRate: rate(1, 'bytes/s'),
      }),
    ],
    ['unsafe-arithmetic', incomplete({ processingRate: rate(Number.MAX_SAFE_INTEGER) })],
    ['unsafe-arithmetic', incomplete({ arrivalRate: rate(Number.MAX_SAFE_INTEGER) })],
  ] as const)('marks %s on either side inconclusive for the whole queue', (reason, invalid) => {
    for (const input of [
      { base: [invalid], head: [shifted] },
      { base: [balanced], head: [invalid] },
    ]) {
      expect(compare(input)).toMatchObject({
        findings: [],
        aggregateOverloads: [],
        inconclusiveQueues: [{ queueId: 'orders', reason, evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('preserves sorted locations when service assignment is unknown even on an idle partition', () => {
    const head = queue(
      'orders',
      { ...partition('a', 7, 5), location: { file: 'q.yaml', line: 15 } },
      { ...idle, processingRate: 'unknown', location: { file: 'q.yaml', line: 2 } },
    );
    expect(compare({ base: [balanced], head: [head] }).inconclusiveQueues).toStrictEqual([
      {
        queueId: 'orders',
        reason: 'unknown-assignment',
        baseLocations: [
          { file: 'a.yaml', line: 5 },
          { file: 'b.yaml', line: 5 },
        ],
        headLocations: [
          { file: 'q.yaml', line: 2 },
          { file: 'q.yaml', line: 15 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps a one-unit deficit exact at the safe integer boundary', () => {
    const max = Number.MAX_SAFE_INTEGER;
    const head = queue('orders', partition('a', max, max - 1), partition('b', 0, 1));
    expect(compare({ base: [balanced], head: [head] }).findings).toMatchObject([
      { localDeficit: 1, aggregateSpareCapacity: 0 },
    ]);
  });

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, '3', null])(
    'rejects invalid rate %s',
    (value) => {
      for (const key of ['arrivalRate', 'processingRate']) {
        expect(() =>
          compare({ base: [balanced], head: [incomplete({ [key]: { value, unit } })] }),
        ).toThrow(/rate/i);
      }
    },
  );

  it('rejects malformed data even on an unmatched queue or an incomplete side', () => {
    const malformed = [
      null,
      { ...balanced, inventory: undefined },
      { ...balanced, partitions: {} },
      queue(' ', idle),
      queue('q'.repeat(257), idle),
      queue('q', null),
      queue('q', idle, { ...idle, id: ' b ' }),
      queue('q', { ...idle, id: '' }),
      queue('q', { ...idle, id: 'p'.repeat(257) }),
      incomplete({ processingRate: rate(1, ' ') }),
      incomplete({ processingRate: rate(1, 'x'.repeat(65)) }),
      incomplete({ arrivalRate: { value: 1 } }),
      incomplete({ location: { file: '' } }),
      incomplete({ location: { file: 'x'.repeat(1025) } }),
      incomplete({ location: { file: 'q', line: 0 } }),
      incomplete({ location: { file: 'q', line: 1.5 } }),
      incomplete({ extra: true }),
      { ...incomplete({ processingRate: rate(-1) }), inventory: 'partial' },
    ];
    for (const entry of malformed) {
      expect(() => compare({ base: [entry], head: [] })).toThrow(/invalid/i);
    }
    expect(() => compare({ base: [], head: [balanced, balanced] })).toThrow(/duplicate/i);
    expect(() => compare({ base: [], head: null })).toThrow(/invalid/i);
  });

  it('bounds each snapshot and partition inventory before comparison', () => {
    const partitions = Array.from({ length: 128 }, (_, i) => partition(String(i), 0, 0));
    const queues = Array.from({ length: 100 }, (_, i) => queue(String(i), idle));
    expect(() => compare({ base: queues, head: [queue('0', ...partitions)] })).not.toThrow();
    expect(() => compare({ base: [...queues, balanced], head: [] })).toThrow(/100/);
    expect(() => compare({ base: [], head: [queue('q', ...partitions, idle)] })).toThrow(/128/);
  });
});
