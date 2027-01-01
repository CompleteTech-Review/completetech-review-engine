import { describe, expect, it } from 'vitest';
import {
  ANALYTICS_EVENT_PROPERTY_SWAP_VERSION,
  detectAnalyticsEventPropertySwaps,
  type AnalyticsEventCallSite,
  type AnalyticsEventCallSiteSnapshot,
} from '../src/analytics-event-property-swap.js';

const prop = (name: string, bindingId: string, type = 'string') => ({ name, bindingId, type });

const callSite = (
  callSiteId: string,
  event: string,
  eventVersion: string,
  path: string,
  line: number,
  properties: ReturnType<typeof prop>[],
  hasAmbiguousSpread = false,
): AnalyticsEventCallSite => ({
  callSiteId,
  event,
  eventVersion,
  source: { path, line },
  properties,
  hasAmbiguousSpread,
});

const snapshot = (
  callSites: AnalyticsEventCallSite[],
  complete = true,
): AnalyticsEventCallSiteSnapshot => ({
  complete,
  callSites,
});

describe('analytics event property swap detection', () => {
  it('reports a same-type reciprocal swap once with names, bindings, and source locations', () => {
    const before = snapshot([
      callSite('checkout-submit', 'checkout_completed', '1.0.0', 'src/checkout.ts', 42, [
        prop('sourceId', 'expr.source_id', 'string'),
        prop('targetId', 'expr.target_id', 'string'),
        prop('currency', 'expr.currency', 'string'),
      ]),
    ]);
    const after = snapshot([
      callSite('checkout-submit', 'checkout_completed', '1.0.0', 'src/checkout.ts', 48, [
        prop('targetId', 'expr.source_id', 'string'),
        prop('sourceId', 'expr.target_id', 'string'),
        prop('currency', 'expr.currency', 'string'),
      ]),
    ]);

    const result = detectAnalyticsEventPropertySwaps({ before, after });

    expect(result).toEqual({
      validatorVersion: ANALYTICS_EVENT_PROPERTY_SWAP_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      swaps: [
        {
          callSiteId: 'checkout-submit',
          event: 'checkout_completed',
          eventVersion: '1.0.0',
          properties: ['sourceId', 'targetId'],
          beforeBindings: ['expr.source_id', 'expr.target_id'],
          afterBindings: ['expr.target_id', 'expr.source_id'],
          beforeSource: { path: 'src/checkout.ts', line: 42 },
          afterSource: { path: 'src/checkout.ts', line: 48 },
          evidenceLevel: 'model_inferred',
        },
      ],
      diagnostics: [],
    });
  });

  it('reports multiple disjoint swaps deterministically regardless of input order', () => {
    const beforeSites = [
      callSite('site-a', 'order_updated', '2.0.0', 'src/order.ts', 10, [
        prop('fromAccount', 'expr.from_account'),
        prop('toAccount', 'expr.to_account'),
        prop('billingZip', 'expr.billing_zip'),
        prop('shippingZip', 'expr.shipping_zip'),
      ]),
    ];
    const afterSites = [
      callSite('site-a', 'order_updated', '2.0.0', 'src/order.ts', 14, [
        prop('shippingZip', 'expr.billing_zip'),
        prop('toAccount', 'expr.from_account'),
        prop('billingZip', 'expr.shipping_zip'),
        prop('fromAccount', 'expr.to_account'),
      ]),
    ];

    const first = detectAnalyticsEventPropertySwaps({
      before: snapshot(beforeSites),
      after: snapshot(afterSites),
    });
    const second = detectAnalyticsEventPropertySwaps({
      before: snapshot([
        {
          ...beforeSites[0]!,
          properties: [...beforeSites[0]!.properties].reverse(),
        },
      ]),
      after: snapshot([
        {
          ...afterSites[0]!,
          properties: [...afterSites[0]!.properties].reverse(),
        },
      ]),
    });

    expect(first).toEqual(second);
    expect(first.swaps.map((s) => s.properties)).toEqual([
      ['billingZip', 'shippingZip'],
      ['fromAccount', 'toAccount'],
    ]);
    expect(first.status).toBe('complete');
    expect(first.evidenceLevel).toBe('model_inferred');
  });

  it('does not cross-match unrelated call sites sharing an event or different event versions', () => {
    const before = snapshot([
      callSite('site-one', 'item_viewed', '1.0.0', 'src/one.ts', 10, [
        prop('left', 'expr.a'),
        prop('right', 'expr.b'),
      ]),
      callSite('site-two', 'item_viewed', '1.0.0', 'src/two.ts', 20, [
        prop('left', 'expr.b'),
        prop('right', 'expr.a'),
      ]),
      callSite('site-three', 'item_viewed', '1.0.0', 'src/three.ts', 30, [
        prop('left', 'expr.x'),
        prop('right', 'expr.y'),
      ]),
    ]);
    const after = snapshot([
      callSite('site-one', 'item_viewed', '1.0.0', 'src/one.ts', 10, [
        prop('left', 'expr.a'),
        prop('right', 'expr.b'),
      ]),
      callSite('site-two', 'item_viewed', '1.0.0', 'src/two.ts', 20, [
        prop('left', 'expr.b'),
        prop('right', 'expr.a'),
      ]),
      callSite('site-three', 'item_viewed', '2.0.0', 'src/three.ts', 30, [
        prop('left', 'expr.y'),
        prop('right', 'expr.x'),
      ]),
    ]);

    const result = detectAnalyticsEventPropertySwaps({ before, after });

    expect(result.swaps).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.status).toBe('complete');
  });

  it('excludes one-way reassignments, ordinary renames, identical bindings, and unchanged bindings', () => {
    const before = snapshot([
      callSite('one-way', 'evt', '1.0.0', 'src/a.ts', 1, [
        prop('a', 'expr.x'),
        prop('b', 'expr.y'),
      ]),
      callSite('rename', 'evt', '1.0.0', 'src/b.ts', 2, [
        prop('oldName', 'expr.val'),
        prop('other', 'expr.other'),
      ]),
      callSite('identical', 'evt', '1.0.0', 'src/c.ts', 3, [
        prop('a', 'expr.same'),
        prop('b', 'expr.same'),
      ]),
      callSite('unchanged', 'evt', '1.0.0', 'src/d.ts', 4, [
        prop('a', 'expr.alpha'),
        prop('b', 'expr.beta'),
      ]),
    ]);
    const after = snapshot([
      callSite('one-way', 'evt', '1.0.0', 'src/a.ts', 1, [
        prop('a', 'expr.y'),
        prop('b', 'expr.z'),
      ]),
      callSite('rename', 'evt', '1.0.0', 'src/b.ts', 2, [
        prop('newName', 'expr.val'),
        prop('other', 'expr.other'),
      ]),
      callSite('identical', 'evt', '1.0.0', 'src/c.ts', 3, [
        prop('a', 'expr.same'),
        prop('b', 'expr.same'),
      ]),
      callSite('unchanged', 'evt', '1.0.0', 'src/d.ts', 4, [
        prop('a', 'expr.alpha'),
        prop('b', 'expr.beta'),
      ]),
    ]);

    const result = detectAnalyticsEventPropertySwaps({ before, after });

    expect(result.swaps).toEqual([]);
    expect(result.diagnostics).toEqual([]);
    expect(result.status).toBe('complete');
  });

  it('excludes ambiguous spreads and reports them as inconclusive while preserving other swaps', () => {
    const before = snapshot([
      callSite('spread-site', 'evt', '1.0.0', 'src/spread.ts', 5, [
        prop('a', 'expr.x'),
        prop('b', 'expr.y'),
      ]),
      callSite('clean-site', 'evt', '1.0.0', 'src/clean.ts', 12, [
        prop('p', 'expr.one'),
        prop('q', 'expr.two'),
      ]),
    ]);
    const after = snapshot([
      callSite(
        'spread-site',
        'evt',
        '1.0.0',
        'src/spread.ts',
        6,
        [prop('a', 'expr.y'), prop('b', 'expr.x')],
        true,
      ),
      callSite('clean-site', 'evt', '1.0.0', 'src/clean.ts', 12, [
        prop('p', 'expr.two'),
        prop('q', 'expr.one'),
      ]),
    ]);

    const result = detectAnalyticsEventPropertySwaps({ before, after });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.swaps).toHaveLength(1);
    expect(result.swaps[0]?.callSiteId).toBe('clean-site');
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-spread',
        revision: 'after',
        callSiteId: 'spread-site',
        event: 'evt',
        eventVersion: '1.0.0',
        source: { path: 'src/spread.ts', line: 6 },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('retains incomplete coverage diagnostics in both revisions while reporting determinate swaps', () => {
    const before = snapshot(
      [
        callSite('site-1', 'evt', '1.0.0', 'src/a.ts', 10, [
          prop('first', 'expr.one'),
          prop('second', 'expr.two'),
        ]),
      ],
      false,
    );
    const after = snapshot(
      [
        callSite('site-1', 'evt', '1.0.0', 'src/a.ts', 11, [
          prop('first', 'expr.two'),
          prop('second', 'expr.one'),
        ]),
      ],
      false,
    );

    const result = detectAnalyticsEventPropertySwaps({ before, after });

    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.swaps).toHaveLength(1);
    expect(result.diagnostics).toEqual([
      { code: 'incomplete-coverage', revision: 'after', evidenceLevel: 'model_inferred' },
      { code: 'incomplete-coverage', revision: 'before', evidenceLevel: 'model_inferred' },
    ]);
  });

  it('never retains payload values and rejects invalid paths, duplicates, and oversized inputs', () => {
    const rawPropA = { ...prop('a', 'expr.x'), value: 'secret-payload-value' };
    const rawPropB = { ...prop('b', 'expr.y'), value: 'other-secret-value' };
    const rawSite: AnalyticsEventCallSite = {
      ...callSite('site-1', 'evt', '1.0.0', 'src/a.ts', 1, [rawPropA, rawPropB]),
      ...({ payload: 'must-not-appear' } as object),
    };
    const rawAfter = callSite('site-1', 'evt', '1.0.0', 'src/a.ts', 2, [
      prop('a', 'expr.y'),
      prop('b', 'expr.x'),
    ]);

    const result = detectAnalyticsEventPropertySwaps({
      before: snapshot([rawSite]),
      after: snapshot([rawAfter]),
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-payload-value');
    expect(serialized).not.toContain('other-secret-value');
    expect(serialized).not.toContain('must-not-appear');

    expect(() =>
      detectAnalyticsEventPropertySwaps({
        before: snapshot([callSite('site-1', 'evt', '1.0.0', '/abs/path.ts', 1, [])]),
        after: snapshot([]),
      }),
    ).toThrow('invalid call-site path');

    expect(() =>
      detectAnalyticsEventPropertySwaps({
        before: snapshot([callSite('site-1', 'evt', '1.0.0', 'src/../escape.ts', 1, [])]),
        after: snapshot([]),
      }),
    ).toThrow('invalid call-site path');

    const dup = callSite('site-1', 'evt', '1.0.0', 'src/a.ts', 1, [prop('a', 'expr.x')]);
    expect(() =>
      detectAnalyticsEventPropertySwaps({
        before: snapshot([dup, dup]),
        after: snapshot([]),
      }),
    ).toThrow('duplicate call site');

    const dupProp = callSite('site-1', 'evt', '1.0.0', 'src/a.ts', 1, [
      prop('a', 'expr.x'),
      prop('a', 'expr.y'),
    ]);
    expect(() =>
      detectAnalyticsEventPropertySwaps({
        before: snapshot([dupProp]),
        after: snapshot([]),
      }),
    ).toThrow('duplicate property binding');
  });
});
