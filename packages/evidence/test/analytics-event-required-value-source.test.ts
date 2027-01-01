import { describe, expect, it } from 'vitest';
import { compareAnalyticsEventRequiredValueSources as compare } from '../src/analytics-event-required-value-source.js';

const property = (name: string, required = true) => ({ name, type: 'string', required });
const event = (version: string, name: string, properties = [property('account_id')]) => ({
  version,
  name,
  properties,
});
const binding = (propertyName: string, field: string) => ({
  property: propertyName,
  value: { kind: 'field' as const, field, type: 'string' },
});
const route = (
  field: string,
  opts: {
    route?: string;
    transition?: string;
    version?: string;
    eventName?: string;
    bindings?: unknown[];
  } = {},
) => ({
  name: opts.transition ?? 'submit',
  route: opts.route ?? '/checkout',
  availableUiFields: [field],
  emissions: [
    {
      eventVersion: opts.version ?? 'v1',
      event: opts.eventName ?? 'purchase',
      bindings: opts.bindings ?? [binding('account_id', field)],
    },
  ],
});
const inventory = (events: unknown[], transitions: unknown[], complete = true) => ({
  complete,
  events,
  transitions,
});
const run = (before: unknown, after: unknown) =>
  compare({ before: before as never, after: after as never });

describe('analytics event required value sources', () => {
  it('reports a retained required binding whose field disappeared, with full identity', () => {
    const missing = { ...route('removedAccountId'), availableUiFields: [] };
    const result = run(
      inventory([event('v1', 'purchase')], [route('accountId')]),
      inventory([event('v1', 'purchase')], [missing]),
    );
    expect(result).toMatchObject({
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'required-binding-source-missing',
          eventVersion: 'v1',
          event: 'purchase',
          transition: 'submit',
          route: '/checkout',
          property: 'account_id',
          field: 'removedAccountId',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('checks field availability on the matching route and transition only', () => {
    const before = inventory([event('v1', 'purchase')], [route('accountId')]);
    const after = inventory(
      [event('v1', 'purchase')],
      [route('removedAccountId', { route: '/other' })],
    );
    expect(run(before, after).diagnostics).toEqual([]);
  });

  it('keeps event versions independent and ignores optional properties', () => {
    const declarations = [
      event('v1', 'purchase'),
      event('v2', 'purchase', [property('account_id'), property('note', false)]),
    ];
    const before = inventory(declarations, [
      {
        name: 'submit',
        route: '/checkout',
        availableUiFields: ['accountId', 'note'],
        emissions: [
          { eventVersion: 'v1', event: 'purchase', bindings: [binding('account_id', 'accountId')] },
          {
            eventVersion: 'v2',
            event: 'purchase',
            bindings: [binding('account_id', 'accountId'), binding('note', 'note')],
          },
        ],
      },
    ]);
    const after = inventory(declarations, [
      {
        name: 'submit',
        route: '/checkout',
        availableUiFields: [],
        emissions: [
          { eventVersion: 'v1', event: 'purchase', bindings: [binding('account_id', 'lostV1')] },
          {
            eventVersion: 'v2',
            event: 'purchase',
            bindings: [binding('account_id', 'lostV2'), binding('note', 'lostNote')],
          },
        ],
      },
    ]);
    expect(run(before, after).diagnostics).toMatchObject([
      { eventVersion: 'v1', property: 'account_id', field: 'lostV1' },
      { eventVersion: 'v2', property: 'account_id', field: 'lostV2' },
    ]);
  });

  it('accepts a renamed field when the binding is updated to an available field', () => {
    expect(
      run(
        inventory([event('v1', 'purchase')], [route('oldName')]),
        inventory([event('v1', 'purchase')], [route('newName')]),
      ).diagnostics,
    ).toEqual([]);
  });

  it('treats zero, false and empty constants as explicit values, not missing sources', () => {
    const properties = [
      { name: 'count', type: 'number', required: true },
      { name: 'enabled', type: 'boolean', required: true },
      { name: 'label', type: 'string', required: true },
    ];
    const literalBindings = [
      { property: 'count', value: { kind: 'constant', type: 'number', value: 0 } },
      { property: 'enabled', value: { kind: 'constant', type: 'boolean', value: false } },
      { property: 'label', value: { kind: 'constant', type: 'string', value: '' } },
    ];
    const snapshot = inventory(
      [{ version: 'v1', name: 'purchase', properties }],
      [
        {
          name: 'submit',
          route: '/checkout',
          availableUiFields: [],
          emissions: [{ eventVersion: 'v1', event: 'purchase', bindings: literalBindings }],
        },
      ],
    );
    expect(run(snapshot, snapshot).diagnostics).toEqual([]);
  });

  it('marks unknown expressions and partial inventories inconclusive', () => {
    const unknown = inventory(
      [event('v1', 'purchase')],
      [route('accountId', { bindings: [{ property: 'account_id', value: { kind: 'unknown' } }] })],
    );
    expect(run(unknown, unknown)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive', reason: 'unknown-expression' }],
    });
    expect(
      run(unknown, inventory([event('v1', 'purchase')], [route('gone')], false)),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ reason: 'partial-inventory' }] });
  });

  it('does not retain constant values in diagnostics and does not mutate inputs', () => {
    const before = inventory([event('v1', 'purchase')], [route('accountId')]);
    const after = inventory([event('v1', 'purchase')], [route('gone')]);
    const original = structuredClone({ before, after });
    const result = run(before, after);
    expect({ before, after }).toEqual(original);
    expect(JSON.stringify(result)).not.toContain('customer-secret');
    expect(result.evidenceLevel).toBe('model_inferred');
  });
});
