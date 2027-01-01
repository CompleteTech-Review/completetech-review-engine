import { describe, expect, it } from 'vitest';
import { compareIcuExactBranchArguments } from '../src/icu-exact-branch-arguments.js';
import type {
  FormatJsArgument,
  FormatJsMessageObservation,
} from '../src/formatjs-placeholder-parity.js';

const loc = (file: string) => ({ file, line: 4, column: 2 });
const arg = (name: string, kind = 'argument'): FormatJsArgument => ({ name, kind });
const branch = (selector: string, ...arguments_: FormatJsArgument[]) => ({
  selector,
  arguments: arguments_,
});
const plural = (
  branches: ReturnType<typeof branch>[],
  name = 'count',
  offset?: number,
): FormatJsArgument =>
  ({
    name,
    kind: 'plural',
    branches,
    ...(offset === undefined ? {} : { offset }),
  }) as FormatJsArgument;
const message = (args: FormatJsArgument[], file: string): FormatJsMessageObservation => ({
  id: 'items',
  location: loc(file),
  status: 'parsed',
  arguments: args,
});
const compare = (source: FormatJsArgument[], target: FormatJsArgument[]) =>
  compareIcuExactBranchArguments({
    source: message(source, 'en.json'),
    target: message(target, 'fr.json'),
  });

describe('ICU exact branch argument placement', () => {
  it('detects swapped arguments between retained exact plural branches even when both survive elsewhere', () => {
    expect(
      compare(
        [plural([branch('=0', arg('a')), branch('=1', arg('b')), branch('other')])],
        [plural([branch('=0', arg('b')), branch('=1', arg('a')), branch('other')])],
      ),
    ).toMatchObject({
      status: 'checked',
      diagnostics: [
        {
          code: 'missing-exact-branch-argument',
          targetSelector: '=0',
          argument: 'a',
          targetLocation: loc('fr.json'),
        },
        {
          code: 'missing-exact-branch-argument',
          targetSelector: '=1',
          argument: 'b',
          targetLocation: loc('fr.json'),
        },
      ],
    });
  });

  it('pairs equal numeric selectors with equivalent decimal spelling', () => {
    expect(
      compare(
        [plural([branch('=01.500', arg('a')), branch('other')])],
        [plural([branch('=1.5', arg('a')), branch('other')])],
      ).diagnostics,
    ).toEqual([]);
  });

  it('ignores reordering and reports nothing when exact branch contents are unchanged', () => {
    expect(
      compare(
        [plural([branch('=1', arg('a'), arg('b')), branch('=2', arg('c'))])],
        [plural([branch('=2', arg('c')), branch('=1', arg('b'), arg('a'))])],
      ).diagnostics,
    ).toEqual([]);
  });

  it('requires the same controlling argument and equal offsets', () => {
    expect(
      compare(
        [plural([branch('=1', arg('a')), branch('other', arg('a'))], 'count', 1)],
        [plural([branch('=1'), branch('other', arg('a'))], 'total', 1)],
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'uncertain-comparison' }] });
    expect(
      compare(
        [plural([branch('=1', arg('a')), branch('other', arg('a'))], 'count', 1)],
        [plural([branch('=1'), branch('other', arg('a'))], 'count', 2)],
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'uncertain-comparison' }] });
  });

  it('marks missing or duplicate exact selector evidence inconclusive', () => {
    expect(
      compare(
        [plural([branch('=1', arg('a')), branch('other', arg('a'))])],
        [plural([branch('other', arg('a'))])],
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'uncertain-comparison' }] });
    expect(
      compare(
        [plural([branch('=1', arg('a')), branch('=01', arg('a')), branch('other')])],
        [plural([branch('=1', arg('a')), branch('other')])],
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'uncertain-comparison' }] });
  });

  it('does not pair locale category branches and rejects unsupported syntax', () => {
    expect(
      compare(
        [plural([branch('one', arg('a')), branch('other')])],
        [plural([branch('few', arg('a')), branch('other')])],
      ).diagnostics,
    ).toEqual([]);
    expect(compare([{ name: 'x', kind: 'custom' }], [{ name: 'x', kind: 'custom' }])).toMatchObject(
      { status: 'inconclusive', diagnostics: [{ code: 'unsupported-syntax' }] },
    );
  });

  it('rejects mismatched identities and reports unavailable parsing without raw text', () => {
    expect(() =>
      compareIcuExactBranchArguments({
        source: message([], 'en.json'),
        target: { ...message([], 'fr.json'), id: 'other' },
      }),
    ).toThrow('invalid input');
    const unavailable: FormatJsMessageObservation = {
      id: 'items',
      location: loc('en.json'),
      status: 'unavailable',
      reason: 'parser not run',
    };
    expect(
      compareIcuExactBranchArguments({ source: unavailable, target: message([], 'fr.json') }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'syntax-unavailable', targetLocation: loc('fr.json') }],
    });
  });
});
