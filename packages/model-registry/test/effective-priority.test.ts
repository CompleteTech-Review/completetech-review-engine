import { describe, expect, it } from 'vitest';
import { effectiveFallbackPriorities } from '../src/index.js';
const a = { modelId: '11111111-1111-1111-1111-111111111111', modelVersion: 1 };
const b = { modelId: '22222222-2222-2222-2222-222222222222', modelVersion: 1 };
describe('effective fallback priorities', () => {
  it('uses explicit order and returns detached one-based ranks', () => {
    const refs = [{ ...b }, { ...a }];
    const ranks = effectiveFallbackPriorities(refs, [a, b]);
    expect(ranks).toEqual([
      { reference: b, priority: 1 },
      { reference: a, priority: 2 },
    ]);
    refs[0]!.modelVersion = 3;
    expect(ranks[0]!.reference).toEqual(b);
    expect(Object.isFrozen(ranks)).toBe(true);
  });
  it('rejects duplicates and references outside the supplied tenant snapshot', () => {
    expect(() => effectiveFallbackPriorities([a, a], [a, b])).toThrow();
    expect(() => effectiveFallbackPriorities([b], [a])).toThrow();
    expect(effectiveFallbackPriorities([], [a])).toEqual([]);
  });
});
