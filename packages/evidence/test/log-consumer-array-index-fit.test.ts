import { describe, expect, it } from 'vitest';
import {
  LOG_CONSUMER_ARRAY_INDEX_FIT_VERSION,
  compareLogConsumerArrayIndexFit,
  type LogArrayIndexFitConsumer,
  type LogArrayIndexFitProducer,
  type LogArrayIndexFitProducerField,
  type LogArrayIndexFitSnapshot,
} from '../src/log-consumer-array-index-fit.js';

const field = (
  path: readonly string[],
  minItems: number,
  maxItems: number | 'unbounded',
  presence: 'required' | 'optional' = 'required',
): LogArrayIndexFitProducerField => ({ path, presence, bounds: { minItems, maxItems } });

const producer = (
  id: string,
  variants: readonly {
    readonly id: string;
    readonly fields: readonly LogArrayIndexFitProducerField[];
    readonly complete?: boolean;
  }[],
  event = 'batch',
  eventVersion = 'v1',
  complete = true,
): LogArrayIndexFitProducer => ({
  id,
  events: [
    {
      name: event,
      version: eventVersion,
      complete,
      variants: variants.map((variant) => ({
        id: variant.id,
        complete: variant.complete ?? true,
        fields: variant.fields,
      })),
    },
  ],
});

const consumer = (
  id: string,
  requirements: readonly {
    readonly producerId?: string;
    readonly event?: string;
    readonly eventVersion?: string;
    readonly variantId?: string;
    readonly path: readonly string[];
    readonly index: number;
    readonly required?: boolean;
  }[],
  schemaVersion = 's1',
): LogArrayIndexFitConsumer => ({
  id,
  schemaVersion,
  requirements: requirements.map((req) => ({
    producerId: req.producerId ?? 'prod_a',
    event: req.event ?? 'batch',
    eventVersion: req.eventVersion ?? 'v1',
    variantId: req.variantId ?? 'default',
    path: req.path,
    index: req.index,
    required: req.required ?? true,
  })),
});

const snapshot = (
  version: string,
  producers: readonly LogArrayIndexFitProducer[],
  consumers: readonly LogArrayIndexFitConsumer[],
  complete = true,
): LogArrayIndexFitSnapshot => ({ complete, version, producers, consumers });

