import { describe, expect, it } from 'vitest';
import { reviewQueueConsumerVisibilityRenewal } from '../src/queue-consumer-visibility-renewal.js';

const headSha = 'a'.repeat(40);
const baseRevision = 'queue-config@base01';
const headRevision = 'queue-config@head02';

const setting = (overrides: Record<string, unknown> = {}) => ({
  kind: 'enabled',
  firstDelay: { value: 8, unit: 'seconds' },
  interval: { value: 8, unit: 'seconds' },
  initialVisibility: { value: 10, unit: 'seconds' },
  renewedVisibility: { value: 10, unit: 'seconds' },
  deliveryAllowance: { value: 1, unit: 'seconds' },
  ...overrides,
});

const entry = (overrides: Record<string, unknown> = {}) => ({
  queue: { scope: 'billing', name: 'invoices' },
  consumer: { group: 'workers', name: 'invoice-handler' },
  revision: headRevision,
  location: { file: 'consumers.yaml', line: 14 },
  renewal: setting(),
  ...overrides,
});

const review = (before: unknown[], after: unknown[]) =>
  reviewQueueConsumerVisibilityRenewal({ headSha, before, after });

describe('offline queue consumer visibility renewal review', () => {
  it('accepts positive margins and exact equality is a nonpositive margin', () => {
    const safe = review([], [entry()]);
    expect(safe.observations).toEqual([]);

    const equal = review(
      [],
      [
        entry({
          renewal: setting({
            firstDelay: { value: 9, unit: 'seconds' },
          }),
        }),
      ],
    );
    expect(equal.observations).toMatchObject([
      {
        code: 'renewal-margin-nonpositive',
        phase: 'initial',
        margin: { exact: '0' },
        evidenceLevel: 'model_inferred',
        file: 'consumers.yaml',
        line: 14,
      },
    ]);
  });

  it('reports newly unsafe recurrence even when startup timing is safe', () => {
    const result = review(
      [
        entry({
          revision: baseRevision,
          renewal: setting({
            firstDelay: { value: 5, unit: 'seconds' },
            interval: { value: 5, unit: 'seconds' },
          }),
        }),
      ],
      [
        entry({
          renewal: setting({
            firstDelay: { value: 5, unit: 'seconds' },
            interval: { value: 9, unit: 'seconds' },
          }),
        }),
      ],
    );
    expect(result.observations).toMatchObject([
      {
        code: 'renewal-margin-nonpositive',
        phase: 'recurring',
        margin: { exact: '0' },
        inputs: { before: expect.anything(), after: expect.anything() },
      },
    ]);
  });

  it('keeps two consumer groups on the same queue distinct', () => {
    const result = review(
      [],
      [
        entry({
          consumer: { group: 'a', name: 'worker' },
          renewal: setting({
            firstDelay: { value: 9, unit: 'seconds' },
          }),
        }),
        entry({ consumer: { group: 'b', name: 'worker' } }),
      ],
    );
    expect(result.observations.map((item) => item.consumer.group)).toEqual(['a']);
  });

  it('distinguishes disabled renewal and unknown timing', () => {
    const result = review(
      [],
      [
        entry({ consumer: { group: 'a', name: 'disabled' }, renewal: { kind: 'disabled' } }),
        entry({ consumer: { group: 'b', name: 'unknown' }, renewal: { kind: 'unknown' } }),
      ],
    );
    expect(result.observations.map((item) => [item.consumer.name, item.code])).toEqual([
      ['disabled', 'renewal-disabled'],
      ['unknown', 'observation-missing'],
    ]);
  });

  it('rejects inconsistent units and handles overflow in margin arithmetic exactly', () => {
    expect(() =>
      review(
        [],
        [
          entry({
            renewal: setting({
              interval: { value: 1, unit: 'milliseconds' },
            }),
          }),
        ],
      ),
    ).toThrow(/inconsistent units/);

    const result = review(
      [],
      [
        entry({
          renewal: setting({
            firstDelay: { value: Number.MAX_SAFE_INTEGER, unit: 'seconds' },
            initialVisibility: { value: 0, unit: 'seconds' },
            deliveryAllowance: { value: Number.MAX_SAFE_INTEGER, unit: 'seconds' },
          }),
        }),
      ],
    );
    expect(result.observations[0]).toMatchObject({
      phase: 'initial',
      margin: { exact: '-18014398509481982' },
    });
  });

  it('reports missing entries and validates revisions and malformed values', () => {
    expect(review([entry({ revision: baseRevision })], []).observations[0]).toMatchObject({
      code: 'observation-missing',
    });
    expect(() =>
      review(
        [],
        [
          entry({ revision: 'another' }),
          entry({
            consumer: { group: 'other', name: 'worker' },
            revision: 'another-head',
          }),
        ],
      ),
    ).toThrow(/mixed revisions/);
    expect(() =>
      review([], [entry({ renewal: setting({ firstDelay: { value: -1, unit: 'seconds' } }) })]),
    ).toThrow();
  });
});
