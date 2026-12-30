import { describe, expect, it } from 'vitest';
import { compareIcuArgumentMultiplicity } from '../src/icu-argument-multiplicity.js';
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
const arg = (name: string, kind = 'argument'): FormatJsArgument => ({ name, kind });
const branch = (selector: string, ...args: FormatJsArgument[]) => ({ selector, arguments: args });
const select = (branches: NonNullable<FormatJsArgument['branches']>, name = 'kind') => ({
  name,
  kind: 'select',
  branches,
});

describe('ICU argument multiplicity', () => {
  it('reports a repeated placeholder while the distinct argument set is unchanged', () => {
    const result = compareIcuArgumentMultiplicity({
      source: parsed('repeat', [arg('name'), arg('name')]),
      target: parsed('repeat', [arg('name')], 'messages/fr.json'),
    });
    expect(result).toMatchObject({
      status: 'checked',
      diagnostics: [
        {
          code: 'dropped-occurrence',
          argument: 'name',
          kind: 'argument',
          sourceCount: 2,
          targetCount: 1,
        },
      ],
    });
  });

  it('reports a dropped occurrence even when the equal global count shifted between select branches', () => {
    const result = compareIcuArgumentMultiplicity({
      source: parsed('shift', [select([branch('one', arg('x')), branch('other', arg('x'))])]),
      target: parsed('shift', [select([branch('one'), branch('other', arg('x'), arg('x'))])]),
    });
    expect(result.diagnostics).toMatchObject([
      {
        code: 'dropped-occurrence',
        argument: 'x',
        selectorPath: ['select:kind=one'],
        sourceCount: 1,
        targetCount: 0,
      },
      {
        code: 'repeated-occurrence',
        argument: 'x',
        selectorPath: ['select:kind=other'],
        sourceCount: 1,
        targetCount: 2,
      },
    ]);
  });

  it('keeps sibling branches separate and counts by argument kind', () => {
    const result = compareIcuArgumentMultiplicity({
      source: parsed('siblings', [
        select([branch('one', arg('x', 'number')), branch('other', arg('x', 'date'))]),
      ]),
      target: parsed('siblings', [
        select([
          branch('one', arg('x', 'number'), arg('x', 'number')),
          branch('other', arg('x', 'date')),
        ]),
      ]),
    });
    expect(result.diagnostics).toMatchObject([
      {
        code: 'repeated-occurrence',
        argument: 'x',
        kind: 'number',
        selectorPath: ['select:kind=one'],
      },
    ]);
  });

  it('matches nested select branch paths independent of input order', () => {
    const source = parsed('nested-order', [
      select([
        branch('on', select([branch('yes', arg('x')), branch('no')], 'inner')),
        branch('off'),
      ]),
    ]);
    const target = parsed('nested-order', [
      select([
        branch('off'),
        branch('on', select([branch('no'), branch('yes', arg('x'), arg('x'))], 'inner')),
      ]),
    ]);
    expect(compareIcuArgumentMultiplicity({ source, target }).diagnostics).toMatchObject([
      {
        code: 'repeated-occurrence',
        argument: 'x',
        selectorPath: ['select:kind=on', 'select:inner=yes'],
      },
    ]);
  });

  it('does not pair locale-specific plural categories', () => {
    const plural = (selector: string, ...args: FormatJsArgument[]) => ({
      name: 'count',
      kind: 'plural',
      branches: [branch(selector, ...args)],
    });
    const result = compareIcuArgumentMultiplicity({
      source: parsed('plural', [plural('one', arg('x'))]),
      target: parsed('plural', [plural('few', arg('x'), arg('x'))]),
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('returns inconclusive for incomplete syntax', () => {
    const target = parsed('incomplete', [arg('x')], 'messages/fr.json');
    expect(
      compareIcuArgumentMultiplicity({
        source: { id: 'incomplete', location: loc('messages/en.json'), status: 'unsupported' },
        target,
      }),
    ).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'unsupported-syntax', targetLocation: loc('messages/fr.json') }],
    });
  });

  it('preserves harmless reordering and identical multiplicity', () => {
    expect(
      compareIcuArgumentMultiplicity({
        source: parsed('ordered', [arg('x'), arg('y'), arg('x', 'number')]),
        target: parsed('ordered', [arg('x', 'number'), arg('x'), arg('y')]),
      }).diagnostics,
    ).toEqual([]);
  });

  it('bounds input size', () => {
    const many = Array.from({ length: 1001 }, () => arg('x'));
    expect(() =>
      compareIcuArgumentMultiplicity({
        source: parsed('large', many),
        target: parsed('large', many),
      }),
    ).toThrow('resource limit');
  });
});
