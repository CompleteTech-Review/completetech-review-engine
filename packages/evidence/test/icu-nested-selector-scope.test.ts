import { describe, expect, it } from 'vitest';
import { compareIcuNestedSelectorScope } from '../src/icu-nested-selector-scope.js';
import type {
  FormatJsArgument,
  FormatJsMessageObservation,
} from '../src/formatjs-placeholder-parity.js';

const loc = (file: string, line = 1) => ({ file, line, column: 2 });
const parsed = (
  id: string,
  args: FormatJsArgument[],
  file = 'messages/en.json',
): FormatJsMessageObservation => ({ id, location: loc(file), status: 'parsed', arguments: args });
const branch = (selector: string, ...args: FormatJsArgument[]) => ({ selector, arguments: args });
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

describe('ICU nested selector scope', () => {
  it('detects a plural moved between stable outer select branches', () => {
    const result = compareIcuNestedSelectorScope({
      source: parsed('notice', [
        select(
          'audience',
          branch('staff', plural('count', branch('one'), branch('other'))),
          branch('guest'),
        ),
      ]),
      target: parsed(
        'notice',
        [
          select(
            'audience',
            branch('staff'),
            branch('guest', plural('count', branch('one'), branch('other'))),
          ),
        ],
        'messages/fr.json',
      ),
    });

    expect(result).toMatchObject({
      status: 'checked',
      evidenceLevel: 'static_tool',
      diagnostics: [
        {
          code: 'misplaced-nested-selector',
          messageId: 'notice',
          selectorPath: ['select:audience'],
          targetSelector: 'guest',
          selector: 'count',
          kind: 'plural',
          targetLocation: loc('messages/fr.json'),
        },
      ],
    });
  });

  it('detects swapped selectors even when global argument names and kinds are unchanged', () => {
    const result = compareIcuNestedSelectorScope({
      source: parsed('swap', [
        select(
          'audience',
          branch('staff', plural('staffCount', branch('one'), branch('other'))),
          branch('guest', plural('guestCount', branch('one'), branch('other'))),
        ),
      ]),
      target: parsed('swap', [
        select(
          'audience',
          branch('staff', plural('guestCount', branch('one'), branch('other'))),
          branch('guest', plural('staffCount', branch('one'), branch('other'))),
        ),
      ]),
    });

    expect(
      result.diagnostics.map(({ targetSelector, selector }) => [targetSelector, selector]),
    ).toEqual([
      ['guest', 'staffCount'],
      ['staff', 'guestCount'],
    ]);
  });

  it('reports an in-place kind change when another branch retains the target kind', () => {
    const result = compareIcuNestedSelectorScope({
      source: parsed('kind-change', [
        select(
          'audience',
          branch('staff', plural('count', branch('one'), branch('other'))),
          branch('guest', select('count', branch('yes'), branch('other'))),
        ),
      ]),
      target: parsed(
        'kind-change',
        [
          select(
            'audience',
            branch('staff', plural('count', branch('one'), branch('other'))),
            branch('guest', plural('count', branch('one'), branch('other'))),
          ),
        ],
        'messages/fr.json',
      ),
    });

    expect(result).toMatchObject({
      status: 'checked',
      diagnostics: [
        {
          code: 'misplaced-nested-selector',
          messageId: 'kind-change',
          selectorPath: ['select:audience'],
          targetSelector: 'guest',
          selector: 'count',
          kind: 'plural',
          targetLocation: loc('messages/fr.json'),
        },
      ],
    });
  });

  it('does not report a copied selector when its original branch retains it', () => {
    const result = compareIcuNestedSelectorScope({
      source: parsed('copy', [
        select('audience', branch('staff', plural('count', branch('other'))), branch('guest')),
      ]),
      target: parsed('copy', [
        select(
          'audience',
          branch('staff', plural('count', branch('other'))),
          branch('guest', plural('count', branch('other'))),
        ),
      ]),
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps repeated selector names distinct at different nesting depths', () => {
    const nested = (kind: 'plural' | 'select'): FormatJsArgument => ({
      name: 'choice',
      kind,
      branches:
        kind === 'plural' ? [branch('one'), branch('other')] : [branch('yes'), branch('no')],
    });
    const result = compareIcuNestedSelectorScope({
      source: parsed('depth', [
        select(
          'outer',
          branch('a', select('choice', branch('yes', nested('select')), branch('no'))),
          branch('b'),
        ),
      ]),
      target: parsed('depth', [
        select(
          'outer',
          branch('a', select('choice', branch('yes', nested('plural')), branch('no'))),
          branch('b'),
        ),
      ]),
    });

    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        selectorPath: ['select:outer=a', 'select:choice'],
        targetSelector: 'yes',
        selector: 'choice',
        kind: 'plural',
      }),
    );
  });

  it('ignores sibling ordering and plural category differences', () => {
    const result = compareIcuNestedSelectorScope({
      source: parsed('ordering', [
        select(
          'audience',
          branch('staff', plural('count', branch('one'), branch('other'))),
          branch('guest'),
        ),
      ]),
      target: parsed('ordering', [
        select(
          'audience',
          branch('guest'),
          branch('staff', plural('count', branch('few'), branch('other'))),
        ),
      ]),
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('marks unsupported syntax inconclusive', () => {
    const result = compareIcuNestedSelectorScope({
      source: parsed('unsupported', [
        select('audience', branch('staff', { name: 'x', kind: 'custom' }), branch('guest')),
      ]),
      target: parsed('unsupported', [select('audience', branch('staff'), branch('guest'))]),
    });
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'unsupported-syntax' }],
    });
  });

  it('enforces the parsed observation depth limit', () => {
    let deep: FormatJsArgument = {
      name: 'leaf',
      kind: 'select',
      branches: [branch('yes'), branch('no')],
    };
    for (let depth = 0; depth < 17; depth++) {
      deep = {
        name: `level${depth}`,
        kind: 'select',
        branches: [branch('yes', deep), branch('no')],
      };
    }
    expect(() =>
      compareIcuNestedSelectorScope({
        source: parsed('deep', [deep]),
        target: parsed('deep', [deep]),
      }),
    ).toThrow('resource limit');
  });
});
