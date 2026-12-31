import { describe, expect, it } from 'vitest';
import {
  LOG_FIELD_TYPE_VARIANT_LOSS_VERSION,
  compareLogFieldTypeVariantLoss,
  type LogFieldTypeVariant,
  type LogFieldTypeVariantInventory,
} from '../src/log-field-type-variant-loss.js';

const validProvenance = {
  tier: 0 as const,
  toolName: 'synthetic-log-check',
  toolVersion: '1.0.0',
};

const inventory = (
  version: string,
  variants: readonly LogFieldTypeVariant[],
  complete = true,
  eventName = 'checkout.event',
): LogFieldTypeVariantInventory => ({
  complete,
  contract: {
    version,
    events: [{ name: eventName, variants }],
  },
});

describe('log field type variant loss', () => {
  it('detects narrower consumer types still emitted in both revisions and accepted before', () => {
    const beforeProducer = inventory('p1', [
      {
        discriminatorValue: 'card',
        fields: [
          { name: 'code', types: ['string', 'number'], required: true },
          { name: 'note', types: ['string', 'boolean'], required: true },
        ],
      },
    ]);
    const afterProducer = inventory('p2', [
      {
        discriminatorValue: 'card',
        fields: [
          { name: 'code', types: ['string', 'number'], required: true },
          { name: 'note', types: ['string', 'boolean'], required: true },
        ],
      },
    ]);
    const beforeConsumer = inventory('c1', [
      {
        discriminatorValue: 'card',
        fields: [
          { name: 'code', types: ['string', 'number'], required: true },
          // Consumer did not accept boolean before, so dropping it is not a regression witness.
          { name: 'note', types: ['string'], required: true },
        ],
      },
    ]);
    const afterConsumer = inventory('c2', [
      {
        discriminatorValue: 'card',
        fields: [
          { name: 'code', types: ['string'], required: true },
          { name: 'note', types: ['string'], required: true },
        ],
      },
    ]);

    expect(
      compareLogFieldTypeVariantLoss({
        before: { producer: beforeProducer, consumer: beforeConsumer },
        after: { producer: afterProducer, consumer: afterConsumer },
      }),
    ).toEqual({
      validatorVersion: LOG_FIELD_TYPE_VARIANT_LOSS_VERSION,
      beforeProducerVersion: 'p1',
      afterProducerVersion: 'p2',
      beforeConsumerVersion: 'c1',
      afterConsumerVersion: 'c2',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'lost-accepted-type',
          event: 'checkout.event',
          discriminatorValue: 'card',
          path: ['code'],
          witnessType: 'number',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('distinguishes a narrower consumer from a producer that stopped emitting a type', () => {
    const beforeProducer = inventory('p1', [
      {
        discriminatorValue: 'wire',
        fields: [
          { name: 'amount', types: ['string', 'number'], required: true },
          { name: 'legacy', types: ['string', 'boolean'], required: true },
        ],
      },
    ]);
    const afterProducer = inventory('p2', [
      {
        discriminatorValue: 'wire',
        fields: [
          { name: 'amount', types: ['string', 'number'], required: true },
          { name: 'legacy', types: ['string'], required: true },
        ],
      },
    ]);
    const beforeConsumer = inventory('c1', [
      {
        discriminatorValue: 'wire',
        fields: [
          { name: 'amount', types: ['string', 'number'], required: true },
          { name: 'legacy', types: ['string', 'boolean'], required: true },
        ],
      },
    ]);
    const afterConsumer = inventory('c2', [
      {
        discriminatorValue: 'wire',
        fields: [
          { name: 'amount', types: ['string'], required: true },
          { name: 'legacy', types: ['string'], required: true },
        ],
      },
    ]);

    const result = compareLogFieldTypeVariantLoss({
      before: { producer: beforeProducer, consumer: beforeConsumer },
      after: { producer: afterProducer, consumer: afterConsumer },
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'lost-accepted-type',
        event: 'checkout.event',
        discriminatorValue: 'wire',
        path: ['amount'],
        witnessType: 'number',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'producer-stopped-type',
        event: 'checkout.event',
        discriminatorValue: 'wire',
        path: ['legacy'],
        witnessType: 'boolean',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles nullable fields and optional missing fields', () => {
    const beforeProducer = inventory('p1', [
      {
        discriminatorValue: 'v1',
        fields: [
          { name: 'reason', types: ['string', 'null'], required: false },
          { name: 'tag', types: ['string'], required: false },
        ],
      },
    ]);
    const afterProducer = inventory('p2', [
      {
        discriminatorValue: 'v1',
        fields: [
          { name: 'reason', types: ['string', 'null'], required: false },
          { name: 'tag', types: ['string'], required: true },
        ],
      },
    ]);
    const beforeConsumer = inventory('c1', [
      {
        discriminatorValue: 'v1',
        fields: [
          { name: 'reason', types: ['string', 'null'], required: false },
          { name: 'tag', types: ['string'], required: false },
        ],
      },
    ]);
    const afterConsumer = inventory('c2', [
      {
        discriminatorValue: 'v1',
        fields: [
          { name: 'reason', types: ['string'], required: true },
          { name: 'tag', types: ['string'], required: true },
        ],
      },
    ]);

    const result = compareLogFieldTypeVariantLoss({
      before: { producer: beforeProducer, consumer: beforeConsumer },
      after: { producer: afterProducer, consumer: afterConsumer },
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'lost-accepted-type',
        event: 'checkout.event',
        discriminatorValue: 'v1',
        path: ['reason'],
        witnessType: 'missing',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'lost-accepted-type',
        event: 'checkout.event',
        discriminatorValue: 'v1',
        path: ['reason'],
        witnessType: 'null',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'producer-stopped-type',
        event: 'checkout.event',
        discriminatorValue: 'v1',
        path: ['tag'],
        witnessType: 'missing',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps sibling variants with the same path independent', () => {
    const producer = inventory('p1', [
      {
        discriminatorValue: 'alpha',
        fields: [{ name: 'detail', types: ['string', 'number'], required: true }],
      },
      {
        discriminatorValue: 'beta',
        fields: [{ name: 'detail', types: ['string'], required: true }],
      },
    ]);
    const beforeConsumer = inventory('c1', [
      {
        discriminatorValue: 'alpha',
        fields: [{ name: 'detail', types: ['string', 'number'], required: true }],
      },
      {
        discriminatorValue: 'beta',
        fields: [{ name: 'detail', types: ['string', 'number'], required: true }],
      },
    ]);
    const afterConsumer = inventory('c2', [
      {
        discriminatorValue: 'alpha',
        fields: [{ name: 'detail', types: ['string'], required: true }],
      },
      {
        discriminatorValue: 'beta',
        fields: [{ name: 'detail', types: ['string'], required: true }],
      },
    ]);

    const result = compareLogFieldTypeVariantLoss({
      before: { producer, consumer: beforeConsumer },
      after: { producer, consumer: afterConsumer },
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'lost-accepted-type',
        event: 'checkout.event',
        discriminatorValue: 'alpha',
        path: ['detail'],
        witnessType: 'number',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('keeps nested keys containing dots distinct and reports lost object parent once', () => {
    const producer = inventory('p1', [
      {
        discriminatorValue: 'v1',
        fields: [
          {
            name: 'a.b',
            types: ['object'],
            required: true,
            properties: [{ name: 'leaf', types: ['string', 'null'], required: true }],
          },
          {
            name: 'a',
            types: ['object'],
            required: true,
            properties: [
              {
                name: 'b',
                types: ['object'],
                required: true,
                properties: [{ name: 'leaf', types: ['number', 'string'], required: true }],
              },
            ],
          },
          {
            name: 'box',
            types: ['object', 'null'],
            required: true,
            properties: [{ name: 'inner', types: ['string', 'number'], required: true }],
          },
        ],
      },
    ]);
    const afterConsumer = inventory('c2', [
      {
        discriminatorValue: 'v1',
        fields: [
          {
            name: 'a.b',
            types: ['object'],
            required: true,
            properties: [{ name: 'leaf', types: ['string'], required: true }],
          },
          {
            name: 'a',
            types: ['object'],
            required: true,
            properties: [
              {
                name: 'b',
                types: ['object'],
                required: true,
                properties: [{ name: 'leaf', types: ['string'], required: true }],
              },
            ],
          },
          {
            name: 'box',
            types: ['null'],
            required: true,
          },
        ],
      },
    ]);

    const result = compareLogFieldTypeVariantLoss({
      before: { producer, consumer: producer },
      after: { producer, consumer: afterConsumer },
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'lost-accepted-type',
        event: 'checkout.event',
        discriminatorValue: 'v1',
        path: ['a', 'b', 'leaf'],
        witnessType: 'number',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'lost-accepted-type',
        event: 'checkout.event',
        discriminatorValue: 'v1',
        path: ['a.b', 'leaf'],
        witnessType: 'null',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'lost-accepted-type',
        event: 'checkout.event',
        discriminatorValue: 'v1',
        path: ['box'],
        witnessType: 'object',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive when any inventory is incomplete and validates before returning', () => {
    const complete = inventory('v1', [
      {
        discriminatorValue: 'v1',
        fields: [{ name: 'code', types: ['string'], required: true }],
      },
    ]);
    const incomplete = inventory(
      'v2',
      [
        {
          discriminatorValue: 'v1',
          fields: [{ name: 'code', types: ['string'], required: true }],
        },
      ],
      false,
    );

    expect(
      compareLogFieldTypeVariantLoss({
        before: { producer: complete, consumer: complete },
        after: { producer: incomplete, consumer: complete },
      }),
    ).toEqual({
      validatorVersion: LOG_FIELD_TYPE_VARIANT_LOSS_VERSION,
      beforeProducerVersion: 'v1',
      afterProducerVersion: 'v2',
      beforeConsumerVersion: 'v1',
      afterConsumerVersion: 'v1',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    });

    const malformed = inventory(
      'bad',
      [
        {
          discriminatorValue: 'v1',
          fields: [{ name: 'bad', types: ['object'], required: true } as never],
        },
      ],
      false,
    );
    expect(() =>
      compareLogFieldTypeVariantLoss({
        before: { producer: malformed, consumer: complete },
        after: { producer: complete, consumer: complete },
      }),
    ).toThrow('invalid input');
  });

  it('assigns static_tool only when valid provenance is supplied', () => {
    const producer = inventory('p1', [
      {
        discriminatorValue: 'v1',
        fields: [{ name: 'code', types: ['string', 'number'], required: true }],
      },
    ]);
    const afterConsumer = inventory('c2', [
      {
        discriminatorValue: 'v1',
        fields: [{ name: 'code', types: ['string'], required: true }],
      },
    ]);

    const trusted = compareLogFieldTypeVariantLoss({
      before: { producer, consumer: producer },
      after: { producer, consumer: afterConsumer },
      provenance: validProvenance,
    });
    expect(trusted.evidenceLevel).toBe('static_tool');
    expect(trusted.diagnostics).toEqual([
      {
        code: 'lost-accepted-type',
        event: 'checkout.event',
        discriminatorValue: 'v1',
        path: ['code'],
        witnessType: 'number',
        evidenceLevel: 'static_tool',
      },
    ]);

    expect(() =>
      compareLogFieldTypeVariantLoss({
        before: { producer, consumer: producer },
        after: { producer, consumer: afterConsumer },
        provenance: { tier: 0, toolName: '   ', toolVersion: '1.0.0' },
      }),
    ).toThrow('invalid_provenance');
  });

  it('rejects duplicate types, missing object properties, and excessive nesting depth', () => {
    const base = inventory('v1', [
      {
        discriminatorValue: 'v1',
        fields: [{ name: 'code', types: ['string'], required: true }],
      },
    ]);

    const duplicateTypes = inventory('v1', [
      {
        discriminatorValue: 'v1',
        fields: [{ name: 'code', types: ['string', 'string'], required: true }],
      },
    ]);
    expect(() =>
      compareLogFieldTypeVariantLoss({
        before: { producer: duplicateTypes, consumer: base },
        after: { producer: base, consumer: base },
      }),
    ).toThrow('invalid input');

    const propsOnPrimitive = inventory('v1', [
      {
        discriminatorValue: 'v1',
        fields: [{ name: 'code', types: ['string'], required: true, properties: [] }],
      },
    ]);
    expect(() =>
      compareLogFieldTypeVariantLoss({
        before: { producer: propsOnPrimitive, consumer: base },
        after: { producer: base, consumer: base },
      }),
    ).toThrow('invalid input');

    let fields: LogFieldTypeVariant['fields'] = [
      { name: 'leaf', types: ['string'], required: true },
    ];
    for (let i = 0; i < 9; i += 1) {
      fields = [{ name: `level${i}`, types: ['object'], required: true, properties: fields }];
    }
    const tooDeep = inventory('v1', [{ discriminatorValue: 'v1', fields }]);
    expect(() =>
      compareLogFieldTypeVariantLoss({
        before: { producer: tooDeep, consumer: base },
        after: { producer: base, consumer: base },
      }),
    ).toThrow('invalid input');
  });

  it('produces identical output regardless of declaration order', () => {
    const producerA = inventory('p1', [
      {
        discriminatorValue: 'b',
        fields: [{ name: 'x', types: ['number', 'string'], required: true }],
      },
      {
        discriminatorValue: 'a',
        fields: [{ name: 'y', types: ['null', 'string'], required: false }],
      },
    ]);
    const producerB = inventory('p1', [
      {
        discriminatorValue: 'a',
        fields: [{ name: 'y', types: ['string', 'null'], required: false }],
      },
      {
        discriminatorValue: 'b',
        fields: [{ name: 'x', types: ['string', 'number'], required: true }],
      },
    ]);
    const consumerAfter = inventory('c2', [
      {
        discriminatorValue: 'b',
        fields: [{ name: 'x', types: ['string'], required: true }],
      },
      {
        discriminatorValue: 'a',
        fields: [{ name: 'y', types: ['string'], required: true }],
      },
    ]);

    const first = compareLogFieldTypeVariantLoss({
      before: { producer: producerA, consumer: producerA },
      after: { producer: producerA, consumer: consumerAfter },
    });
    const second = compareLogFieldTypeVariantLoss({
      before: { producer: producerB, consumer: producerB },
      after: { producer: producerB, consumer: consumerAfter },
    });

    expect(first).toEqual(second);
  });
});
