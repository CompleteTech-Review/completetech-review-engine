import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_VARIANT_DISPATCH_VERSION,
  compareLogConsumerVariantDispatch,
  type LogConsumerVariantDispatchConsumer,
  type LogConsumerVariantDispatchInventory,
} from '../src/log-consumer-variant-dispatch.js';

const field = (
  name: string,
  type: 'string' | 'number' | 'boolean' = 'string',
  required = true,
  nullable = false,
) => ({ name, type, required, nullable });

const inventory = (
  version: string,
  events: LogConsumerVariantDispatchInventory['contract']['events'],
  bindings: LogConsumerVariantDispatchInventory['bindings'],
  complete = true,
): LogConsumerVariantDispatchInventory => ({
  complete,
  contract: { version, events },
  bindings,
});

const baseConsumer: LogConsumerVariantDispatchConsumer = {
  id: 'audit_sink',
  schemaVersion: 'consumer-4',
  decoders: [
    { id: 'charge_decoder', requiredFields: ['amount', 'currency'] },
    { id: 'refund_decoder', requiredFields: ['reason', 'refund_id'] },
    { id: 'fallback_decoder', requiredFields: ['kind'] },
  ],
  dispatches: [
    {
      event: 'billing',
      discriminatorField: 'kind',
      cases: [
        { literal: 'charge', decoderId: 'charge_decoder' },
        { literal: 'refund', decoderId: 'refund_decoder' },
      ],
      fallbackDecoderId: 'fallback_decoder',
    },
  ],
};

