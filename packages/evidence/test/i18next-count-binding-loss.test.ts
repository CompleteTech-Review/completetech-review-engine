import { describe, expect, it } from 'vitest';
import { compareI18nextCountBindingLoss as compare } from '../src/i18next-count-binding-loss.js';

const key = (locale: string, namespace: string, ...keyPath: string[]) => ({
  locale,
  namespace,
  keyPath,
});
const call = (
  parent: ReturnType<typeof key>,
  target: ReturnType<typeof key>,
  family: string,
  count:
    | { kind: 'literal'; value: number }
    | { kind: 'variable'; identity: string }
    | { kind: 'absent' }
    | { kind: 'dynamic' }
    | { kind: 'unknown' },
) => ({ parent, target, family, count });
const base = {
  sourceLocale: 'en',
  translatedLocale: 'fr',
  sourceComplete: true,
  translatedComplete: true,
};

describe('i18next nesting count binding loss', () => {
  it('detects a dropped count and distinguishes a literal zero', () => {
    const parent = key('en', 'screen', 'cart');
    const target = key('en', 'copy', 'items');
    const result = compare({
      ...base,
      sourceCalls: [
        call(parent, target, 'cart-items', { kind: 'literal', value: 2 }),
        call(parent, key('en', 'copy', 'zero'), 'cart-items', { kind: 'literal', value: 0 }),
      ],
      translatedCalls: [
        call(key('fr', 'screen', 'cart'), key('fr', 'copy', 'items'), 'cart-items', {
          kind: 'absent',
        }),
        call(key('fr', 'screen', 'cart'), key('fr', 'copy', 'zero'), 'cart-items', {
          kind: 'literal',
          value: 0,
        }),
      ],
    });
    expect(result.checks.map((check) => check.status)).toEqual(['count-lost', 'unchanged']);
    expect(result.checks[0]).toMatchObject({
      status: 'count-lost',
      sourceCount: { kind: 'literal', value: 2 },
      translatedCount: { kind: 'absent' },
    });
    expect(result.evidenceLevel).toBe('static_tool');
  });

  it('accepts an intentionally forwarded variable identity', () => {
    const parent = key('en', 'screen', 'cart');
    const target = key('en', 'copy', 'items');
    expect(
      compare({
        ...base,
        sourceCalls: [call(parent, target, 'items', { kind: 'variable', identity: 'count' })],
        translatedCalls: [
          call(key('fr', 'screen', 'cart'), key('fr', 'copy', 'items'), 'items', {
            kind: 'variable',
            identity: 'count',
          }),
        ],
      }).checks[0]?.status,
    ).toBe('unchanged');
  });

  it('keeps swapped bindings attached to each target and ignores call order', () => {
    const parent = key('en', 'screen', 'summary');
    const sourceA = key('en', 'copy', 'apples');
    const sourceB = key('en', 'copy', 'pears');
    const translatedParent = key('fr', 'screen', 'summary');
    const sourceCalls = [
      call(parent, sourceA, 'fruit-count', { kind: 'variable', identity: 'appleCount' }),
      call(parent, sourceB, 'fruit-count', { kind: 'variable', identity: 'pearCount' }),
    ];
    const translatedCalls = [
      call(translatedParent, key('fr', 'copy', 'pears'), 'fruit-count', {
        kind: 'variable',
        identity: 'appleCount',
      }),
      call(translatedParent, key('fr', 'copy', 'apples'), 'fruit-count', {
        kind: 'variable',
        identity: 'pearCount',
      }),
    ];
    const result = compare({ ...base, sourceCalls, translatedCalls });
    expect(result.checks.map((check) => check.status)).toEqual(['count-changed', 'count-changed']);
    expect(
      compare({
        ...base,
        sourceCalls: [...sourceCalls].reverse(),
        translatedCalls: [...translatedCalls].reverse(),
      }),
    ).toEqual(result);
  });

  it('pairs repeated equivalent calls deterministically and keeps dynamic or inherited counts inconclusive', () => {
    const parent = key('en', 'screen', 'cart');
    const target = key('en', 'copy', 'items');
    const result = compare({
      ...base,
      sourceCalls: [
        call(parent, target, 'items', { kind: 'literal', value: 3 }),
        call(parent, target, 'items', { kind: 'literal', value: 1 }),
      ],
      translatedCalls: [
        call(key('fr', 'screen', 'cart'), key('fr', 'copy', 'items'), 'items', { kind: 'dynamic' }),
        call(key('fr', 'screen', 'cart'), key('fr', 'copy', 'items'), 'items', { kind: 'unknown' }),
      ],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.checks.map((check) => check.status)).toEqual(['inconclusive', 'inconclusive']);
  });

  it('isolates namespace identities and marks incomplete inventories inconclusive', () => {
    const parent = key('en', 'screen', 'cart');
    const target = key('en', 'copy', 'items');
    const result = compare({
      ...base,
      translatedComplete: false,
      sourceCalls: [call(parent, target, 'items', { kind: 'literal', value: 1 })],
      translatedCalls: [
        call(key('fr', 'other', 'cart'), key('fr', 'copy', 'items'), 'items', {
          kind: 'literal',
          value: 1,
        }),
      ],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.checks).toMatchObject([
      { status: 'inconclusive', reason: 'incomplete-inventory' },
    ]);
  });

  it('preserves repeated equivalent call observations', () => {
    const parent = key('en', 'screen', 'cart');
    const target = key('en', 'copy', 'items');
    const observation = call(parent, target, 'items', { kind: 'literal', value: 1 });
    const translated = call(key('fr', 'screen', 'cart'), key('fr', 'copy', 'items'), 'items', {
      kind: 'literal',
      value: 1,
    });
    expect(
      compare({
        ...base,
        sourceCalls: [observation, observation],
        translatedCalls: [translated, translated],
      }).checks,
    ).toHaveLength(2);
  });
});
