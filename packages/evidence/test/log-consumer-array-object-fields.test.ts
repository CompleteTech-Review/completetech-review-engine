import { describe, expect, it } from 'vitest';
import {
  ARRAY_ELEMENT_PATH_SEGMENT,
  LOG_CONSUMER_ARRAY_OBJECT_FIELDS_VERSION,
  compareLogConsumerArrayObjectFields,
  type LogArrayObjectElementVariant,
  type LogArrayObjectEvent,
  type LogArrayObjectField,
  type LogArrayObjectProducerInventory,
  type LogConsumerArrayObjectConsumer,
  type LogConsumerArrayObjectFieldsInput,
} from '../src/log-consumer-array-object-fields.js';
import { NormalizationError, type TrustedToolProvenance } from '../src/sarif.js';

const PROVENANCE: TrustedToolProvenance = {
  toolName: 'signalwatch-schema-check',
  toolVersion: '1.2.0',
  tier: 0,
};

const primitive = (
  name: string,
  required = true,
  type: 'string' | 'number' | 'boolean' | 'null' = 'string',
): LogArrayObjectField => ({
  name,
  kind: 'primitive',
  type,
  required,
});

const objectField = (
  name: string,
  properties: readonly LogArrayObjectField[],
  required = true,
): LogArrayObjectField => ({
  name,
  kind: 'object',
  required,
  properties,
});

const arrayField = (
  name: string,
  variants: readonly LogArrayObjectElementVariant[],
  options: { readonly required?: boolean; readonly allowEmpty?: boolean } = {},
): LogArrayObjectField => ({
  name,
  kind: 'array',
  required: options.required ?? true,
  allowEmpty: options.allowEmpty ?? false,
  variants,
});

const objectVariant = (
  id: string,
  properties: readonly LogArrayObjectField[],
): LogArrayObjectElementVariant => ({
  id,
  kind: 'object',
  properties,
});

const event = (
  name: string,
  version: string,
  fields: readonly LogArrayObjectField[],
  complete = true,
): LogArrayObjectEvent => ({
  name,
  version,
  complete,
  fields,
});

const inventory = (
  version: string,
  producers: LogArrayObjectProducerInventory['contract']['producers'],
  complete = true,
): LogArrayObjectProducerInventory => ({
  complete,
  contract: { version, producers },
});

const singleProducerInventory = (
  version: string,
  events: readonly LogArrayObjectEvent[],
  producerId = 'checkout_api',
  complete = true,
): LogArrayObjectProducerInventory => inventory(version, [{ id: producerId, events }], complete);

const consumer = (
  id: string,
  requirements: LogConsumerArrayObjectConsumer['requirements'],
  schemaVersion = 'consumer-1',
): LogConsumerArrayObjectConsumer => ({
  id,
  schemaVersion,
  requirements,
});