describe('log consumer variant dispatch', () => {
  it('detects two variants exchanging payload shapes even when union of fields and literals stays constant', () => {
    const before = inventory(
      '1.0.0',
      [
        {
          name: 'billing',
          variants: [
            {
              id: 'variant_charge',
              fields: [field('kind'), field('amount', 'number'), field('currency')],
            },
            {
              id: 'variant_refund',
              fields: [field('kind'), field('reason'), field('refund_id')],
            },
          ],
        },
      ],
      [
        {
          event: 'billing',
          variantId: 'variant_charge',
          discriminatorField: 'kind',
          literal: 'charge',
        },
        {
          event: 'billing',
          variantId: 'variant_refund',
          discriminatorField: 'kind',
          literal: 'refund',
        },
      ],
    );
    const after = inventory(
      '2.0.0',
      [
        {
          name: 'billing',
          variants: [
            {
              id: 'variant_charge',
              fields: [field('kind'), field('reason'), field('refund_id')],
            },
            {
              id: 'variant_refund',
              fields: [field('kind'), field('amount', 'number'), field('currency')],
            },
          ],
        },
      ],
      [
        {
          event: 'billing',
          variantId: 'variant_charge',
          discriminatorField: 'kind',
          literal: 'charge',
        },
        {
          event: 'billing',
          variantId: 'variant_refund',
          discriminatorField: 'kind',
          literal: 'refund',
        },
      ],
    );

    const result = compareLogConsumerVariantDispatch({ before, after, consumers: [baseConsumer] });

    expect(result.validatorVersion).toBe(LOG_CONSUMER_VARIANT_DISPATCH_VERSION);
    expect(result.beforeVersion).toBe('1.0.0');
    expect(result.afterVersion).toBe('2.0.0');
    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toHaveLength(2);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'missing-required-fields',
      consumerId: 'audit_sink',
      schemaVersion: 'consumer-4',
      event: 'billing',
      discriminatorField: 'kind',
      decoderId: 'charge_decoder',
      route: 'case',
      literalType: 'string',
      variantId: 'variant_charge',
      missingFields: ['amount', 'currency'],
      state: 'newly-incompatible',
    });
    expect(result.diagnostics[1]).toMatchObject({
      code: 'missing-required-fields',
      consumerId: 'audit_sink',
      schemaVersion: 'consumer-4',
      event: 'billing',
      discriminatorField: 'kind',
      decoderId: 'refund_decoder',
      route: 'case',
      literalType: 'string',
      variantId: 'variant_refund',
      missingFields: ['reason', 'refund_id'],
      state: 'newly-incompatible',
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('"charge"');
    expect(serialized).not.toContain('"refund"');
    expect(result.diagnostics.every((diagnostic) => !('literal' in diagnostic))).toBe(true);
  });

  it('accepts a compatible superset without emitting diagnostics', () => {
    const before = inventory(
      '1.0.0',
      [
        {
          name: 'billing',
          variants: [
            {
              id: 'variant_charge',
              fields: [field('kind'), field('amount', 'number'), field('currency')],
            },
          ],
        },
      ],
      [
        {
          event: 'billing',
          variantId: 'variant_charge',
          discriminatorField: 'kind',
          literal: 'charge',
        },
      ],
    );
    const after = inventory(
      '2.0.0',
      [
        {
          name: 'billing',
          variants: [
            {
              id: 'variant_charge',
              fields: [
                field('kind'),
                field('amount', 'number'),
                field('currency'),
                field('tenant_id'),
                field('note', 'string', false, true),
              ],
            },
          ],
        },
      ],
      [
        {
          event: 'billing',
          variantId: 'variant_charge',
          discriminatorField: 'kind',
          literal: 'charge',
        },
      ],
    );

    expect(compareLogConsumerVariantDispatch({ before, after, consumers: [baseConsumer] })).toEqual(
      {
        validatorVersion: LOG_CONSUMER_VARIANT_DISPATCH_VERSION,
        beforeVersion: '1.0.0',
        afterVersion: '2.0.0',
        status: 'complete',
        evidenceCeiling: 'static_tool',
        diagnostics: [],
      },
    );
  });

  it('classifies an already-missing or nullable/optional field as an existing mismatch', () => {
    const before = inventory(
      '1.0.0',
      [
        {
          name: 'billing',
          variants: [
            {
              id: 'variant_charge',
              fields: [
                field('kind'),
                field('amount', 'number', false),
                field('currency', 'string', true, true),
              ],
            },
          ],
        },
      ],
      [
        {
          event: 'billing',
          variantId: 'variant_charge',
          discriminatorField: 'kind',
          literal: 'charge',
        },
      ],
    );

    const result = compareLogConsumerVariantDispatch({
      before,
      after: before,
      consumers: [baseConsumer],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'missing-required-fields',
        decoderId: 'charge_decoder',
        route: 'case',
        variantId: 'variant_charge',
        missingFields: ['amount', 'currency'],
        state: 'existing-mismatch',
      }),
    ]);
  });

  it('reports ambiguous discriminator ownership and marks the result inconclusive', () => {
    const secretLiteral = 'tenant_secret_route_token';
    const before = inventory(
      '1.0.0',
      [
        {
          name: 'billing',
          variants: [
            { id: 'v1', fields: [field('kind'), field('amount', 'number'), field('currency')] },
            { id: 'v2', fields: [field('kind'), field('amount', 'number')] },
          ],
        },
      ],
      [{ event: 'billing', variantId: 'v1', discriminatorField: 'kind', literal: secretLiteral }],
    );
    const after = inventory('2.0.0', before.contract.events, [
      { event: 'billing', variantId: 'v2', discriminatorField: 'kind', literal: secretLiteral },
      { event: 'billing', variantId: 'v1', discriminatorField: 'kind', literal: secretLiteral },
    ]);
    const consumer: LogConsumerVariantDispatchConsumer = {
      id: 'audit_sink',
      schemaVersion: 'v2',
      decoders: [{ id: 'd1', requiredFields: ['amount', 'currency'] }],
      dispatches: [
        {
          event: 'billing',
          discriminatorField: 'kind',
          cases: [{ literal: secretLiteral, decoderId: 'd1' }],
        },
      ],
    };

    const result = compareLogConsumerVariantDispatch({ before, after, consumers: [consumer] });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'ambiguous-discriminator',
        consumerId: 'audit_sink',
        schemaVersion: 'v2',
        event: 'billing',
        discriminatorField: 'kind',
        decoderId: 'd1',
        route: 'case',
        literalType: 'string',
        variantIds: ['v1', 'v2'],
        state: 'newly-incompatible',
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain(secretLiteral);
  });

  it('routes unmatched literals to fallbackDecoderId and ignores them when no fallback is declared', () => {
    const before = inventory(
      '1.0.0',
      [
        {
          name: 'billing',
          variants: [{ id: 'v_other', fields: [field('kind'), field('trace_id')] }],
        },
      ],
      [
        {
          event: 'billing',
          variantId: 'v_other',
          discriminatorField: 'kind',
          literal: 'custom_secret',
        },
      ],
    );
    const after = inventory(
      '2.0.0',
      [
        {
          name: 'billing',
          variants: [{ id: 'v_other', fields: [field('kind')] }],
        },
      ],
      [
        {
          event: 'billing',
          variantId: 'v_other',
          discriminatorField: 'kind',
          literal: 'custom_secret',
        },
      ],
    );
    const withFallback: LogConsumerVariantDispatchConsumer = {
      id: 'sink_with_fallback',
      schemaVersion: 'v1',
      decoders: [{ id: 'fb', requiredFields: ['kind', 'trace_id'] }],
      dispatches: [
        {
          event: 'billing',
          discriminatorField: 'kind',
          cases: [],
          fallbackDecoderId: 'fb',
        },
      ],
    };
    const withoutFallback: LogConsumerVariantDispatchConsumer = {
      id: 'sink_no_fallback',
      schemaVersion: 'v1',
      decoders: [{ id: 'd1', requiredFields: ['trace_id'] }],
      dispatches: [
        {
          event: 'billing',
          discriminatorField: 'kind',
          cases: [{ literal: 'charge', decoderId: 'd1' }],
        },
      ],
    };

    const result = compareLogConsumerVariantDispatch({
      before,
      after,
      consumers: [withFallback, withoutFallback],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'missing-required-fields',
        consumerId: 'sink_with_fallback',
        decoderId: 'fb',
        route: 'fallback',
        literalType: 'string',
        variantId: 'v_other',
        missingFields: ['trace_id'],
        state: 'newly-incompatible',
      }),
    ]);
    expect(JSON.stringify(result)).not.toContain('custom_secret');
  });

  it('returns inconclusive when either producer inventory is incomplete', () => {
    const valid = inventory(
      '1.0.0',
      [{ name: 'billing', variants: [{ id: 'v1', fields: [field('kind')] }] }],
      [{ event: 'billing', variantId: 'v1', discriminatorField: 'kind', literal: 'charge' }],
      true,
    );
    const incomplete = { ...valid, complete: false };

    expect(
      compareLogConsumerVariantDispatch({
        before: incomplete,
        after: valid,
        consumers: [baseConsumer],
      }),
    ).toEqual({
      validatorVersion: LOG_CONSUMER_VARIANT_DISPATCH_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '1.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(
      compareLogConsumerVariantDispatch({
        before: valid,
        after: incomplete,
        consumers: [baseConsumer],
      }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('distinguishes literal types so string "1" and number 1 route independently', () => {
    const before = inventory(
      '1.0.0',
      [
        {
          name: 'metric',
          variants: [
            { id: 'v_str', fields: [field('code', 'string'), field('label')] },
            { id: 'v_num', fields: [field('code', 'number'), field('value', 'number')] },
          ],
        },
      ],
      [
        { event: 'metric', variantId: 'v_str', discriminatorField: 'code', literal: '1' },
        { event: 'metric', variantId: 'v_num', discriminatorField: 'code', literal: 1 },
      ],
    );
    const after = inventory(
      '2.0.0',
      [
        {
          name: 'metric',
          variants: [
            { id: 'v_str', fields: [field('code', 'string')] },
            { id: 'v_num', fields: [field('code', 'number'), field('value', 'number')] },
          ],
        },
      ],
      before.bindings,
    );
    const consumer: LogConsumerVariantDispatchConsumer = {
      id: 'metrics_sink',
      schemaVersion: 'v1',
      decoders: [
        { id: 'str_decoder', requiredFields: ['label'] },
        { id: 'num_decoder', requiredFields: ['value'] },
      ],
      dispatches: [
        {
          event: 'metric',
          discriminatorField: 'code',
          cases: [
            { literal: '1', decoderId: 'str_decoder' },
            { literal: 1, decoderId: 'num_decoder' },
          ],
        },
      ],
    };

    const result = compareLogConsumerVariantDispatch({ before, after, consumers: [consumer] });
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'missing-required-fields',
        decoderId: 'str_decoder',
        literalType: 'string',
        variantId: 'v_str',
        missingFields: ['label'],
        state: 'newly-incompatible',
      }),
    ]);
  });

  it('produces deterministic diagnostics regardless of input ordering', () => {
    const before = inventory(
      '1.0.0',
      [
        {
          name: 'billing',
          variants: [
            { id: 'v1', fields: [field('kind'), field('a'), field('b')] },
            { id: 'v2', fields: [field('kind'), field('a'), field('b')] },
          ],
        },
      ],
      [
        { event: 'billing', variantId: 'v1', discriminatorField: 'kind', literal: 'one' },
        { event: 'billing', variantId: 'v2', discriminatorField: 'kind', literal: 'two' },
      ],
    );
    const after = inventory(
      '2.0.0',
      [
        {
          name: 'billing',
          variants: [
            { id: 'v1', fields: [field('kind')] },
            { id: 'v2', fields: [field('kind')] },
          ],
        },
      ],
      [...before.bindings].reverse(),
    );
    const consumerA: LogConsumerVariantDispatchConsumer = {
      id: 'c_a',
      schemaVersion: 'v1',
      decoders: [{ id: 'd', requiredFields: ['b', 'a'] }],
      dispatches: [
        {
          event: 'billing',
          discriminatorField: 'kind',
          cases: [
            { literal: 'two', decoderId: 'd' },
            { literal: 'one', decoderId: 'd' },
          ],
        },
      ],
    };
    const consumerB: LogConsumerVariantDispatchConsumer = {
      id: 'c_b',
      schemaVersion: 'v1',
      decoders: [{ id: 'd', requiredFields: ['a', 'b'] }],
      dispatches: [
        {
          event: 'billing',
          discriminatorField: 'kind',
          cases: [
            { literal: 'one', decoderId: 'd' },
            { literal: 'two', decoderId: 'd' },
          ],
        },
      ],
    };

    const first = compareLogConsumerVariantDispatch({
      before,
      after,
      consumers: [consumerB, consumerA],
    });
    const second = compareLogConsumerVariantDispatch({
      before,
      after,
      consumers: [consumerA, consumerB],
    });

    expect(first).toEqual(second);
  });

  it('rejects invalid shapes, unknown references, duplicate identities, and non-finite literals', () => {
    const valid = inventory(
      '1.0.0',
      [{ name: 'billing', variants: [{ id: 'v1', fields: [field('kind')] }] }],
      [{ event: 'billing', variantId: 'v1', discriminatorField: 'kind', literal: 'charge' }],
    );

    // Unknown variant reference in binding
    expect(() =>
      compareLogConsumerVariantDispatch({
        before: inventory('1.0.0', valid.contract.events, [
          { event: 'billing', variantId: 'missing', discriminatorField: 'kind', literal: 'charge' },
        ]),
        after: valid,
        consumers: [],
      }),
    ).toThrow('invalid input');

    // Non-finite numeric literal
    expect(() =>
      compareLogConsumerVariantDispatch({
        before: inventory('1.0.0', valid.contract.events, [
          { event: 'billing', variantId: 'v1', discriminatorField: 'kind', literal: Number.NaN },
        ]),
        after: valid,
        consumers: [],
      }),
    ).toThrow('invalid input');

    // Unknown decoder reference in case
    expect(() =>
      compareLogConsumerVariantDispatch({
        before: valid,
        after: valid,
        consumers: [
          {
            id: 'sink',
            schemaVersion: 'v1',
            decoders: [{ id: 'known', requiredFields: ['kind'] }],
            dispatches: [
              {
                event: 'billing',
                discriminatorField: 'kind',
                cases: [{ literal: 'charge', decoderId: 'unknown' }],
              },
            ],
          },
        ],
      }),
    ).toThrow('invalid input');

    // Duplicate case literal (after -0 normalization)
    expect(() =>
      compareLogConsumerVariantDispatch({
        before: valid,
        after: valid,
        consumers: [
          {
            id: 'sink',
            schemaVersion: 'v1',
            decoders: [{ id: 'd1', requiredFields: ['kind'] }],
            dispatches: [
              {
                event: 'billing',
                discriminatorField: 'kind',
                cases: [
                  { literal: 0, decoderId: 'd1' },
                  { literal: -0, decoderId: 'd1' },
                ],
              },
            ],
          },
        ],
      }),
    ).toThrow('invalid input');
  });
});
