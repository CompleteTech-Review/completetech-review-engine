import { describe, expect, it } from 'vitest';
import { reviewQueueConsumerPrefetch } from '../src/queue-consumer-prefetch.js';

const headSha = 'a'.repeat(40);
const baseRevision = 'queue-config@base01';
const headRevision = 'queue-config@head02';

interface EntryOverrides {
  queue?: { scope: string; name: string };
  consumer?: { group: string; name: string };
  replica?: string;
  revision?: string;
  location?: { file: string; line?: number };
  prefetch?: unknown;
  concurrency?: unknown;
  replicas?: unknown;
}

const entry = (overrides: EntryOverrides = {}) => ({
  queue: overrides.queue ?? { scope: 'billing', name: 'invoices' },
  consumer: overrides.consumer ?? { group: 'workers', name: 'invoice-handler' },
  replica: overrides.replica ?? 'worker-pool-a',
  revision: overrides.revision ?? headRevision,
  location: overrides.location ?? { file: 'consumers.yaml', line: 14 },
  prefetch: overrides.prefetch ?? {
    kind: 'finite',
    value: 10,
    unit: 'messages',
    semantics: 'per-consumer',
  },
  concurrency: overrides.concurrency ?? { kind: 'finite', value: 2 },
  replicas: overrides.replicas ?? { kind: 'finite', value: 1 },
});

const limit = (
  value: number,
  overrides: {
    queue?: { scope: string; name: string };
    consumer?: { group: string; name: string };
    replica?: string;
    revision?: string;
    unit?: string;
    location?: { file: string; line?: number };
  } = {},
) => ({
  queue: overrides.queue ?? { scope: 'billing', name: 'invoices' },
  consumer: overrides.consumer ?? { group: 'workers', name: 'invoice-handler' },
  replica: overrides.replica ?? 'worker-pool-a',
  revision: overrides.revision ?? headRevision,
  location: overrides.location ?? { file: 'limits.json', line: 5 },
  maximum: { value, unit: overrides.unit ?? 'messages' },
});

const review = (before: unknown[], after: unknown[], limits: unknown[]) =>
  reviewQueueConsumerPrefetch({ headSha, before, after, limits });

