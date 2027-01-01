import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_TUPLE_BRANCH_DISJOINTNESS_VERSION,
  compareModelOutputTupleBranchDisjointness,
} from '../src/model-output-tuple-branch-disjointness.js';

const position = (values: readonly unknown[]) => ({ enum: values });
const tuple = (...positions: Record<string, unknown>[]) => ({
  type: 'array',
  prefixItems: positions,
  items: false,
});
const schema = (...branches: ReturnType<typeof tuple>[]) => ({ oneOf: branches });
const expected = (firstBranch: number, secondBranch: number, positions: number[]) => ({
  code: 'newly-overlapping-tuple-branches',
  firstBranch,
  secondBranch,
  positions,
  evidenceLevel: 'model_inferred',
});
const result = (diagnostics: unknown[]) => ({
  validatorVersion: MODEL_OUTPUT_TUPLE_BRANCH_DISJOINTNESS_VERSION,
  status: 'complete',
  evidenceLevel: 'model_inferred',
  diagnostics,
});

describe('ModelGuard tuple branch disjointness', () => {
  it('reports a pair when discriminator domains change to intersect at every position', () => {
    const before = schema(
      tuple(position(['invoice']), position(['usd', 'eur'])),
      tuple(position(['credit']), position(['usd', 'eur'])),
    );
    const after = schema(
      tuple(position(['invoice', 'credit']), position(['usd'])),
      tuple(position(['credit']), position(['usd', 'eur'])),
    );
    expect(compareModelOutputTupleBranchDisjointness(before, after)).toEqual(
      result([expected(0, 1, [0, 1])]),
    );
  });

  it('does not report when a secondary position is disjoint', () => {
    const before = schema(
      tuple(position(['a']), position(['red'])),
      tuple(position(['b']), position(['blue'])),
    );
    const after = schema(
      tuple(position(['a', 'b']), position(['red'])),
      tuple(position(['b']), position(['blue'])),
    );
    expect(compareModelOutputTupleBranchDisjointness(before, after)).toEqual(result([]));
  });

  it('requires equal fixed lengths and keeps null distinct from string', () => {
    expect(
      compareModelOutputTupleBranchDisjointness(
        schema(tuple(position(['a'])), tuple(position(['b']), position(['x']))),
        schema(tuple(position(['a', 'b'])), tuple(position(['b']), position(['x']))),
      ),
    ).toEqual(result([]));
    expect(
      compareModelOutputTupleBranchDisjointness(
        schema(
          tuple(position(['a']), position([null])),
          tuple(position(['b']), position(['text'])),
        ),
        schema(
          tuple(position(['a', 'b']), position([null])),
          tuple(position(['b']), position(['text'])),
        ),
      ),
    ).toEqual(result([]));
  });

  it('does not report pairs involving a removed alternative', () => {
    const before = schema(tuple(position(['a'])), tuple(position(['b'])), tuple(position(['c'])));
    const after = schema(tuple(position(['a'])), tuple(position(['b'])));
    expect(compareModelOutputTupleBranchDisjointness(before, after)).toEqual(result([]));
  });

  it.each([
    ['variadic items', { ...tuple(position(['a'])), items: true }],
    ['missing items bound', { type: 'array', prefixItems: [position(['a'])] }],
  ])('returns inconclusive for unsupported %s schemas', (_label, branch) => {
    const input = { oneOf: [branch, tuple(position(['b']))] };
    expect(compareModelOutputTupleBranchDisjointness(input, input)).toEqual({
      validatorVersion: MODEL_OUTPUT_TUPLE_BRANCH_DISJOINTNESS_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('does not report an existing overlap as newly introduced', () => {
    const alreadyOverlapping = schema(
      tuple({ const: 'shared' }, position([null, 'x'])),
      tuple(position(['shared']), position(['x'])),
    );
    expect(
      compareModelOutputTupleBranchDisjointness(alreadyOverlapping, alreadyOverlapping),
    ).toEqual(result([]));
  });
});