describe('log consumer array object fields', () => {
  it('detects a formerly guaranteed leaf becoming optional or disappearing from one permitted element variant while the array remains required', () => {
    const before = singleProducerInventory('1.0.0', [
      event('order_logged', 'v1', [
        arrayField('items', [
          objectVariant('physical', [primitive('sku'), primitive('qty', true, 'number')]),
          objectVariant('digital', [primitive('sku'), primitive('license_id')]),
          objectVariant('subscription', [primitive('sku'), primitive('plan_id')]),
        ]),
      ]),
    ]);
    const after = singleProducerInventory('2.0.0', [
      event('order_logged', 'v1', [
        arrayField('items', [
          objectVariant('physical', [primitive('sku'), primitive('qty', true, 'number')]),
          objectVariant('digital', [primitive('sku', false), primitive('license_id')]),
          objectVariant('subscription', [primitive('plan_id')]),
        ]),
      ]),
    ]);

    const result = compareLogConsumerArrayObjectFields({
      before,
      after,
      consumers: [
        consumer('warehouse_reader', [
          {
            producerId: 'checkout_api',
            event: 'order_logged',
            eventVersion: 'v1',
            elementPath: ['items', ARRAY_ELEMENT_PATH_SEGMENT, 'sku'],
          },
        ]),
        consumer(
          'billing_reader',
          [
            {
              event: 'order_logged',
              eventVersion: 'v1',
              elementPath: ['items', ARRAY_ELEMENT_PATH_SEGMENT, 'sku'],
            },
          ],
          'consumer-2',
        ),
      ],
      provenance: PROVENANCE,
    });

    expect(result).toEqual({
      validatorVersion: LOG_CONSUMER_ARRAY_OBJECT_FIELDS_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'leaf-became-optional',
          producerId: 'checkout_api',
          consumerId: 'billing_reader',
          schemaVersion: 'consumer-2',
          event: 'order_logged',
          eventVersion: 'v1',
          elementPath: ['items', '[]', 'sku'],
          variantPath: ['digital'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'leaf-removed',
          producerId: 'checkout_api',
          consumerId: 'billing_reader',
          schemaVersion: 'consumer-2',
          event: 'order_logged',
          eventVersion: 'v1',
          elementPath: ['items', '[]', 'sku'],
          variantPath: ['subscription'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'leaf-became-optional',
          producerId: 'checkout_api',
          consumerId: 'warehouse_reader',
          schemaVersion: 'consumer-1',
          event: 'order_logged',
          eventVersion: 'v1',
          elementPath: ['items', '[]', 'sku'],
          variantPath: ['digital'],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'leaf-removed',
          producerId: 'checkout_api',
          consumerId: 'warehouse_reader',
          schemaVersion: 'consumer-1',
          event: 'order_logged',
          eventVersion: 'v1',
          elementPath: ['items', '[]', 'sku'],
          variantPath: ['subscription'],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('detects newly added element variants that omit a formerly guaranteed leaf or become non-object', () => {
    const before = singleProducerInventory('1', [
      event('order_logged', 'v1', [
        arrayField('items', [objectVariant('standard', [primitive('sku')])]),
      ]),
    ]);
    const after = singleProducerInventory('2', [
      event('order_logged', 'v1', [
        arrayField('items', [
          objectVariant('standard', [primitive('sku')]),
          objectVariant('gift', [primitive('note')]),
          { id: 'raw_tag', kind: 'primitive', type: 'string' },
        ]),
      ]),
    ]);

    const result = compareLogConsumerArrayObjectFields({
      before,
      after,
      consumers: [
        consumer('analytics', [
          {
            event: 'order_logged',
            eventVersion: 'v1',
            elementPath: ['items', '[]', 'sku'],
          },
        ]),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([
      {
        code: 'leaf-removed',
        producerId: 'checkout_api',
        consumerId: 'analytics',
        schemaVersion: 'consumer-1',
        event: 'order_logged',
        eventVersion: 'v1',
        elementPath: ['items', '[]', 'sku'],
        variantPath: ['gift'],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'leaf-removed',
        producerId: 'checkout_api',
        consumerId: 'analytics',
        schemaVersion: 'consumer-1',
        event: 'order_logged',
        eventVersion: 'v1',
        elementPath: ['items', '[]', 'sku'],
        variantPath: ['raw_tag'],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('matches normalized event versions and attributes regressions only to affected producers', () => {
    const before = inventory('1', [
      {
        id: 'producer_a',
        events: [
          event('order_logged', 'v1', [
            arrayField('items', [objectVariant('v', [primitive('sku')])]),
          ]),
          event('order_logged', 'v2', [
            arrayField('items', [objectVariant('v', [primitive('sku')])]),
          ]),
        ],
      },
      {
        id: 'producer_b',
        events: [
          event('order_logged', 'v1', [
            arrayField('items', [objectVariant('v', [primitive('sku')])]),
          ]),
        ],
      },
    ]);
    const after = inventory('2', [
      {
        id: 'producer_a',
        events: [
          event('order_logged', 'v1', [
            arrayField('items', [objectVariant('v', [primitive('sku')])]),
          ]),
          event('order_logged', 'v2', [
            arrayField('items', [objectVariant('v', [primitive('sku', false)])]),
          ]),
        ],
      },
      {
        id: 'producer_b',
        events: [
          event('order_logged', 'v1', [
            arrayField('items', [objectVariant('v', [primitive('sku', false)])]),
          ]),
        ],
      },
    ]);

    const result = compareLogConsumerArrayObjectFields({
      before,
      after,
      consumers: [
        consumer('v1_all', [
          { event: 'order_logged', eventVersion: 'v1', elementPath: ['items', '[]', 'sku'] },
        ]),
        consumer('v1_only_a', [
          {
            producerId: 'producer_a',
            event: 'order_logged',
            eventVersion: 'v1',
            elementPath: ['items', '[]', 'sku'],
          },
        ]),
        consumer('v2_all', [
          { event: 'order_logged', eventVersion: 'v2', elementPath: ['items', '[]', 'sku'] },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        producerId: 'producer_a',
        consumerId: 'v2_all',
        eventVersion: 'v2',
        code: 'leaf-became-optional',
      }),
      expect.objectContaining({
        producerId: 'producer_b',
        consumerId: 'v1_all',
        eventVersion: 'v1',
        code: 'leaf-became-optional',
      }),
    ]);
  });

  it('handles optional parents outside and inside array elements accurately', () => {
    const before = singleProducerInventory('1', [
      event('order_logged', 'v1', [
        objectField(
          'payload',
          [
            arrayField('items', [
              objectVariant('line', [
                primitive('sku'),
                objectField('already_opt', [primitive('tag')], false),
                objectField('became_opt', [primitive('code')], true),
                objectField('removed_parent', [primitive('code')], true),
              ]),
            ]),
          ],
          false,
        ),
        arrayField('optional_list', [objectVariant('v', [primitive('sku')])], { required: false }),
        objectField(
          'envelope',
          [arrayField('entries', [objectVariant('entry', [primitive('id')])])],
          true,
        ),
      ]),
    ]);
    const after = singleProducerInventory('2', [
      event('order_logged', 'v1', [
        objectField(
          'payload',
          [
            arrayField('items', [
              objectVariant('line', [
                primitive('sku', false),
                objectField('already_opt', [primitive('tag', false)], false),
                objectField('became_opt', [primitive('code')], false),
              ]),
            ]),
          ],
          false,
        ),
        arrayField('optional_list', [objectVariant('v', [primitive('sku', false)])], {
          required: false,
        }),
        objectField(
          'envelope',
          [arrayField('entries', [objectVariant('entry', [primitive('id')])])],
          false,
        ),
      ]),
    ]);

    const result = compareLogConsumerArrayObjectFields({
      before,
      after,
      consumers: [
        consumer('outer_optional_reader', [
          {
            event: 'order_logged',
            eventVersion: 'v1',
            elementPath: ['payload', 'items', '[]', 'sku'],
          },
        ]),
        consumer('optional_array_reader', [
          {
            event: 'order_logged',
            eventVersion: 'v1',
            elementPath: ['optional_list', '[]', 'sku'],
          },
        ]),
        consumer('inner_already_optional_reader', [
          {
            event: 'order_logged',
            eventVersion: 'v1',
            elementPath: ['payload', 'items', '[]', 'already_opt', 'tag'],
          },
        ]),
        consumer('inner_newly_optional_reader', [
          {
            event: 'order_logged',
            eventVersion: 'v1',
            elementPath: ['payload', 'items', '[]', 'became_opt', 'code'],
          },
        ]),
        consumer('inner_removed_parent_reader', [
          {
            event: 'order_logged',
            eventVersion: 'v1',
            elementPath: ['payload', 'items', '[]', 'removed_parent', 'code'],
          },
        ]),
        consumer('outer_newly_optional_unchanged_leaf_reader', [
          {
            event: 'order_logged',
            eventVersion: 'v1',
            elementPath: ['envelope', 'entries', '[]', 'id'],
          },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        consumerId: 'inner_newly_optional_reader',
        code: 'leaf-became-optional',
        elementPath: ['payload', 'items', '[]', 'became_opt', 'code'],
        variantPath: ['line'],
      }),
      expect.objectContaining({
        consumerId: 'inner_removed_parent_reader',
        code: 'leaf-removed',
        elementPath: ['payload', 'items', '[]', 'removed_parent', 'code'],
        variantPath: ['line'],
      }),
      expect.objectContaining({
        consumerId: 'optional_array_reader',
        code: 'leaf-became-optional',
        elementPath: ['optional_list', '[]', 'sku'],
        variantPath: ['v'],
      }),
      expect.objectContaining({
        consumerId: 'outer_optional_reader',
        code: 'leaf-became-optional',
        elementPath: ['payload', 'items', '[]', 'sku'],
        variantPath: ['line'],
      }),
    ]);
  });

  it('allows empty arrays without false positives while still catching element leaf regressions when empty arrays are allowed', () => {
    const before = singleProducerInventory('1', [
      event('batch_logged', 'v1', [
        arrayField('stable_items', [objectVariant('v', [primitive('sku')])], { allowEmpty: false }),
        arrayField('regressed_items', [objectVariant('v', [primitive('sku')])], {
          allowEmpty: true,
        }),
      ]),
    ]);
    const after = singleProducerInventory('2', [
      event('batch_logged', 'v1', [
        arrayField('stable_items', [objectVariant('v', [primitive('sku')])], { allowEmpty: true }),
        arrayField('regressed_items', [objectVariant('v', [primitive('sku', false)])], {
          allowEmpty: true,
        }),
      ]),
    ]);

    const result = compareLogConsumerArrayObjectFields({
      before,
      after,
      consumers: [
        consumer('reader', [
          {
            event: 'batch_logged',
            eventVersion: 'v1',
            elementPath: ['stable_items', '[]', 'sku'],
          },
          {
            event: 'batch_logged',
            eventVersion: 'v1',
            elementPath: ['regressed_items', '[]', 'sku'],
          },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'leaf-became-optional',
        elementPath: ['regressed_items', '[]', 'sku'],
        variantPath: ['v'],
      }),
    ]);
  });

  it('traverses nested object arrays and array-of-arrays with distinct array steps', () => {
    const before = singleProducerInventory('1', [
      event('shipment', 'v1', [
        arrayField('orders', [
          objectVariant('domestic', [
            arrayField('lines', [objectVariant('standard', [primitive('sku')])]),
          ]),
          objectVariant('international', [
            arrayField('lines', [
              objectVariant('standard', [primitive('sku')]),
              objectVariant('bundle', [primitive('sku')]),
            ]),
          ]),
        ]),
        arrayField('batches', [
          {
            id: 'outer_batch',
            kind: 'array',
            allowEmpty: true,
            variants: [objectVariant('cell', [primitive('token')])],
          },
        ]),
      ]),
    ]);
    const after = singleProducerInventory('2', [
      event('shipment', 'v1', [
        arrayField('orders', [
          objectVariant('domestic', [
            arrayField('lines', [objectVariant('standard', [primitive('sku')])]),
          ]),
          objectVariant('international', [
            arrayField('lines', [
              objectVariant('standard', [primitive('sku')]),
              objectVariant('bundle', []),
            ]),
          ]),
        ]),
        arrayField('batches', [
          {
            id: 'outer_batch',
            kind: 'array',
            allowEmpty: true,
            variants: [objectVariant('cell', [primitive('token', false)])],
          },
        ]),
      ]),
    ]);

    const result = compareLogConsumerArrayObjectFields({
      before,
      after,
      consumers: [
        consumer('fulfillment', [
          {
            event: 'shipment',
            eventVersion: 'v1',
            elementPath: ['orders', '[]', 'lines', '[]', 'sku'],
          },
          {
            event: 'shipment',
            eventVersion: 'v1',
            elementPath: ['batches', '[]', '[]', 'token'],
          },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'leaf-became-optional',
        elementPath: ['batches', '[]', '[]', 'token'],
        variantPath: ['outer_batch', 'cell'],
      }),
      expect.objectContaining({
        code: 'leaf-removed',
        elementPath: ['orders', '[]', 'lines', '[]', 'sku'],
        variantPath: ['international', 'bundle'],
      }),
    ]);
  });

  it('keeps similarly named flat keys and non-array objects distinct from repeated element paths', () => {
    const before = singleProducerInventory('1', [
      event('order_logged', 'v1', [
        primitive('items.sku', true),
        primitive('sku', true),
        objectField('items_obj', [primitive('sku', true)]),
        arrayField('stable', [objectVariant('v', [primitive('sku', true)])]),
        arrayField('items', [
          objectVariant('v', [
            primitive('sku', true),
            primitive('meta.code', true),
            objectField('meta', [primitive('code', true)]),
          ]),
        ]),
      ]),
    ]);
    const after = singleProducerInventory('2', [
      event('order_logged', 'v1', [
        primitive('items.sku', true),
        primitive('sku', true),
        objectField('items_obj', [primitive('sku', false)]),
        arrayField('stable', [objectVariant('v', [primitive('sku', true)])]),
        arrayField('items', [
          objectVariant('v', [primitive('meta.code', true), objectField('meta', [])]),
        ]),
      ]),
    ]);

    const result = compareLogConsumerArrayObjectFields({
      before,
      after,
      consumers: [
        consumer('reader', [
          { event: 'order_logged', eventVersion: 'v1', elementPath: ['stable', '[]', 'sku'] },
          { event: 'order_logged', eventVersion: 'v1', elementPath: ['items', '[]', 'sku'] },
          {
            event: 'order_logged',
            eventVersion: 'v1',
            elementPath: ['items', '[]', 'meta', 'code'],
          },
          {
            event: 'order_logged',
            eventVersion: 'v1',
            elementPath: ['items_obj', '[]', 'sku'],
          },
        ]),
      ],
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'leaf-removed',
        elementPath: ['items', '[]', 'meta', 'code'],
        variantPath: ['v'],
      }),
      expect.objectContaining({
        code: 'leaf-removed',
        elementPath: ['items', '[]', 'sku'],
        variantPath: ['v'],
      }),
    ]);
  });

  it('ignores unaffected variants, unrelated field edits, and pre-existing optionality', () => {
    const before = singleProducerInventory('1', [
      event('order_logged', 'v1', [
        arrayField('items', [
          objectVariant('physical', [primitive('sku'), primitive('weight', true, 'number')]),
          objectVariant('digital', [primitive('sku'), primitive('download_url')]),
        ]),
        arrayField('legacy', [
          objectVariant('a', [primitive('sku', true)]),
          objectVariant('b', [primitive('sku', false)]),
        ]),
      ]),
    ]);
    const after = singleProducerInventory('2', [
      event('order_logged', 'v1', [
        arrayField('items', [
          objectVariant('physical', [primitive('sku'), primitive('weight', false, 'number')]),
          objectVariant('digital', [primitive('sku')]),
          objectVariant('service', [primitive('sku')]),
        ]),
        arrayField('legacy', [
          objectVariant('a', [primitive('sku', true)]),
          objectVariant('b', []),
        ]),
      ]),
    ]);

    const result = compareLogConsumerArrayObjectFields({
      before,
      after,
      consumers: [
        consumer('reader', [
          { event: 'order_logged', eventVersion: 'v1', elementPath: ['items', '[]', 'sku'] },
          { event: 'order_logged', eventVersion: 'v1', elementPath: ['legacy', '[]', 'sku'] },
        ]),
      ],
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive for incomplete snapshot, event, and element type inventories while preserving comparable findings', () => {
    const partialSnapshot = compareLogConsumerArrayObjectFields({
      before: singleProducerInventory('1', [], 'checkout_api', false),
      after: singleProducerInventory('2', [], 'checkout_api', true),
      consumers: [],
    });
    expect(partialSnapshot).toEqual({
      validatorVersion: LOG_CONSUMER_ARRAY_OBJECT_FIELDS_VERSION,
      beforeVersion: '1',
      afterVersion: '2',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', reason: 'incomplete-inventory' }],
    });

    const before = singleProducerInventory('1', [
      event('complete_event', 'v1', [
        arrayField('items', [objectVariant('v', [primitive('sku')])]),
        arrayField('ignored_unknown', [{ id: 'opaque', kind: 'unavailable' }]),
      ]),
      event('partial_event', 'v1', [arrayField('items', [objectVariant('v', [primitive('sku')])])]),
      event('unknown_after_event', 'v1', [
        arrayField('items', [objectVariant('v', [primitive('sku')])]),
      ]),
      event('unknown_before_event', 'v1', [
        arrayField('items', [
          objectVariant('v', [primitive('sku')]),
          { id: 'opaque', kind: 'unavailable' },
        ]),
      ]),
    ]);
    const after = singleProducerInventory('2', [
      event('complete_event', 'v1', [
        arrayField('items', [objectVariant('v', [primitive('sku', false)])]),
        arrayField('ignored_unknown', [{ id: 'opaque', kind: 'unavailable' }]),
      ]),
      event('partial_event', 'v1', [], false),
      event('unknown_after_event', 'v1', [
        arrayField('items', [
          objectVariant('v', [primitive('sku', false)]),
          { id: 'opaque', kind: 'unavailable' },
        ]),
      ]),
      event('unknown_before_event', 'v1', [
        arrayField('items', [objectVariant('v', [primitive('sku', false)])]),
      ]),
    ]);

    const result = compareLogConsumerArrayObjectFields({
      before,
      after,
      consumers: [
        consumer('reader', [
          {
            event: 'complete_event',
            eventVersion: 'v1',
            elementPath: ['items', '[]', 'sku'],
          },
          {
            event: 'partial_event',
            eventVersion: 'v1',
            elementPath: ['items', '[]', 'sku'],
          },
          {
            event: 'unknown_after_event',
            eventVersion: 'v1',
            elementPath: ['items', '[]', 'sku'],
          },
          {
            event: 'unknown_before_event',
            eventVersion: 'v1',
            elementPath: ['items', '[]', 'sku'],
          },
        ]),
      ],
      provenance: PROVENANCE,
    });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'leaf-became-optional',
        producerId: 'checkout_api',
        consumerId: 'reader',
        schemaVersion: 'consumer-1',
        event: 'complete_event',
        eventVersion: 'v1',
        elementPath: ['items', '[]', 'sku'],
        variantPath: ['v'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'inconclusive',
        reason: 'incomplete-event',
        producerId: 'checkout_api',
        consumerId: 'reader',
        schemaVersion: 'consumer-1',
        event: 'partial_event',
        eventVersion: 'v1',
        elementPath: ['items', '[]', 'sku'],
      },
      {
        code: 'inconclusive',
        reason: 'incomplete-element-types',
        producerId: 'checkout_api',
        consumerId: 'reader',
        schemaVersion: 'consumer-1',
        event: 'unknown_after_event',
        eventVersion: 'v1',
        elementPath: ['items', '[]', 'sku'],
      },
      {
        code: 'leaf-became-optional',
        producerId: 'checkout_api',
        consumerId: 'reader',
        schemaVersion: 'consumer-1',
        event: 'unknown_after_event',
        eventVersion: 'v1',
        elementPath: ['items', '[]', 'sku'],
        variantPath: ['v'],
        evidenceLevel: 'static_tool',
      },
      {
        code: 'inconclusive',
        reason: 'incomplete-element-types',
        producerId: 'checkout_api',
        consumerId: 'reader',
        schemaVersion: 'consumer-1',
        event: 'unknown_before_event',
        eventVersion: 'v1',
        elementPath: ['items', '[]', 'sku'],
      },
    ]);

    // An unavailable variant on an unrelated array field does not make a complete event inconclusive.
    const isolated = compareLogConsumerArrayObjectFields({
      before: singleProducerInventory('1', [
        event('order_logged', 'v1', [
          arrayField('items', [objectVariant('v', [primitive('sku')])]),
          arrayField('opaque_other', [{ id: 'unknown', kind: 'unavailable' }]),
        ]),
      ]),
      after: singleProducerInventory('2', [
        event('order_logged', 'v1', [
          arrayField('items', [objectVariant('v', [primitive('sku')])]),
          arrayField('opaque_other', [{ id: 'unknown', kind: 'unavailable' }]),
        ]),
      ]),
      consumers: [
        consumer('reader', [
          { event: 'order_logged', eventVersion: 'v1', elementPath: ['items', '[]', 'sku'] },
        ]),
      ],
    });
    expect(isolated.status).toBe('complete');
    expect(isolated.diagnostics).toEqual([]);

    // An unavailable outer variant in a nested object array yields incomplete-element-types.
    const nestedUnknown = compareLogConsumerArrayObjectFields({
      before: singleProducerInventory('1', [
        event('shipment', 'v1', [
          arrayField('orders', [
            objectVariant('known', [
              arrayField('lines', [objectVariant('line', [primitive('sku')])]),
            ]),
          ]),
        ]),
      ]),
      after: singleProducerInventory('2', [
        event('shipment', 'v1', [
          arrayField('orders', [
            objectVariant('known', [
              arrayField('lines', [objectVariant('line', [primitive('sku')])]),
            ]),
            { id: 'unparsed_order', kind: 'unavailable' },
          ]),
        ]),
      ]),
      consumers: [
        consumer('reader', [
          {
            event: 'shipment',
            eventVersion: 'v1',
            elementPath: ['orders', '[]', 'lines', '[]', 'sku'],
          },
        ]),
      ],
    });
    expect(nestedUnknown.status).toBe('inconclusive');
    expect(nestedUnknown.diagnostics).toEqual([
      {
        code: 'inconclusive',
        reason: 'incomplete-element-types',
        producerId: 'checkout_api',
        consumerId: 'reader',
        schemaVersion: 'consumer-1',
        event: 'shipment',
        eventVersion: 'v1',
        elementPath: ['orders', '[]', 'lines', '[]', 'sku'],
      },
    ]);
  });

  it('produces identical deterministic diagnostics regardless of input ordering', () => {
    const prodA = {
      id: 'producer_a',
      events: [
        event('order_logged', 'v1', [
          arrayField('items', [
            objectVariant('b_var', [primitive('sku', false)]),
            objectVariant('a_var', []),
          ]),
        ]),
      ],
    };
    const prodB = {
      id: 'producer_b',
      events: [
        event('order_logged', 'v1', [
          arrayField('items', [objectVariant('z_var', [primitive('sku', false)])]),
        ]),
      ],
    };
    const beforeOrdered = inventory('1', [
      {
        id: 'producer_a',
        events: [
          event('order_logged', 'v1', [
            arrayField('items', [
              objectVariant('a_var', [primitive('sku')]),
              objectVariant('b_var', [primitive('sku')]),
            ]),
          ]),
        ],
      },
      {
        id: 'producer_b',
        events: [
          event('order_logged', 'v1', [
            arrayField('items', [objectVariant('z_var', [primitive('sku')])]),
          ]),
        ],
      },
    ]);
    const c1 = consumer('consumer_a', [
      { event: 'order_logged', eventVersion: 'v1', elementPath: ['items', '[]', 'sku'] },
    ]);
    const c2 = consumer('consumer_b', [
      { event: 'order_logged', eventVersion: 'v1', elementPath: ['items', '[]', 'sku'] },
    ]);

    const first = compareLogConsumerArrayObjectFields({
      before: beforeOrdered,
      after: inventory('2', [prodA, prodB]),
      consumers: [c1, c2],
      provenance: PROVENANCE,
    });
    const reversed = compareLogConsumerArrayObjectFields({
      before: inventory('1', [...beforeOrdered.contract.producers].reverse()),
      after: inventory('2', [prodB, prodA]),
      consumers: [c2, c1],
      provenance: PROVENANCE,
    });

    expect(reversed).toEqual(first);
    expect(first.diagnostics).toHaveLength(6);
  });

  it('enforces provenance validation and rejects invalid provenance without side effects', () => {
    const baseInput: LogConsumerArrayObjectFieldsInput = {
      before: singleProducerInventory('1', [
        event('order_logged', 'v1', [
          arrayField('items', [objectVariant('v', [primitive('sku')])]),
        ]),
      ]),
      after: singleProducerInventory('2', [
        event('order_logged', 'v1', [
          arrayField('items', [objectVariant('v', [primitive('sku', false)])]),
        ]),
      ]),
      consumers: [
        consumer('reader', [
          { event: 'order_logged', eventVersion: 'v1', elementPath: ['items', '[]', 'sku'] },
        ]),
      ],
    };
    const snapshot = JSON.stringify(baseInput);

    for (const badProvenance of [
      { toolName: '', toolVersion: '1.0', tier: 0 },
      { toolName: 'tool\nname', toolVersion: '1.0', tier: 0 },
      { toolName: 'tool', toolVersion: '1.0', tier: 3 },
      null,
    ]) {
      let caught: unknown;
      try {
        compareLogConsumerArrayObjectFields({
          ...baseInput,
          provenance: badProvenance as unknown as TrustedToolProvenance,
        });
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(NormalizationError);
      expect((caught as NormalizationError).reason).toBe('invalid_provenance');
    }

    expect(JSON.stringify(baseInput)).toBe(snapshot);
  });

  it('rejects log payload fields, malformed element paths, duplicate identifiers, and traversal bound violations', () => {
    const valid = singleProducerInventory('1', [
      event('order_logged', 'v1', [arrayField('items', [objectVariant('v', [primitive('sku')])])]),
    ]);

    // Rejects unexpected payload field on schema node
    const withPayload = singleProducerInventory('1', [
      event('order_logged', 'v1', [
        arrayField('items', [
          objectVariant('v', [{ ...primitive('sku'), value: 'secret-payload' } as never]),
        ]),
      ]),
    ]);
    expect(() =>
      compareLogConsumerArrayObjectFields({ before: withPayload, after: valid, consumers: [] }),
    ).toThrow('invalid input');

    // Rejects malformed element paths
    for (const badPath of [[], ['items', 'sku'], ['items.sku'], ['[]', 'sku'], ['items', '[]']]) {
      expect(() =>
        compareLogConsumerArrayObjectFields({
          before: valid,
          after: valid,
          consumers: [
            consumer('reader', [
              { event: 'order_logged', eventVersion: 'v1', elementPath: badPath },
            ]),
          ],
        }),
      ).toThrow('invalid input');
    }

    // Rejects duplicate variant IDs
    const dupVariants = singleProducerInventory('1', [
      event('order_logged', 'v1', [
        arrayField('items', [
          objectVariant('same', [primitive('sku')]),
          objectVariant('same', [primitive('sku')]),
        ]),
      ]),
    ]);
    expect(() =>
      compareLogConsumerArrayObjectFields({ before: dupVariants, after: valid, consumers: [] }),
    ).toThrow('invalid input');

    // Rejects excessive schema depth (> 8)
    let deepFields: readonly LogArrayObjectField[] = [primitive('leaf')];
    for (let i = 0; i < 5; i += 1) {
      deepFields = [arrayField(`arr${i}`, [objectVariant(`v${i}`, deepFields)])];
    }
    const tooDeep = singleProducerInventory('1', [event('deep', 'v1', deepFields)]);
    expect(() =>
      compareLogConsumerArrayObjectFields({ before: tooDeep, after: valid, consumers: [] }),
    ).toThrow('invalid input');

    // Rejects cyclic object graphs via depth bounding
    const cyclicProperties: LogArrayObjectField[] = [];
    const cyclicNode: LogArrayObjectField = {
      name: 'loop',
      kind: 'object',
      required: true,
      properties: cyclicProperties,
    };
    cyclicProperties.push(cyclicNode);
    const cyclic = singleProducerInventory('1', [event('cycle', 'v1', [cyclicNode])]);
    expect(() =>
      compareLogConsumerArrayObjectFields({ before: cyclic, after: valid, consumers: [] }),
    ).toThrow('invalid input');

    // Rejects oversized shared-reference node graphs (> 10,000 nodes)
    const manyInner = Array.from({ length: 120 }, (_, i) =>
      objectVariant(`inner_${i}`, [primitive('sku')]),
    );
    const manyOuter = Array.from({ length: 100 }, (_, i) =>
      objectVariant(`outer_${i}`, [arrayField('lines', manyInner)]),
    );
    const combinatorial = singleProducerInventory('1', [
      event('burst', 'v1', [arrayField('orders', manyOuter)]),
    ]);
    expect(() =>
      compareLogConsumerArrayObjectFields({
        before: combinatorial,
        after: combinatorial,
        consumers: [
          consumer('reader', [
            {
              event: 'burst',
              eventVersion: 'v1',
              elementPath: ['orders', '[]', 'lines', '[]', 'sku'],
            },
          ]),
        ],
      }),
    ).toThrow('invalid input');
  });
});
