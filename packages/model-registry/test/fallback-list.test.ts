import { describe, expect, it } from 'vitest';
import { validateFallbackList } from '../src/index.js';

const a = { modelId: '11111111-1111-1111-1111-111111111111', modelVersion: 1 };
const b = { modelId: '22222222-2222-2222-2222-222222222222', modelVersion: 1 };
const a2 = { ...a, modelVersion: 2 };

describe('explicit fallback list', () => {
  it('preserves caller order independently of the existing snapshot and copies references', () => {
    const input = [{ ...b }, { ...a2 }, { ...a }];
    const result = validateFallbackList(input, [a, b, a2]);
    expect(result).toEqual([b, a2, a]);
    input[0]!.modelVersion = 2;
    expect(result[0]).toEqual(b);
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result[0])).toBe(true);
    expect(validateFallbackList([], [a])).toEqual([]);
  });
  it('rejects missing exact versions and duplicates', () => {
    expect(() => validateFallbackList([a2], [a])).toThrow();
    expect(() => validateFallbackList([a, a], [a])).toThrow();
  });
  it('rejects malformed references and lists', () => {
    for (const bad of [
      { ...a, modelVersion: 0 },
      { ...a, modelVersion: 1.5 },
      { ...a, modelVersion: 2147483648 },
      { ...a, modelId: a.modelId.toUpperCase().replace('1111', 'AAAA') },
      { ...a, extra: true },
      null,
    ]) {
      expect(() => validateFallbackList([bad as typeof a], [a])).toThrow();
      expect(() => validateFallbackList([a], [bad as typeof a])).toThrow();
    }
    expect(() => validateFallbackList(null as unknown as (typeof a)[], [a])).toThrow();
  });
});