describe('log consumer array index fit', () => {
  it('flags exact length boundary as unreachable and separates optional elements that may still exist', () => {
    const result = compareLogConsumerArrayIndexFit({
      before: snapshot(
        '1.0',
        [producer('prod_a', [{ id: 'default', fields: [field(['items'], 1, 4)] }])],
        [
          consumer('c_guaranteed', [{ path: ['items'], index: 0 }]),
          consumer('c_maybe', [{ path: ['items'], index: 1 }]),
          consumer('c_impossible', [{ path: ['items'], index: 2 }]),
          consumer('c_optional_req', [{ path: ['items'], index: 1, required: false }]),
        ],
      ),
      after: snapshot(
        '2.0',
        [producer('prod_a', [{ id: 'default', fields: [field(['items'], 1, 2)] }])],
        [
          consumer('c_guaranteed', [{ path: ['items'], index: 0 }]),
          consumer('c_maybe', [{ path: ['items'], index: 1 }]),
          consumer('c_impossible', [{ path: ['items'], index: 2 }]),
          consumer('c_optional_req', [{ path: ['items'], index: 1, required: false }]),
        ],
      ),
    });

    expect(result.validatorVersion).toBe(LOG_CONSUMER_ARRAY_INDEX_FIT_VERSION);
    expect(result.beforeVersion).toBe('1.0');
    expect(result.afterVersion).toBe('2.0');
    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'index-unreachable',
        producerId: 'prod_a',
        event: 'batch',
        eventVersion: 'v1',
        variantId: 'default',
        path: ['items'],
        consumerId: 'c_impossible',
        beforeSchemaVersion: 's1',
        afterSchemaVersion: 's1',
        beforeIndex: 2,
        afterIndex: 2,
        beforeMaxItems: 4,
        afterMaxItems: 2,
      },
      {
        code: 'optional-element-may-exist',
        producerId: 'prod_a',
        event: 'batch',
        eventVersion: 'v1',
        variantId: 'default',
        path: ['items'],
        consumerId: 'c_maybe',
        beforeSchemaVersion: 's1',
        afterSchemaVersion: 's1',
        index: 1,
        required: true,
        fieldPresence: 'required',
        afterMinItems: 1,
        afterMaxItems: 2,
      },
      {
        code: 'optional-element-may-exist',
        producerId: 'prod_a',
        event: 'batch',
        eventVersion: 'v1',
        variantId: 'default',
        path: ['items'],
        consumerId: 'c_optional_req',
        beforeSchemaVersion: 's1',
        afterSchemaVersion: 's1',
        index: 1,
        required: false,
        fieldPresence: 'required',
        afterMinItems: 1,
        afterMaxItems: 2,
      },
    ]);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('traffic');
    expect(serialized).not.toContain('runtime');
    expect(serialized).not.toContain('delivered');
  });

  it('handles index zero when maxItems shrinks to 0 vs 1', () => {
    const result = compareLogConsumerArrayIndexFit({
      before: snapshot(
        '1',
        [
          producer('prod_a', [
            { id: 'empty_now', fields: [field(['items'], 0, 2)] },
            { id: 'singleton_now', fields: [field(['items'], 1, 2)] },
          ]),
        ],
        [
          consumer('c1', [
            { variantId: 'empty_now', path: ['items'], index: 0 },
            { variantId: 'singleton_now', path: ['items'], index: 0 },
          ]),
        ],
      ),
      after: snapshot(
        '2',
        [
          producer('prod_a', [
            { id: 'empty_now', fields: [field(['items'], 0, 0)] },
            { id: 'singleton_now', fields: [field(['items'], 1, 1)] },
          ]),
        ],
        [
          consumer('c1', [
            { variantId: 'empty_now', path: ['items'], index: 0 },
            { variantId: 'singleton_now', path: ['items'], index: 0 },
          ]),
        ],
      ),
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'index-unreachable',
        variantId: 'empty_now',
        afterIndex: 0,
        afterMaxItems: 0,
      }),
    ]);
  });

  it('treats unbounded arrays as reachable and flags narrowing from unbounded to finite', () => {
    const result = compareLogConsumerArrayIndexFit({
      before: snapshot(
        '1',
        [
          producer('prod_a', [
            { id: 'still_unbounded', fields: [field(['items'], 1, 'unbounded')] },
            { id: 'narrowed', fields: [field(['items'], 1, 'unbounded')] },
          ]),
        ],
        [
          consumer('c1', [
            { variantId: 'still_unbounded', path: ['items'], index: 5 },
            { variantId: 'narrowed', path: ['items'], index: 5 },
          ]),
        ],
      ),
      after: snapshot(
        '2',
        [
          producer('prod_a', [
            { id: 'still_unbounded', fields: [field(['items'], 1, 'unbounded')] },
            { id: 'narrowed', fields: [field(['items'], 1, 3)] },
          ]),
        ],
        [
          consumer('c1', [
            { variantId: 'still_unbounded', path: ['items'], index: 5 },
            { variantId: 'narrowed', path: ['items'], index: 5 },
          ]),
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'index-unreachable',
        variantId: 'narrowed',
        beforeMaxItems: 'unbounded',
        afterMaxItems: 3,
      }),
      expect.objectContaining({
        code: 'optional-element-may-exist',
        variantId: 'still_unbounded',
        afterMaxItems: 'unbounded',
      }),
    ]);
  });

  it('matches nested structured field paths without flattening dots', () => {
    const result = compareLogConsumerArrayIndexFit({
      before: snapshot(
        '1',
        [
          producer('prod_a', [
            {
              id: 'default',
              fields: [field(['a.b', 'c'], 3, 5), field(['a', 'b.c'], 3, 5)],
            },
          ]),
        ],
        [
          consumer('c_dot_left', [{ path: ['a.b', 'c'], index: 2 }]),
          consumer('c_dot_right', [{ path: ['a', 'b.c'], index: 2 }]),
        ],
      ),
      after: snapshot(
        '2',
        [
          producer('prod_a', [
            {
              id: 'default',
              fields: [field(['a.b', 'c'], 1, 2), field(['a', 'b.c'], 3, 5)],
            },
          ]),
        ],
        [
          consumer('c_dot_left', [{ path: ['a.b', 'c'], index: 2 }]),
          consumer('c_dot_right', [{ path: ['a', 'b.c'], index: 2 }]),
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'index-unreachable',
        consumerId: 'c_dot_left',
        path: ['a.b', 'c'],
      }),
    ]);
  });

  it('does not flag a consumer moving to a valid position in the same revision', () => {
    const result = compareLogConsumerArrayIndexFit({
      before: snapshot(
        '1',
        [producer('prod_a', [{ id: 'default', fields: [field(['items'], 2, 4)] }])],
        [consumer('c_moved', [{ path: ['items'], index: 2 }], 's1')],
      ),
      after: snapshot(
        '2',
        [producer('prod_a', [{ id: 'default', fields: [field(['items'], 2, 2)] }])],
        [consumer('c_moved', [{ path: ['items'], index: 1 }], 's2')],
      ),
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps an unrelated variant retaining capacity unaffected', () => {
    const result = compareLogConsumerArrayIndexFit({
      before: snapshot(
        '1',
        [
          producer('prod_a', [
            { id: 'v_shrunk', fields: [field(['items'], 3, 5)] },
            { id: 'v_retained', fields: [field(['items'], 3, 5)] },
          ]),
        ],
        [
          consumer('c_shrunk', [{ variantId: 'v_shrunk', path: ['items'], index: 2 }]),
          consumer('c_retained', [{ variantId: 'v_retained', path: ['items'], index: 2 }]),
        ],
      ),
      after: snapshot(
        '2',
        [
          producer('prod_a', [
            { id: 'v_shrunk', fields: [field(['items'], 1, 2)] },
            { id: 'v_retained', fields: [field(['items'], 3, 5)] },
          ]),
        ],
        [
          consumer('c_shrunk', [{ variantId: 'v_shrunk', path: ['items'], index: 2 }]),
          consumer('c_retained', [{ variantId: 'v_retained', path: ['items'], index: 2 }]),
        ],
      ),
    });

    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'index-unreachable',
        variantId: 'v_shrunk',
        consumerId: 'c_shrunk',
      }),
    ]);
  });

  it('keeps uncertain joins separate and marks status inconclusive', () => {
    const result = compareLogConsumerArrayIndexFit({
      before: snapshot(
        '1',
        [
          producer('prod_a', [
            { id: 'incomplete_var', complete: false, fields: [field(['items'], 0, 5)] },
            {
              id: 'missing_bounds',
              fields: [{ path: ['items'], presence: 'required', bounds: null }],
            },
            { id: 'complete_var', fields: [field(['items'], 3, 5)] },
          ]),
        ],
        [
          consumer('c_incomplete', [{ variantId: 'incomplete_var', path: ['items'], index: 2 }]),
          consumer('c_missing', [{ variantId: 'missing_bounds', path: ['items'], index: 2 }]),
          consumer('c_complete', [{ variantId: 'complete_var', path: ['items'], index: 2 }]),
        ],
      ),
      after: snapshot(
        '2',
        [
          producer('prod_a', [
            { id: 'incomplete_var', complete: true, fields: [field(['items'], 0, 1)] },
            { id: 'missing_bounds', fields: [field(['items'], 0, 1)] },
            { id: 'complete_var', fields: [field(['items'], 0, 1)] },
          ]),
        ],
        [
          consumer('c_incomplete', [{ variantId: 'incomplete_var', path: ['items'], index: 2 }]),
          consumer('c_missing', [{ variantId: 'missing_bounds', path: ['items'], index: 2 }]),
          consumer('c_complete', [{ variantId: 'complete_var', path: ['items'], index: 2 }]),
        ],
      ),
    });

    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'index-unreachable', variantId: 'complete_var' }),
      expect.objectContaining({ code: 'incomplete-scope', variantId: 'incomplete_var' }),
      expect.objectContaining({ code: 'missing-observation', variantId: 'missing_bounds' }),
    ]);
  });

  it('ignores non-retained consumers added or removed between revisions', () => {
    const result = compareLogConsumerArrayIndexFit({
      before: snapshot(
        '1',
        [producer('prod_a', [{ id: 'default', fields: [field(['items'], 3, 5)] }])],
        [consumer('c_removed', [{ path: ['items'], index: 2 }])],
      ),
      after: snapshot(
        '2',
        [producer('prod_a', [{ id: 'default', fields: [field(['items'], 0, 1)] }])],
        [consumer('c_added', [{ path: ['items'], index: 2 }])],
      ),
    });

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects non-safe/negative integers, ambiguous identities, and inverted bounds', () => {
    const validSnap = snapshot(
      '1',
      [producer('prod_a', [{ id: 'default', fields: [field(['items'], 0, 3)] }])],
      [consumer('c1', [{ path: ['items'], index: 0 }])],
    );

    // Negative index
    expect(() =>
      compareLogConsumerArrayIndexFit({
        before: validSnap,
        after: snapshot('2', validSnap.producers, [
          consumer('c1', [{ path: ['items'], index: -1 }]),
        ]),
      }),
    ).toThrow('invalid input');

    // Fractional index
    expect(() =>
      compareLogConsumerArrayIndexFit({
        before: validSnap,
        after: snapshot('2', validSnap.producers, [
          consumer('c1', [{ path: ['items'], index: 1.5 }]),
        ]),
      }),
    ).toThrow('invalid input');

    // Unsafe integer
    expect(() =>
      compareLogConsumerArrayIndexFit({
        before: validSnap,
        after: snapshot('2', validSnap.producers, [
          consumer('c1', [{ path: ['items'], index: Number.MAX_SAFE_INTEGER + 1 }]),
        ]),
      }),
    ).toThrow('invalid input');

    // Inverted bounds
    expect(() =>
      compareLogConsumerArrayIndexFit({
        before: snapshot(
          '1',
          [producer('prod_a', [{ id: 'default', fields: [field(['items'], 4, 2)] }])],
          [],
        ),
        after: validSnap,
      }),
    ).toThrow('invalid input');

    // Duplicate variant id
    expect(() =>
      compareLogConsumerArrayIndexFit({
        before: snapshot(
          '1',
          [
            producer('prod_a', [
              { id: 'dup', fields: [] },
              { id: 'dup', fields: [] },
            ]),
          ],
          [],
        ),
        after: validSnap,
      }),
    ).toThrow('invalid input');

    // Duplicate consumer requirement
    expect(() =>
      compareLogConsumerArrayIndexFit({
        before: snapshot('1', validSnap.producers, [
          consumer('c1', [
            { path: ['items'], index: 0 },
            { path: ['items'], index: 1 },
          ]),
        ]),
        after: validSnap,
      }),
    ).toThrow('invalid input');
  });

  it('sorts diagnostics deterministically across producers, paths, consumers, and codes', () => {
    const result = compareLogConsumerArrayIndexFit({
      before: snapshot(
        '1',
        [
          producer('prod_b', [{ id: 'default', fields: [field(['items'], 2, 5)] }]),
          producer('prod_a', [{ id: 'default', fields: [field(['z'], 2, 5), field(['a'], 2, 5)] }]),
        ],
        [
          consumer('c_z', [
            { producerId: 'prod_b', path: ['items'], index: 3 },
            { producerId: 'prod_a', path: ['a'], index: 3 },
          ]),
          consumer('c_a', [
            { producerId: 'prod_a', path: ['z'], index: 3 },
            { producerId: 'prod_a', path: ['a'], index: 3 },
          ]),
        ],
      ),
      after: snapshot(
        '2',
        [
          producer('prod_b', [{ id: 'default', fields: [field(['items'], 1, 2)] }]),
          producer('prod_a', [{ id: 'default', fields: [field(['z'], 1, 2), field(['a'], 1, 2)] }]),
        ],
        [
          consumer('c_z', [
            { producerId: 'prod_b', path: ['items'], index: 3 },
            { producerId: 'prod_a', path: ['a'], index: 3 },
          ]),
          consumer('c_a', [
            { producerId: 'prod_a', path: ['z'], index: 3 },
            { producerId: 'prod_a', path: ['a'], index: 3 },
          ]),
        ],
      ),
    });

    expect(
      result.diagnostics.map((d) => `${d.producerId}:${d.path.join('/')}:${d.consumerId}`),
    ).toEqual(['prod_a:a:c_a', 'prod_a:a:c_z', 'prod_a:z:c_a', 'prod_b:items:c_z']);
  });
});
