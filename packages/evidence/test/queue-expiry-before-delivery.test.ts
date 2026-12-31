import { describe, expect, it } from 'vitest';
import { reviewQueueExpiryBeforeDelivery } from '../src/queue-expiry-before-delivery.js';

const headSha = 'b'.repeat(40);
const revision = 'queue-config@head01';

const supportedSemantics = {
  retentionStartsAt: 'enqueue',
  onExpiry: 'prevents-delivery',
} as const;

interface EntryOverrides {
  queue?: { scope: string; name: string };
  revision?: string;
  semantics?: unknown;
  retention?: unknown;
  deliveryDelay?: unknown;
}

const entry = (overrides: EntryOverrides = {}) => ({
  queue: overrides.queue ?? { scope: 'billing', name: 'invoices' },
  revision: overrides.revision ?? revision,
  semantics: 'semantics' in overrides ? overrides.semantics : supportedSemantics,
  retention:
    'retention' in overrides
      ? overrides.retention
      : {
          kind: 'finite',
          duration: { value: 60, unit: 's' },
          location: { file: 'queues.yaml', line: 12 },
        },
  deliveryDelay:
    'deliveryDelay' in overrides
      ? overrides.deliveryDelay
      : {
          kind: 'finite',
          duration: { value: 30, unit: 's' },
          location: { file: 'producers.yaml', line: 27 },
        },
});

const review = (queues: unknown[]) => reviewQueueExpiryBeforeDelivery({ headSha, queues });

