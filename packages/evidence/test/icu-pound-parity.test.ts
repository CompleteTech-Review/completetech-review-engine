import { describe, expect, it } from 'vitest';
import {
  compareIcuPoundParity,
  type IcuPoundArgument,
  type IcuPoundBranch,
  type IcuPoundMessage,
} from '../src/icu-pound-parity.js';

const message = (arguments_: IcuPoundMessage['arguments']): IcuPoundMessage => ({
  arguments: arguments_,
});
const plural = (name: string, branches: readonly IcuPoundBranch[]): IcuPoundArgument => ({
  name,
  kind: 'plural',
  branches,
});
const branch = (
  selector: string,
  poundCount: number,
  arguments_: IcuPoundMessage['arguments'] = [],
): IcuPoundBranch => ({
  selector,
  poundCount,
  arguments: arguments_,
});

describe('ICU active pound parity', () => {
  it('accepts matching active counts and ignores quoted literal pounds', () => {
    expect(
      compareIcuPoundParity(
        message([plural('n', [branch('other', 2)])]),
        message([plural('n', [branch('other', 2)])]),
      ),
    ).toEqual([]);
    expect(
      compareIcuPoundParity(
        message([plural('n', [branch('other', 0)])]),
        message([plural('n', [branch('other', 0)])]),
      ),
    ).toEqual([]);
  });

  it('reports a lost rendered number only for a matching plural selector', () => {
    expect(
      compareIcuPoundParity(
        message([plural('n', [branch('one', 1), branch('other', 2)])]),
        message([plural('n', [branch('one', 0), branch('other', 2)])]),
      ),
    ).toEqual([
      { code: 'lost-pound', pluralArgument: 'n', selector: 'one', sourceCount: 1, targetCount: 0 },
    ]);
  });

  it('keeps pounds in nested select branches owned by the enclosing plural', () => {
    const select = (count: number): IcuPoundArgument => ({
      name: 'mode',
      kind: 'select',
      branches: [branch('compact', count)],
    });
    expect(
      compareIcuPoundParity(
        message([plural('n', [branch('other', 0, [select(2)])])]),
        message([plural('n', [branch('other', 0, [select(1)])])]),
      ),
    ).toEqual([
      {
        code: 'lost-pound',
        pluralArgument: 'n',
        selector: 'other',
        sourceCount: 2,
        targetCount: 1,
      },
    ]);
  });

  it('resets pound ownership inside nested plurals and resumes it afterward', () => {
    const nested = (innerCount: number) => plural('inner', [branch('other', innerCount)]);
    const outer = (innerCount: number, trailingCount: number) =>
      plural('outer', [branch('other', trailingCount, [nested(innerCount)])]);
    expect(compareIcuPoundParity(message([outer(1, 2)]), message([outer(0, 2)]))).toEqual([
      {
        code: 'lost-pound',
        pluralArgument: 'inner',
        selector: 'other',
        sourceCount: 1,
        targetCount: 0,
      },
    ]);
  });

  it('does not pair different selector categories and preserves exact selectors', () => {
    expect(
      compareIcuPoundParity(
        message([plural('n', [branch('few', 1)])]),
        message([plural('n', [branch('other', 0)])]),
      ),
    ).toEqual([]);
    expect(
      compareIcuPoundParity(
        message([plural('n', [branch('=1', 1)])]),
        message([plural('n', [branch('=1', 0)])]),
      ),
    ).toHaveLength(1);
  });

  it('normalizes argument and branch ordering', () => {
    expect(
      compareIcuPoundParity(
        message([
          plural('n', [branch('one', 1), branch('other', 2)]),
          { name: 'label', kind: 'argument' },
        ]),
        message([
          { name: 'label', kind: 'argument' },
          plural('n', [branch('other', 2), branch('one', 1)]),
        ]),
      ),
    ).toEqual([]);
  });

  it('leaves unsupported branching structures inconclusive', () => {
    expect(
      compareIcuPoundParity(
        message([plural('n', [branch('other', 1)])]),
        message([{ name: 'n', kind: 'custom', branches: [branch('other', 0)] }]),
      ),
    ).toEqual([]);
  });

  it('rejects traversal beyond configured limits', () => {
    expect(() =>
      compareIcuPoundParity(
        message([plural('n', [branch('other', 0)])]),
        message([plural('n', [branch('other', 0)])]),
        { maxNodes: 1 },
      ),
    ).toThrow('resource limit');
  });
});