describe('offline queue consumer prefetch review', () => {
  it('accepts derived maximum equal to the declared in-flight capacity', () => {
    const result = review(
      [
        entry({
          revision: baseRevision,
          prefetch: { kind: 'finite', value: 5, unit: 'messages', semantics: 'per-consumer' },
        }),
      ],
      [
        entry({
          prefetch: { kind: 'finite', value: 10, unit: 'messages', semantics: 'per-consumer' },
          concurrency: { kind: 'finite', value: 2 },
          replicas: { kind: 'finite', value: 2 },
        }),
      ],
      [limit(40)],
    );
    expect(result.observations).toEqual([]);
  });

  it('flags a newly exceeded capacity with inputs, derived maximum, and model_inferred evidence', () => {
    const beforeEntry = entry({
      revision: baseRevision,
      location: { file: 'consumers.yaml', line: 10 },
      prefetch: { kind: 'finite', value: 10, unit: 'messages', semantics: 'per-consumer' },
      concurrency: { kind: 'finite', value: 2 },
      replicas: { kind: 'finite', value: 2 },
    });
    const afterEntry = entry({
      location: { file: 'consumers.yaml', line: 14 },
      prefetch: { kind: 'finite', value: 11, unit: 'messages', semantics: 'per-consumer' },
      concurrency: { kind: 'finite', value: 2 },
      replicas: { kind: 'finite', value: 2 },
    });
    const capacityLimit = limit(40);
    const result = review([beforeEntry], [afterEntry], [capacityLimit]);

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'capacity-newly-exceeded',
      queue: { scope: 'billing', name: 'invoices' },
      consumer: { group: 'workers', name: 'invoice-handler' },
      replica: 'worker-pool-a',
      headSha,
      revision: headRevision,
      file: 'consumers.yaml',
      line: 14,
      evidenceLevel: 'model_inferred',
      beforeDerivedMaximum: { kind: 'finite', value: 40 },
      derivedMaximum: { kind: 'finite', value: 44 },
      inputs: {
        before: {
          prefetch: beforeEntry.prefetch,
          concurrency: beforeEntry.concurrency,
          replicas: beforeEntry.replicas,
        },
        after: {
          prefetch: afterEntry.prefetch,
          concurrency: afterEntry.concurrency,
          replicas: afterEntry.replicas,
        },
        limit: { maximum: capacityLimit.maximum },
      },
    });
  });

  it('flags more replicas with unchanged prefetch when capacity is newly exceeded', () => {
    const result = review(
      [
        entry({
          revision: baseRevision,
          prefetch: { kind: 'finite', value: 10, unit: 'messages', semantics: 'per-consumer' },
          concurrency: { kind: 'finite', value: 2 },
          replicas: { kind: 'finite', value: 2 },
        }),
      ],
      [
        entry({
          prefetch: { kind: 'finite', value: 10, unit: 'messages', semantics: 'per-consumer' },
          concurrency: { kind: 'finite', value: 2 },
          replicas: { kind: 'finite', value: 3 },
        }),
      ],
      [limit(40)],
    );

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'capacity-newly-exceeded',
      beforeDerivedMaximum: { kind: 'finite', value: 40 },
      derivedMaximum: { kind: 'finite', value: 60 },
      evidenceLevel: 'model_inferred',
    });
  });

  it('distinguishes already-exceeded capacity from newly exceeded capacity', () => {
    const result = review(
      [
        entry({
          revision: baseRevision,
          prefetch: { kind: 'finite', value: 25, unit: 'messages', semantics: 'per-consumer' },
          concurrency: { kind: 'finite', value: 2 },
          replicas: { kind: 'finite', value: 1 },
        }),
      ],
      [
        entry({
          prefetch: { kind: 'finite', value: 30, unit: 'messages', semantics: 'per-consumer' },
          concurrency: { kind: 'finite', value: 2 },
          replicas: { kind: 'finite', value: 1 },
        }),
      ],
      [limit(40)],
    );

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'capacity-already-exceeded',
      beforeDerivedMaximum: { kind: 'finite', value: 50 },
      derivedMaximum: { kind: 'finite', value: 60 },
      evidenceLevel: 'model_inferred',
    });
  });

  it('handles multiplication overflow without precision loss using exact integer math', () => {
    const result = review(
      [
        entry({
          revision: baseRevision,
          prefetch: { kind: 'finite', value: 10, unit: 'messages', semantics: 'per-consumer' },
          concurrency: { kind: 'finite', value: 1 },
          replicas: { kind: 'finite', value: 1 },
        }),
      ],
      [
        entry({
          prefetch: {
            kind: 'finite',
            value: 1_000_000_000,
            unit: 'messages',
            semantics: 'per-consumer',
          },
          concurrency: { kind: 'finite', value: 1_000_000 },
          replicas: { kind: 'finite', value: 10 },
        }),
      ],
      [limit(1_000)],
    );

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'capacity-newly-exceeded',
      beforeDerivedMaximum: { kind: 'finite', value: 10 },
      derivedMaximum: { kind: 'overflow', exact: '10000000000000000' },
      evidenceLevel: 'model_inferred',
    });
  });

  it('keeps multiple consumer groups and queue scopes distinct', () => {
    const result = review(
      [
        entry({
          revision: baseRevision,
          consumer: { group: 'billing-a', name: 'worker' },
          prefetch: { kind: 'finite', value: 5, unit: 'messages', semantics: 'per-consumer' },
        }),
        entry({
          revision: baseRevision,
          consumer: { group: 'billing-b', name: 'worker' },
          prefetch: { kind: 'finite', value: 5, unit: 'messages', semantics: 'per-consumer' },
        }),
        entry({
          revision: baseRevision,
          queue: { scope: 'analytics', name: 'invoices' },
          consumer: { group: 'billing-a', name: 'worker' },
          prefetch: { kind: 'finite', value: 5, unit: 'messages', semantics: 'per-consumer' },
        }),
      ],
      [
        entry({
          consumer: { group: 'billing-a', name: 'worker' },
          prefetch: { kind: 'finite', value: 5, unit: 'messages', semantics: 'per-consumer' },
        }),
        entry({
          consumer: { group: 'billing-b', name: 'worker' },
          prefetch: { kind: 'finite', value: 12, unit: 'messages', semantics: 'per-consumer' },
        }),
        entry({
          queue: { scope: 'analytics', name: 'invoices' },
          consumer: { group: 'billing-a', name: 'worker' },
          prefetch: { kind: 'finite', value: 15, unit: 'messages', semantics: 'per-consumer' },
        }),
      ],
      [
        limit(20, { consumer: { group: 'billing-a', name: 'worker' } }),
        limit(20, { consumer: { group: 'billing-b', name: 'worker' } }),
        limit(20, {
          queue: { scope: 'analytics', name: 'invoices' },
          consumer: { group: 'billing-a', name: 'worker' },
        }),
      ],
    );

    expect(
      result.observations.map((item) => [item.queue.scope, item.consumer.group, item.code]),
    ).toEqual([
      ['analytics', 'billing-a', 'capacity-newly-exceeded'],
      ['billing', 'billing-b', 'capacity-newly-exceeded'],
    ]);
  });

  it('preserves the difference between unlimited and unknown prefetch', () => {
    const result = review(
      [],
      [
        entry({
          consumer: { group: 'g1', name: 'unlimited-worker' },
          prefetch: { kind: 'unlimited', semantics: 'per-consumer' },
        }),
        entry({
          consumer: { group: 'g2', name: 'unknown-worker' },
          prefetch: { kind: 'unknown' },
        }),
      ],
      [
        limit(20, { consumer: { group: 'g1', name: 'unlimited-worker' } }),
        limit(20, { consumer: { group: 'g2', name: 'unknown-worker' } }),
      ],
    );

    expect(
      result.observations.map((item) => ({
        name: item.consumer.name,
        code: item.code,
        derivedMaximum: item.derivedMaximum,
      })),
    ).toEqual([
      {
        name: 'unlimited-worker',
        code: 'unlimited-prefetch',
        derivedMaximum: { kind: 'unlimited' },
      },
      {
        name: 'unknown-worker',
        code: 'observation-missing',
        derivedMaximum: { kind: 'unknown' },
      },
    ]);
  });

  it('does not infer broker defaults when prefetch semantics are not per-consumer', () => {
    const result = review(
      [
        entry({
          revision: baseRevision,
          prefetch: { kind: 'finite', value: 5, unit: 'messages', semantics: 'per-consumer' },
        }),
      ],
      [
        entry({
          prefetch: { kind: 'finite', value: 500, unit: 'messages', semantics: 'per-connection' },
        }),
      ],
      [limit(20)],
    );

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      code: 'non-comparable-semantics',
      derivedMaximum: { kind: 'unknown' },
      evidenceLevel: 'model_inferred',
    });
  });

  it('reports incomplete topology when concurrency or replicas are unknown', () => {
    const result = review(
      [],
      [
        entry({
          consumer: { group: 'g1', name: 'no-concurrency' },
          concurrency: { kind: 'unknown' },
        }),
        entry({
          consumer: { group: 'g2', name: 'no-replicas' },
          replicas: { kind: 'unknown' },
        }),
      ],
      [
        limit(20, { consumer: { group: 'g1', name: 'no-concurrency' } }),
        limit(20, { consumer: { group: 'g2', name: 'no-replicas' } }),
      ],
    );

    expect(result.observations.map((item) => [item.consumer.name, item.code])).toEqual([
      ['no-concurrency', 'incomplete-topology'],
      ['no-replicas', 'incomplete-topology'],
    ]);
    expect(result.observations.every((item) => item.derivedMaximum.kind === 'unknown')).toBe(true);
  });

  it('reports missing consumer entries and missing limits as observation-missing', () => {
    expect(review([], [], [limit(10)]).observations[0]).toMatchObject({
      code: 'observation-missing',
      file: 'limits.json',
      derivedMaximum: { kind: 'unknown' },
    });
    expect(review([], [entry()], []).observations[0]).toMatchObject({
      code: 'observation-missing',
      file: 'consumers.yaml',
      derivedMaximum: { kind: 'finite', value: 20 },
    });
  });

  it('does not claim newly exceeded when baseline is missing or not comparable', () => {
    const result = review(
      [
        entry({
          revision: baseRevision,
          consumer: { group: 'g1', name: 'unlimited-base' },
          prefetch: { kind: 'unlimited', semantics: 'per-consumer' },
        }),
      ],
      [
        entry({
          consumer: { group: 'g1', name: 'unlimited-base' },
          prefetch: { kind: 'finite', value: 25, unit: 'messages', semantics: 'per-consumer' },
        }),
        entry({
          consumer: { group: 'g2', name: 'no-base' },
          prefetch: { kind: 'finite', value: 25, unit: 'messages', semantics: 'per-consumer' },
        }),
      ],
      [
        limit(20, { consumer: { group: 'g1', name: 'unlimited-base' } }),
        limit(20, { consumer: { group: 'g2', name: 'no-base' } }),
      ],
    );

    expect(
      result.observations.map((item) => [
        item.consumer.name,
        item.code,
        item.beforeDerivedMaximum?.kind,
        item.derivedMaximum,
      ]),
    ).toEqual([
      [
        'unlimited-base',
        'capacity-exceeded-unverified',
        'unlimited',
        { kind: 'finite', value: 50 },
      ],
      ['no-base', 'capacity-exceeded-unverified', undefined, { kind: 'finite', value: 50 }],
    ]);
  });

  it('rejects inconsistent units, duplicate identities, mixed revisions, and malformed inputs', () => {
    expect(() =>
      review(
        [],
        [
          entry({
            prefetch: { kind: 'finite', value: 2, unit: 'bytes', semantics: 'per-consumer' },
          }),
        ],
        [limit(10, { unit: 'messages' })],
      ),
    ).toThrow(/inconsistent units/);

    expect(() => review([], [entry(), entry()], [])).toThrow(/Duplicate/);

    expect(() =>
      review([], [entry({ revision: 'rev-a' })], [limit(10, { revision: 'rev-b' })]),
    ).toThrow(/mixed revisions/);

    expect(() =>
      review(
        [entry({ revision: 'base-a' }), entry({ revision: 'base-b', replica: 'worker-pool-b' })],
        [],
        [],
      ),
    ).toThrow(/mixed revisions/);

    expect(() =>
      reviewQueueConsumerPrefetch({ headSha: 'not-a-sha', before: [], after: [], limits: [] }),
    ).toThrow();

    expect(() =>
      review(
        [],
        [
          entry({
            prefetch: { kind: 'finite', value: -1, unit: 'messages', semantics: 'per-consumer' },
          }),
        ],
        [limit(10)],
      ),
    ).toThrow();

    expect(() =>
      review([], [entry({ concurrency: { kind: 'finite', value: 1.5 } })], [limit(10)]),
    ).toThrow();

    expect(() => review([], [], [limit(Number.MAX_SAFE_INTEGER + 1)])).toThrow();
  });
});