describe('offline queue expiry-before-delivery review', () => {
  it('reports positive remaining window when delivery delay is shorter than retention', () => {
    const result = review([entry()]);

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'window-positive',
      queue: { scope: 'billing', name: 'invoices' },
      revision,
      headSha,
      evidenceLevel: 'model_inferred',
      locations: {
        retention: { file: 'queues.yaml', line: 12 },
        deliveryDelay: { file: 'producers.yaml', line: 27 },
      },
      semantics: supportedSemantics,
      normalizedRetention: {
        kind: 'finite',
        nanoseconds: 60_000_000_000,
        exactNanoseconds: '60000000000',
      },
      normalizedDeliveryDelay: {
        kind: 'finite',
        nanoseconds: 30_000_000_000,
        exactNanoseconds: '30000000000',
      },
      remainingWindow: {
        kind: 'positive',
        nanoseconds: 30_000_000_000,
        exactNanoseconds: '30000000000',
      },
    });
  });

  it('reports exhausted window when delivery delay equals retention', () => {
    const result = review([
      entry({
        retention: {
          kind: 'finite',
          duration: { value: 1, unit: 'm' },
          location: { file: 'queues.yaml', line: 10 },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: 60, unit: 's' },
          location: { file: 'producers.yaml', line: 20 },
        },
      }),
    ]);

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'window-exhausted',
      evidenceLevel: 'model_inferred',
      locations: {
        retention: { file: 'queues.yaml', line: 10 },
        deliveryDelay: { file: 'producers.yaml', line: 20 },
      },
      remainingWindow: {
        kind: 'exhausted',
        excessNanoseconds: 0,
        exactExcessNanoseconds: '0',
      },
    });
  });

  it('reports exhausted window with positive excess when delivery delay exceeds retention', () => {
    const result = review([
      entry({
        retention: {
          kind: 'finite',
          duration: { value: 30, unit: 's' },
          location: { file: 'queues.yaml', line: 5 },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: 45, unit: 's' },
          location: { file: 'producers.yaml', line: 9 },
        },
      }),
    ]);

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'window-exhausted',
      remainingWindow: {
        kind: 'exhausted',
        excessNanoseconds: 15_000_000_000,
        exactExcessNanoseconds: '15000000000',
      },
    });
  });

  it('normalizes comparable time units exactly across ns, us, ms, s, m, h, and d', () => {
    const result = review([
      entry({
        queue: { scope: 's1', name: 'hours-vs-ms' },
        retention: {
          kind: 'finite',
          duration: { value: 1, unit: 'h' },
          location: { file: 'r1.yaml' },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: 3_600_000, unit: 'ms' },
          location: { file: 'd1.yaml' },
        },
      }),
      entry({
        queue: { scope: 's2', name: 'days-vs-hours' },
        retention: {
          kind: 'finite',
          duration: { value: 2, unit: 'd' },
          location: { file: 'r2.yaml' },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: 48, unit: 'h' },
          location: { file: 'd2.yaml' },
        },
      }),
      entry({
        queue: { scope: 's3', name: 'us-vs-ns' },
        retention: {
          kind: 'finite',
          duration: { value: 1, unit: 'us' },
          location: { file: 'r3.yaml' },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: 999, unit: 'ns' },
          location: { file: 'd3.yaml' },
        },
      }),
    ]);

    expect(
      result.observations.map((item) => [item.queue.name, item.code, item.remainingWindow]),
    ).toEqual([
      [
        'hours-vs-ms',
        'window-exhausted',
        { kind: 'exhausted', excessNanoseconds: 0, exactExcessNanoseconds: '0' },
      ],
      [
        'days-vs-hours',
        'window-exhausted',
        { kind: 'exhausted', excessNanoseconds: 0, exactExcessNanoseconds: '0' },
      ],
      ['us-vs-ns', 'window-positive', { kind: 'positive', nanoseconds: 1, exactNanoseconds: '1' }],
    ]);
  });

  it('handles zero delay with positive and zero retention separately', () => {
    const result = review([
      entry({
        queue: { scope: 'billing', name: 'positive-retention' },
        retention: {
          kind: 'finite',
          duration: { value: 10, unit: 's' },
          location: { file: 'queues.yaml', line: 1 },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: 0, unit: 'ms' },
          location: { file: 'producers.yaml', line: 2 },
        },
      }),
      entry({
        queue: { scope: 'billing', name: 'zero-retention' },
        retention: {
          kind: 'finite',
          duration: { value: 0, unit: 's' },
          location: { file: 'queues.yaml', line: 3 },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: 0, unit: 'ns' },
          location: { file: 'producers.yaml', line: 4 },
        },
      }),
    ]);

    expect(
      result.observations.map((item) => [item.queue.name, item.code, item.remainingWindow]),
    ).toEqual([
      [
        'positive-retention',
        'window-positive',
        { kind: 'positive', nanoseconds: 10_000_000_000, exactNanoseconds: '10000000000' },
      ],
      [
        'zero-retention',
        'window-exhausted',
        { kind: 'exhausted', excessNanoseconds: 0, exactExcessNanoseconds: '0' },
      ],
    ]);
  });

  it('handles nanosecond arithmetic overflow exactly using BigInt', () => {
    const result = review([
      entry({
        queue: { scope: 'archive', name: 'overflow-positive' },
        retention: {
          kind: 'finite',
          duration: { value: 300, unit: 'd' },
          location: { file: 'queues.yaml', line: 10 },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: 150, unit: 'd' },
          location: { file: 'producers.yaml', line: 11 },
        },
      }),
      entry({
        queue: { scope: 'archive', name: 'overflow-exhausted' },
        retention: {
          kind: 'finite',
          duration: { value: 200, unit: 'd' },
          location: { file: 'queues.yaml', line: 12 },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: 350, unit: 'd' },
          location: { file: 'producers.yaml', line: 13 },
        },
      }),
      entry({
        queue: { scope: 'archive', name: 'overflow-equal' },
        retention: {
          kind: 'finite',
          duration: { value: Number.MAX_SAFE_INTEGER, unit: 'd' },
          location: { file: 'queues.yaml', line: 14 },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: Number.MAX_SAFE_INTEGER, unit: 'd' },
          location: { file: 'producers.yaml', line: 15 },
        },
      }),
    ]);

    expect(
      result.observations.map((item) => [
        item.queue.name,
        item.code,
        item.normalizedRetention?.kind,
        item.remainingWindow,
      ]),
    ).toEqual([
      [
        'overflow-equal',
        'window-exhausted',
        'overflow',
        { kind: 'exhausted', excessNanoseconds: 0, exactExcessNanoseconds: '0' },
      ],
      [
        'overflow-exhausted',
        'window-exhausted',
        'overflow',
        { kind: 'exhausted-overflow', exactExcessNanoseconds: '12960000000000000' },
      ],
      [
        'overflow-positive',
        'window-positive',
        'overflow',
        { kind: 'positive-overflow', exactNanoseconds: '12960000000000000' },
      ],
    ]);
  });

  it('keeps same-name queues in different scopes distinct and sorted', () => {
    const result = review([
      entry({
        queue: { scope: 'region-b', name: 'jobs' },
        retention: {
          kind: 'finite',
          duration: { value: 10, unit: 's' },
          location: { file: 'b.yaml', line: 1 },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: 20, unit: 's' },
          location: { file: 'b-delay.yaml', line: 2 },
        },
      }),
      entry({
        queue: { scope: 'region-a', name: 'jobs' },
        retention: {
          kind: 'finite',
          duration: { value: 30, unit: 's' },
          location: { file: 'a.yaml', line: 3 },
        },
        deliveryDelay: {
          kind: 'finite',
          duration: { value: 10, unit: 's' },
          location: { file: 'a-delay.yaml', line: 4 },
        },
      }),
    ]);

    expect(
      result.observations.map((item) => ({
        scope: item.queue.scope,
        name: item.queue.name,
        code: item.code,
        revision: item.revision,
        locations: item.locations,
      })),
    ).toEqual([
      {
        scope: 'region-a',
        name: 'jobs',
        code: 'window-positive',
        revision,
        locations: {
          retention: { file: 'a.yaml', line: 3 },
          deliveryDelay: { file: 'a-delay.yaml', line: 4 },
        },
      },
      {
        scope: 'region-b',
        name: 'jobs',
        code: 'window-exhausted',
        revision,
        locations: {
          retention: { file: 'b.yaml', line: 1 },
          deliveryDelay: { file: 'b-delay.yaml', line: 2 },
        },
      },
    ]);
  });

  it('marks unsupported expiry semantics, unbounded retention, unknown duration, and incomplete settings distinctly', () => {
    const result = review([
      entry({
        queue: { scope: 's', name: 'first-delivery-start' },
        semantics: { retentionStartsAt: 'first-delivery', onExpiry: 'prevents-delivery' },
      }),
      entry({
        queue: { scope: 's', name: 'dead-letter-expiry' },
        semantics: { retentionStartsAt: 'enqueue', onExpiry: 'dead-letter' },
      }),
      entry({
        queue: { scope: 's', name: 'unknown-semantics' },
        semantics: { retentionStartsAt: 'unknown', onExpiry: 'unknown' },
      }),
      entry({
        queue: { scope: 's', name: 'unbounded' },
        retention: { kind: 'unbounded', location: { file: 'queues.yaml', line: 8 } },
      }),
      entry({
        queue: { scope: 's', name: 'unknown-retention' },
        retention: { kind: 'unknown', location: { file: 'queues.yaml', line: 9 } },
      }),
      entry({
        queue: { scope: 's', name: 'unknown-delay' },
        deliveryDelay: { kind: 'unknown' },
      }),
      entry({
        queue: { scope: 's', name: 'missing-semantics' },
        semantics: undefined,
      }),
      entry({
        queue: { scope: 's', name: 'missing-retention' },
        retention: undefined,
      }),
      entry({
        queue: { scope: 's', name: 'missing-delay' },
        deliveryDelay: undefined,
      }),
    ]);

    expect(
      result.observations.map((item) => [item.queue.name, item.code, item.remainingWindow.kind]),
    ).toEqual([
      ['dead-letter-expiry', 'unsupported-expiry-semantics', 'unknown'],
      ['first-delivery-start', 'unsupported-expiry-semantics', 'unknown'],
      ['missing-delay', 'incomplete-settings', 'unknown'],
      ['missing-retention', 'incomplete-settings', 'unknown'],
      ['missing-semantics', 'incomplete-settings', 'unknown'],
      ['unbounded', 'unbounded-retention', 'unbounded'],
      ['unknown-delay', 'unknown-duration', 'unknown'],
      ['unknown-retention', 'unknown-duration', 'unknown'],
      ['unknown-semantics', 'unsupported-expiry-semantics', 'unknown'],
    ]);
  });

  it('rejects duplicate identities, mixed revisions, unsupported units, and malformed inputs', () => {
    expect(() => review([entry(), entry()])).toThrow(/Duplicate/);

    expect(() =>
      review([
        entry({ queue: { scope: 'a', name: 'q1' }, revision: 'rev-1' }),
        entry({ queue: { scope: 'a', name: 'q2' }, revision: 'rev-2' }),
      ]),
    ).toThrow(/mixed revisions/);

    expect(() => reviewQueueExpiryBeforeDelivery({ headSha: 'not-a-sha', queues: [] })).toThrow();

    expect(() =>
      review([
        entry({
          retention: {
            kind: 'finite',
            duration: { value: 5, unit: 'weeks' },
            location: { file: 'q.yaml' },
          },
        }),
      ]),
    ).toThrow(/unit/);

    expect(() =>
      review([
        entry({
          deliveryDelay: {
            kind: 'finite',
            duration: { value: -1, unit: 's' },
            location: { file: 'd.yaml' },
          },
        }),
      ]),
    ).toThrow(/non-negative safe integer/);

    expect(() =>
      review([
        entry({
          retention: {
            kind: 'finite',
            duration: { value: 1.5, unit: 's' },
            location: { file: 'q.yaml' },
          },
        }),
      ]),
    ).toThrow(/non-negative safe integer/);

    expect(() =>
      review([
        entry({
          retention: {
            kind: 'finite',
            duration: { value: 1, unit: 's' },
            location: { file: 'q.yaml', line: 0 },
          },
        }),
      ]),
    ).toThrow(/positive safe integer/);

    expect(() => reviewQueueExpiryBeforeDelivery({ headSha, queues: [], extra: true })).toThrow(
      /only headSha and queues/,
    );

    expect(() => review([entry({ queue: { scope: '   ', name: 'invoices' } })])).toThrow(
      /non-empty string/,
    );
  });
});
