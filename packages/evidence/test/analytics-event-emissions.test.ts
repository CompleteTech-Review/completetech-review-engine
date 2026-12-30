import { describe, expect, it } from 'vitest';
import type { AnalyticsEventInventory } from '../src/analytics-event-delta.js';
import {
  ANALYTICS_EVENT_EMISSIONS_VERSION,
  checkAnalyticsEventEmissions,
} from '../src/analytics-event-emissions.js';

const prop = (name: string, type = 'string', required = false) => ({ name, type, required });
const eventDecl = (name: string, properties = [prop('id', 'string', true)]) => ({
  name,
  properties,
});
const schema = (...events: ReturnType<typeof eventDecl>[]): AnalyticsEventInventory => ({
  complete: true,
  events,
});
const emitProp = (name: string, type = 'string') => ({ name, type });
const emission = (
  event: string,
  path: string,
  line: number,
  properties = [emitProp('id', 'string')],
  hasDynamicProperties = false,
) => ({ event, path, line, properties, hasDynamicProperties });

const check = (inv: unknown, emissions: unknown) =>
  checkAnalyticsEventEmissions({ schema: inv as never, emissions: emissions as never });

describe('analytics event emissions', () => {
  it('returns complete with no diagnostics for matching events in different files and optional omissions', () => {
    const inv = schema(
      eventDecl('checkout_started', [
        prop('id', 'string', true),
        prop('amount', 'number', true),
        prop('coupon', 'string', false),
        prop('note', 'string | null', false),
      ]),
    );
    const result = check(inv, [
      emission('checkout_started', 'src/web/checkout.ts', 14, [
        emitProp('id', 'string'),
        emitProp('amount', 'number'),
      ]),
      emission('checkout_started', 'src/mobile/cart.ts', 42, [
        emitProp('id', 'string'),
        emitProp('amount', 'number'),
        emitProp('note', 'string'),
      ]),
    ]);
    expect(result).toEqual({
      validatorVersion: ANALYTICS_EVENT_EMISSIONS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('reports undeclared events with call-site path and line', () => {
    const inv = schema(eventDecl('signup', [prop('user_id', 'string', true)]));
    const result = check(inv, [
      emission('unknown_click', 'src/ui/button.tsx', 27, [emitProp('label', 'string')]),
    ]);
    expect(result).toEqual({
      validatorVersion: ANALYTICS_EVENT_EMISSIONS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'undeclared-event',
          event: 'unknown_click',
          path: 'src/ui/button.tsx',
          line: 27,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports missing required properties and incompatible property types', () => {
    const inv = schema(
      eventDecl('purchase', [
        prop('order_id', 'string', true),
        prop('total', 'number', true),
        prop('currency', 'string', false),
      ]),
    );
    const result = check(inv, [
      emission('purchase', 'src/billing/submit.ts', 88, [
        emitProp('total', 'string'),
        emitProp('currency', 'boolean'),
      ]),
    ]);
    expect(result.status).toBe('complete');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([
      {
        code: 'incompatible-property-type',
        event: 'purchase',
        property: 'currency',
        expectedType: 'string',
        actualType: 'boolean',
        path: 'src/billing/submit.ts',
        line: 88,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'incompatible-property-type',
        event: 'purchase',
        property: 'total',
        expectedType: 'number',
        actualType: 'string',
        path: 'src/billing/submit.ts',
        line: 88,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'missing-required-property',
        event: 'purchase',
        property: 'order_id',
        path: 'src/billing/submit.ts',
        line: 88,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('accepts union-compatible emitted types and rejects wider unions', () => {
    const inv = schema(eventDecl('view', [prop('ref', 'string | null', true)]));
    expect(
      check(inv, [emission('view', 'src/page.ts', 1, [emitProp('ref', 'null')])]).diagnostics,
    ).toEqual([]);
    expect(
      check(inv, [emission('view', 'src/page.ts', 2, [emitProp('ref', 'string | number')])])
        .diagnostics,
    ).toEqual([
      {
        code: 'incompatible-property-type',
        event: 'view',
        property: 'ref',
        expectedType: 'string | null',
        actualType: 'string | number',
        path: 'src/page.ts',
        line: 2,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats dynamic spreads as uncertain for missing required properties while still checking known types', () => {
    const inv = schema(
      eventDecl('checkout', [prop('id', 'string', true), prop('amount', 'number', true)]),
    );
    const result = check(inv, [
      emission('checkout', 'src/flow/step.ts', 19, [emitProp('amount', 'string')], true),
    ]);
    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([
      {
        code: 'incompatible-property-type',
        event: 'checkout',
        property: 'amount',
        expectedType: 'number',
        actualType: 'string',
        path: 'src/flow/step.ts',
        line: 19,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'inconclusive',
        reason: 'dynamic-properties',
        event: 'checkout',
        property: 'id',
        path: 'src/flow/step.ts',
        line: 19,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns complete when dynamic spread is present but all required properties are already known and compatible', () => {
    const inv = schema(eventDecl('checkout', [prop('id', 'string', true)]));
    const result = check(inv, [
      emission('checkout', 'src/flow/step.ts', 5, [emitProp('id', 'string')], true),
    ]);
    expect(result).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('treats incomplete schemas as inconclusive for undeclared events while reporting known conflicts', () => {
    const inv: AnalyticsEventInventory = {
      complete: false,
      events: [eventDecl('checkout', [prop('id', 'string', true)])],
    };
    const result = check(inv, [
      emission('maybe_declared', 'src/a.ts', 10, []),
      emission('checkout', 'src/b.ts', 20, [emitProp('id', 'number')]),
    ]);
    expect(result.status).toBe('inconclusive');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics).toEqual([
      {
        code: 'incompatible-property-type',
        event: 'checkout',
        property: 'id',
        expectedType: 'string',
        actualType: 'number',
        path: 'src/b.ts',
        line: 20,
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'inconclusive',
        reason: 'incomplete-schema',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'inconclusive',
        reason: 'incomplete-schema',
        event: 'maybe_declared',
        path: 'src/a.ts',
        line: 10,
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('rejects duplicate events, duplicate properties, duplicate call sites, invalid paths, and oversized inputs', () => {
    const inv = schema(eventDecl('checkout', [prop('id', 'string', true)]));

    // Duplicate event or property declarations in schema
    expect(() => check(schema(eventDecl('checkout'), eventDecl('checkout')), [])).toThrow(
      'duplicate event declaration',
    );
    expect(() => check(schema(eventDecl('checkout', [prop('id'), prop('id')])), [])).toThrow(
      'duplicate property declaration',
    );

    // Duplicate emission call site (same event, path, line)
    expect(() =>
      check(inv, [emission('checkout', 'src/a.ts', 10), emission('checkout', 'src/a.ts', 10)]),
    ).toThrow('duplicate event emission');

    // Duplicate emitted property on one call site
    expect(() =>
      check(inv, [emission('checkout', 'src/a.ts', 10, [emitProp('id'), emitProp('id')])]),
    ).toThrow('duplicate emitted property');

    // Invalid paths and lines
    for (const badPath of [
      '',
      '/abs/path.ts',
      '../escape.ts',
      'src/../escape.ts',
      'src\\a.ts',
      'C:/a.ts',
      'a//b.ts',
      'a/./b.ts',
    ]) {
      expect(() => check(inv, [emission('checkout', badPath, 1)])).toThrow(
        'invalid call-site path',
      );
    }
    for (const badLine of [0, -1, 1.5, 1_000_001]) {
      expect(() => check(inv, [emission('checkout', 'src/a.ts', badLine)])).toThrow(
        'invalid call-site line',
      );
    }

    // Missing explicit dynamic flag
    expect(() =>
      check(inv, [{ event: 'checkout', path: 'src/a.ts', line: 1, properties: [] }]),
    ).toThrow('invalid event emission');

    // Oversized emissions
    expect(() =>
      check(
        inv,
        Array.from({ length: 1001 }, (_, i) => emission('checkout', 'src/a.ts', i + 1)),
      ),
    ).toThrow('invalid or oversized input');

    // Oversized emitted properties
    expect(() =>
      check(inv, [
        emission(
          'checkout',
          'src/a.ts',
          1,
          Array.from({ length: 10001 }, (_, i) => emitProp(`p_${i}`)),
        ),
      ]),
    ).toThrow('invalid or oversized input');
  });

  it('produces deterministic output for reordered inputs, does not mutate, and never retains property values', () => {
    const inv = schema(
      eventDecl('z_event', [prop('id', 'string', true)]),
      eventDecl('a_event', [prop('id', 'string', true)]),
    );
    const e1 = {
      event: 'z_event',
      path: 'src/z.ts',
      line: 12,
      properties: [{ name: 'id', type: 'number', value: 'secret-payload-value' }],
      hasDynamicProperties: false,
    };
    const e2 = {
      event: 'a_event',
      path: 'src/a.ts',
      line: 3,
      properties: [],
      hasDynamicProperties: false,
    };

    const reorderedInv: AnalyticsEventInventory = {
      complete: true,
      events: inv.events.slice().reverse(),
    };
    const snapshot = structuredClone({ inv, emissions: [e1, e2] });
    const first = check(inv, [e1, e2]);
    const second = check(reorderedInv, [e2, e1]);

    expect(first).toEqual(second);
    expect({ inv, emissions: [e1, e2] }).toEqual(snapshot);
    expect(JSON.stringify(first)).not.toContain('secret-payload-value');
    expect(first.evidenceLevel).toBe('model_inferred');
    for (const diagnostic of first.diagnostics) {
      expect(diagnostic.evidenceLevel).toBe('model_inferred');
    }
  });
});
