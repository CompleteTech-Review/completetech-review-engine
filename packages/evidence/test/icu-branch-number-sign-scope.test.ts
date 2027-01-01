import { describe, expect, it } from 'vitest';
import {
  compareIcuBranchNumberSignScope,
  type IcuBranchNumberSignScopeObservation,
} from '../src/icu-branch-number-sign-scope.js';

const loc = (file: string, line = 1) => ({ file, line, column: 1 });
const branch = (
  selector: string,
  numberOffsets: number[] = [],
  args: IcuBranchNumberSignScopeArgument[] = [],
) => ({
  selector,
  arguments: args,
  numberOffsets,
});
type IcuBranchNumberSignScopeArgument = NonNullable<
  IcuBranchNumberSignScopeObservation['arguments']
>[number];
const plural = (name: string, branches: ReturnType<typeof branch>[], kind = 'plural') => ({
  name,
  kind,
  branches,
});
const select = (
  name: string,
  branches: { selector: string; arguments: IcuBranchNumberSignScopeArgument[] }[],
) => ({
  name,
  kind: 'select',
  branches,
});
const obs = (
  id: string,
  args: IcuBranchNumberSignScopeArgument[],
  file = 'en.json',
): IcuBranchNumberSignScopeObservation => ({
  id,
  location: loc(file),
  status: 'parsed',
  arguments: args,
});
const run = (
  source: IcuBranchNumberSignScopeObservation,
  target: IcuBranchNumberSignScopeObservation,
) => compareIcuBranchNumberSignScope({ source, target });

describe('ICU plural number substitution branch scope', () => {
  it('reports exchanged counts between explicitly aligned sibling branches', () => {
    const result = run(
      obs('items', [plural('n', [branch('one', [12]), branch('other', [31, 42])])]),
      obs('items', [plural('n', [branch('one', [15, 16]), branch('other', [39])])], 'fr.json'),
    );
    expect(result).toMatchObject({ evidenceLevel: 'static_tool', status: 'checked' });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        code: 'branch-count-mismatch',
        selectorPath: ['plural:n'],
        selector: 'one',
        sourceCount: 1,
        targetCount: 2,
        sourceOffsets: [12],
        targetOffsets: [15, 16],
      }),
      expect.objectContaining({
        code: 'branch-count-mismatch',
        selectorPath: ['plural:n'],
        selector: 'other',
        sourceCount: 2,
        targetCount: 1,
        sourceOffsets: [31, 42],
        targetOffsets: [39],
      }),
    ]);
  });

  it('compares nested select alternatives under matching plural branches', () => {
    const nested = (yesOffsets: number[], noOffsets: number[]) =>
      select('mode', [
        { selector: 'yes', arguments: [plural('n', [branch('other', yesOffsets)])] },
        { selector: 'no', arguments: [plural('n', [branch('other', noOffsets)])] },
      ]);
    const result = run(
      obs('nested', [nested([10], [])]),
      obs('nested', [nested([], [20])], 'fr.json'),
    );
    expect(
      result.diagnostics.map(({ selectorPath, selector, sourceCount, targetCount }) => [
        selectorPath,
        selector,
        sourceCount,
        targetCount,
      ]),
    ).toEqual([
      [['select:mode', 'no', 'plural:n'], 'other', 0, 1],
      [['select:mode', 'yes', 'plural:n'], 'other', 1, 0],
    ]);
  });

  it('ignores literal hashes because only supplied parser tokens count', () => {
    const source = obs('literal', [plural('n', [branch('other', [22])])]);
    const target = obs('literal', [plural('n', [branch('other', [])])], 'fr.json');
    expect(run(source, target).diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'uncertain-comparison',
        reason: 'plural-owner-total-changed',
      }),
    );
  });

  it('is stable under selector reordering and repeated token occurrences', () => {
    const result = run(
      obs('order', [plural('n', [branch('one', [4, 8]), branch('other', [16])])]),
      obs('order', [plural('n', [branch('other', [20]), branch('one', [6, 10])])]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('leaves locale-only plural categories uncertain', () => {
    const result = run(
      obs('locale', [plural('n', [branch('one', [2]), branch('other', [3])])]),
      obs('locale', [plural('n', [branch('few', [4]), branch('other', [5])])], 'fr.json'),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'uncertain-comparison' }),
    );
  });

  it('keeps a changed total or plural owner uncertain', () => {
    const source = obs('total', [plural('n', [branch('one', [1]), branch('other', [])])]);
    const changed = obs('total', [plural('n', [branch('one', [2]), branch('other', [3])])]);
    expect(run(source, changed)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [expect.objectContaining({ code: 'uncertain-comparison' })],
    });
    const owner = obs('total', [plural('m', [branch('one', [2]), branch('other', [])])]);
    expect(run(source, owner).status).toBe('inconclusive');
  });

  it('marks ambiguous identities and unmatched structures uncertain', () => {
    const duplicate = obs('ambiguous', [plural('n', [branch('one', [1]), branch('one', [2])])]);
    expect(run(duplicate, duplicate).status).toBe('inconclusive');
    const unmatched = run(
      obs('unmatched', [plural('n', [branch('one', [1])])]),
      obs('unmatched', [plural('n', [branch('other', [2])])], 'fr.json'),
    );
    expect(unmatched.status).toBe('inconclusive');
  });

  it('rejects malformed and oversized token offsets', () => {
    const bad = obs('bad', [plural('n', [branch('other', [-1])])]);
    expect(() => run(bad, bad)).toThrow('invalid input');
    const huge = obs('huge', [plural('n', [branch('other', Array(1001).fill(1))])]);
    expect(() => run(huge, huge)).toThrow('resource limit');
  });
});
