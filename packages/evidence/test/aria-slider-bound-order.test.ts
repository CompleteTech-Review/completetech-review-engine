import { describe, expect, it } from 'vitest';
import type { AriaRangeValueObservation } from '../src/aria-range-consistency.js';
import {
  evaluateAriaSliderBoundOrder,
  type AriaSliderBoundOrderInput,
  type AriaSliderThumb,
} from '../src/aria-slider-bound-order.js';

const num = (value: number): AriaRangeValueObservation => ({ kind: 'number', value });
const missing = { kind: 'missing' } as const;
const dynamic = { kind: 'dynamic' } as const;

function thumb(
  thumbId: string,
  now: number,
  overrides: Partial<AriaSliderThumb> = {},
): AriaSliderThumb {
  return {
    groupId: 'price',
    thumbId,
    min: num(-10),
    max: num(10),
    now: num(now),
    location: { path: 'src/range.tsx', line: 4, column: 2 },
    ...overrides,
  };
}

const order = { groupId: 'price', orderedThumbIds: ['low', 'high'], allowEqual: true };
const low = thumb('low', -2.5);
const high = thumb('high', -1.25);
const input: AriaSliderBoundOrderInput = {
  constraints: [order],
  baseline: [low, high],
  current: [low, high],
};

const run = (overrides: Partial<AriaSliderBoundOrderInput> = {}) =>
  evaluateAriaSliderBoundOrder({ ...input, ...overrides });

