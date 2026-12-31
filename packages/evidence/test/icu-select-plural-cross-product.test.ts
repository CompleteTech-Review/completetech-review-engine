import { describe, expect, it } from 'vitest';
import { compareIcuSelectPluralCrossProduct } from '../src/icu-select-plural-cross-product.js';
import type {
  FormatJsArgument,
  FormatJsMessageObservation,
} from '../src/formatjs-placeholder-parity.js';

const branch = (selector: string, ...arguments_: FormatJsArgument[]) => ({
  selector,
  arguments: arguments_,
});
const select = (name: string, ...branches: ReturnType<typeof branch>[]): FormatJsArgument => ({
  name,
  kind: 'select',
  branches,
});
const plural = (name: string, ...branches: ReturnType<typeof branch>[]): FormatJsArgument => ({
  name,
  kind: 'plural',
  branches,
});
const message = (
  id: string,
  args: FormatJsArgument[],
  file = `${id}.json`,
): FormatJsMessageObservation => ({
  id,
  location: { file, line: 1 },
  status: 'parsed',
  arguments: args,
});
const requirement = {
  messageId: 'm',
  selectorPath: [],
  selectArgument: 'audience',
  pluralArgument: 'count',
  categoryMap: { one: ['one'], other: ['other'] },
};
const source = message('m', [
  select(
    'audience',
    branch('staff', plural('count', branch('one'), branch('other'))),
    branch('guest', plural('count', branch('other'))),
  ),
]);

describe('ICU select/plural cross-product evidence', () => {
  it('finds swapped branch coverage even when global selector counts match', () => {
    const target = message(
      'm',
      [
        select(
          'audience',
          branch('staff', plural('count', branch('other'))),
          branch('guest', plural('count', branch('one'), branch('other'))),
        ),
      ],
      'fr.json',
    );
    const result = compareIcuSelectPluralCrossProduct({
      targetLocale: 'fr',
      source: [source],
      target: [target],
      requirements: [requirement],
    });
    expect(result.diagnostics.map((d) => [d.selectSelector, d.pluralSelector])).toEqual([
      ['staff', 'one'],
    ]);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'missing-combination',
      sourceLocation: source.location,
      targetLocation: target.location,
    });
  });

  it('accepts explicitly mapped locale expansion and keeps fallback separate', () => {
    const expanded = { ...requirement, categoryMap: { one: ['one'], other: ['few', 'other'] } };
    const target = message('m', [
      select(
        'audience',
        branch('staff', plural('count', branch('one'), branch('few'), branch('other'))),
        branch('guest', plural('count', branch('few'), branch('other'))),
      ),
    ]);
    expect(
      compareIcuSelectPluralCrossProduct({
        targetLocale: 'fr',
        source: [source],
        target: [target],
        requirements: [expanded],
      }).diagnostics,
    ).toEqual([]);
  });

  it('retains the other fallback when its locale mapping omits other', () => {
    const fallbackOnlySource = message('m', [
      select('audience', branch('staff', plural('count', branch('other')))),
    ]);
    const expandedTarget = message('m', [
      select('audience', branch('staff', plural('count', branch('few')))),
    ]);
    const result = compareIcuSelectPluralCrossProduct({
      targetLocale: 'fr',
      source: [fallbackOnlySource],
      target: [expandedTarget],
      requirements: [{ ...requirement, categoryMap: { other: ['few'] } }],
    });

    expect(result).toMatchObject({
      status: 'checked',
      diagnostics: [
        {
          code: 'missing-combination',
          selectSelector: 'staff',
          pluralSelector: 'other',
        },
      ],
    });
  });

  it('distinguishes exact selectors and reports unresolved source mapping', () => {
    const exactSource = message('m', [
      select('audience', branch('staff', plural('count', branch('=0'), branch('other')))),
    ]);
    const exactTarget = message('m', [
      select('audience', branch('staff', plural('count', branch('=1'), branch('other')))),
    ]);
    const req = { ...requirement, categoryMap: { other: ['other'] } };
    expect(
      compareIcuSelectPluralCrossProduct({
        targetLocale: 'fr',
        source: [exactSource],
        target: [exactTarget],
        requirements: [req],
      }).diagnostics.map((d) => d.code),
    ).toContain('missing-combination');
    expect(() =>
      compareIcuSelectPluralCrossProduct({
        targetLocale: 'fr',
        source: [source],
        target: [source],
        requirements: [{ ...requirement, categoryMap: { one: ['one'] } }],
      }),
    ).toThrow('unresolved category mapping');
  });

  it('keeps repeated selector arguments scoped by caller-normalized paths and is order independent', () => {
    const nested = (order: boolean) =>
      message('m', [
        select(
          'outer',
          branch(
            'a',
            select(
              'audience',
              ...(order
                ? [
                    branch('staff', plural('count', branch('other'))),
                    branch('guest', plural('count', branch('other'))),
                  ]
                : [
                    branch('guest', plural('count', branch('other'))),
                    branch('staff', plural('count', branch('other'))),
                  ]),
            ),
          ),
        ),
      ]);
    const req = { ...requirement, selectorPath: ['select:outer=a'] };
    const result = compareIcuSelectPluralCrossProduct({
      targetLocale: 'fr',
      source: [nested(true)],
      target: [nested(false)],
      requirements: [req],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects malformed trees and enforces depth bounds', () => {
    const malformed = message('m', [
      {
        name: 'audience',
        kind: 'select',
        branches: [
          { selector: 'staff', arguments: [] },
          { selector: 'staff', arguments: [] },
        ],
      },
    ]);
    expect(() =>
      compareIcuSelectPluralCrossProduct({
        targetLocale: 'fr',
        source: [malformed],
        target: [malformed],
        requirements: [requirement],
      }),
    ).toThrow();

    const wrapped = (depth: number): FormatJsArgument[] => {
      let args: FormatJsArgument[] = [{ name: 'leaf', kind: 'argument' }];
      for (let index = 0; index < depth; index++)
        args = [select(`level${index}`, branch('only', ...args))];
      return args;
    };
    const atLimit = message('m', wrapped(16));
    expect(() =>
      compareIcuSelectPluralCrossProduct({
        targetLocale: 'fr',
        source: [atLimit],
        target: [atLimit],
        requirements: [],
      }),
    ).not.toThrow();
    const overLimit = message('m', wrapped(17));
    expect(() =>
      compareIcuSelectPluralCrossProduct({
        targetLocale: 'fr',
        source: [overLimit],
        target: [overLimit],
        requirements: [],
      }),
    ).toThrow('resource limit');
  });

  it('keeps incomplete parser observations inconclusive', () => {
    const unavailable: FormatJsMessageObservation = {
      id: 'm',
      location: { file: 'fr.json', line: 4 },
      status: 'unavailable',
      reason: 'parser-timeout',
    };
    expect(
      compareIcuSelectPluralCrossProduct({
        targetLocale: 'fr',
        source: [source],
        target: [unavailable],
        requirements: [requirement],
      }),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'syntax-unavailable' }] });
  });
});