describe('ARIA slider thumb order', () => {
  it('matches stable identities across moves and reports a newly crossed fractional pair', () => {
    const location = { path: 'src/moved.tsx', line: 12 };
    const result = run({ current: [high, thumb('low', -0.75, { location })] });
    expect(result).toMatchObject({
      evidenceCeiling: 'static_tool',
      incompleteGroups: 0,
      diagnostics: [
        {
          groupId: 'price',
          code: 'newly_crossed',
          allowEqual: true,
          earlier: {
            thumbId: 'low',
            value: -0.75,
            baselineValue: -2.5,
            baselineLocation: low.location,
            location,
          },
          later: { thumbId: 'high', value: -1.25, baselineValue: -1.25, location: high.location },
          evidenceLevel: 'static_tool',
          evidence: { source: 'static_tool', tier: 0 },
        },
      ],
    });
  });

  it('does not relabel an existing crossing, a repair or a missing baseline as new', () => {
    const crossed = [thumb('low', 1), high];
    expect(run({ baseline: crossed, current: crossed }).diagnostics).toEqual([]);
    expect(run({ baseline: crossed }).diagnostics).toEqual([]);
    expect(run({ baseline: [high], current: crossed })).toMatchObject({
      diagnostics: [],
      incompleteGroups: 1,
    });
    expect(
      run({ baseline: [{ ...low, now: missing }, high], current: crossed }).diagnostics,
    ).toEqual([]);
  });

  it('checks transitive bounds even when each adjacent pair fits and values are missing', () => {
    const result = run({
      constraints: [{ ...order, orderedThumbIds: ['low', 'mid', 'high'] }],
      current: [
        { ...high, max: num(-1.5), now: missing },
        thumb('mid', 0),
        { ...low, min: num(-1.25), now: missing },
      ],
    });
    expect(result).toMatchObject({
      incompleteGroups: 1,
      diagnostics: [
        {
          code: 'impossible_range',
          earlier: { thumbId: 'low', value: -1.25, location: low.location },
          later: { thumbId: 'high', value: -1.5, location: high.location },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('uses caller equality for both current values and the only feasible placement', () => {
    const current = [thumb('low', 0, { min: num(-0) }), thumb('high', 0, { max: num(0) })];
    expect(run({ current }).diagnostics).toEqual([]);
    const strict = run({ current, constraints: [{ ...order, allowEqual: false }] });
    expect(strict.diagnostics.map((d) => d.code)).toEqual(['impossible_range', 'newly_crossed']);
    expect(strict.diagnostics.every((d) => !d.allowEqual)).toBe(true);
  });

  it('allows overlapping ranges and strict fractional gaps without adding a step', () => {
    const constraints = [{ ...order, orderedThumbIds: ['low', 'mid', 'high'], allowEqual: false }];
    const current = [
      thumb('low', 0, { min: num(0) }),
      thumb('mid', 0.001),
      thumb('high', 0.002, { max: num(0.002) }),
    ];
    expect(run({ constraints, baseline: current, current })).toMatchObject({
      incompleteGroups: 0,
      diagnostics: [],
    });
  });

  it('allows a single-point interval in strict order but rejects reversed bounds', () => {
    const constraints = [{ ...order, allowEqual: false }];
    const point = { ...low, min: low.now, max: low.now };
    expect(run({ constraints, current: [point, high] }).diagnostics).toEqual([]);
    expect(
      run({ constraints, current: [{ ...point, min: num(-2) }, high] }).diagnostics,
    ).toMatchObject([
      { code: 'impossible_range', earlier: { thumbId: 'low' }, later: { thumbId: 'low' } },
    ]);
  });

  it('never infers constraints or matches unrelated thumbs at the same location', () => {
    const other = thumb('low', 9, { groupId: 'other' });
    const current = [other, thumb('extra', 9), low, high];
    expect(run({ current })).toMatchObject({ diagnostics: [], incompleteGroups: 0 });
    expect(run({ constraints: [], current: [thumb('low', 8), high] }).diagnostics).toEqual([]);
    expect(run({ baseline: [other, high], current: [thumb('low', 8), high] })).toMatchObject({
      diagnostics: [],
      incompleteGroups: 1,
    });
  });

  it('keeps missing, dynamic and unsupported observations distinct from zero', () => {
    for (const unknown of [missing, dynamic, { kind: 'unsupported' } as const]) {
      expect(
        run({
          current: [
            { ...low, now: unknown, min: unknown },
            { ...high, max: high.now },
          ],
        }),
      ).toMatchObject({ incompleteGroups: 1, diagnostics: [] });
    }
    expect(run({ current: [thumb('low', 1, { min: dynamic }), high] })).toMatchObject({
      incompleteGroups: 1,
      diagnostics: [{ code: 'newly_crossed' }],
    });
  });

  it('reports proven current range conflicts independently of the baseline and other unknown bounds', () => {
    const lower = thumb('low', 2, { min: num(1), max: dynamic });
    const current = [lower, thumb('high', -1, { min: missing, max: num(-1) })];
    expect(run({ baseline: [], current })).toMatchObject({
      incompleteGroups: 1,
      diagnostics: [{ code: 'impossible_range', earlier: { value: 1 }, later: { value: -1 } }],
    });
    expect(run({ current: [lower, { ...high, max: dynamic }] }).diagnostics).toEqual([
      expect.objectContaining({ code: 'newly_crossed' }),
    ]);
  });

  it('keeps a proven crossing across an unknown middle thumb', () => {
    expect(
      run({
        constraints: [{ ...order, orderedThumbIds: ['low', 'mid', 'high'] }],
        current: [thumb('mid', 0, { now: dynamic, max: dynamic }), high, thumb('low', 1)],
      }),
    ).toMatchObject({ incompleteGroups: 1, diagnostics: [{ code: 'newly_crossed' }] });
  });

  it('orders diagnostics deterministically across groups and snapshot permutations', () => {
    const constraints = [order, { ...order, groupId: 'other' }];
    const baseline = constraints.flatMap(({ groupId }) => [
      { ...low, groupId },
      { ...high, groupId },
    ]);
    const current = baseline.map((t) => ({ ...t, now: num(t.thumbId === 'low' ? 1 : 0) }));
    const result = run({ constraints, baseline, current });
    expect(result.diagnostics.map((d) => d.groupId)).toEqual(['other', 'price']);
    expect(
      run({
        constraints: constraints.toReversed(),
        baseline: baseline.toReversed(),
        current: current.toReversed(),
      }),
    ).toEqual(result);
  });

  it('accepts the size limits and compares every pair in the declared order', () => {
    const ids = Array.from({ length: 32 }, (_, i) => String(i));
    const constraints = Array.from({ length: 32 }, (_, i) => ({
      ...order,
      groupId: String(i),
      orderedThumbIds: i === 31 ? ids.slice(0, 8) : ids,
    }));
    const baseline = constraints.flatMap(({ groupId, orderedThumbIds }) =>
      orderedThumbIds.map((id, i) => thumb(id, i / 10, { groupId })),
    );
    const current = baseline.map((t) =>
      t.groupId === '0' ? { ...t, now: num(-Number(t.thumbId) / 10) } : t,
    );
    const result = run({ constraints, baseline, current });
    expect(result.incompleteGroups).toBe(0);
    expect(result.diagnostics).toHaveLength((32 * 31) / 2);
  });

  it('rejects ambiguous, malformed, sparse and excessive inputs without echoing values', () => {
    for (const invalid of [
      { baseline: [low, low] },
      { current: [high, high] },
      { constraints: [order, order] },
      { constraints: [{ ...order, orderedThumbIds: ['low', 'low'] }] },
      { constraints: [{ ...order, orderedThumbIds: ['low'] }] },
      { constraints: [{ ...order, allowEqual: 'true' }] },
      { constraints: [{ ...order, orderedThumbIds: new Array(2) }] },
      {
        constraints: [
          { ...order, orderedThumbIds: Array.from({ length: 33 }, (_, i) => String(i)) },
        ],
      },
      { current: new Array(1) },
      { baseline: [{ ...low, groupId: '' }] },
      { current: [{ ...low, thumbId: 'a'.repeat(129) }] },
      { current: [{ ...low, location: { path: '../escape', line: 1 } }] },
      { current: [{ ...low, location: { path: 'a', line: 0 } }] },
      { current: [{ ...low, min: num(NaN) }] },
      { baseline: [{ ...low, max: num(Infinity) }] },
      { current: [{ ...low, now: { kind: 'literal', text: '1' } }] },
      { current: Array.from({ length: 1001 }, (_, i) => thumb(String(i), 1)) },
      { constraints: Array.from({ length: 501 }, (_, i) => ({ ...order, groupId: String(i) })) },
    ]) {
      expect(() => run(invalid as Partial<AriaSliderBoundOrderInput>)).toThrow(
        /^invalid normalized input$/,
      );
    }
  });
});
