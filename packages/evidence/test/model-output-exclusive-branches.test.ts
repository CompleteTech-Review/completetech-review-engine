import { describe, expect, it } from 'vitest';
import { compareModelOutputExclusiveBranches } from '../src/model-output-exclusive-branches.js';

const object = (properties: Record<string, unknown>, required: readonly string[] = []) => ({
  type: 'object',
  properties,
  required,
});
const leaf = (type: string) => ({ type });
const union = (kind: 'oneOf' | 'anyOf', ...branches: unknown[]) => ({ [kind]: branches });
const overlap = (direction: 'expanded' | 'contracted', branches: [number, number]) => ({
  code: 'exclusivity-changed',
  direction,
  branches,
  evidenceLevel: 'model_inferred',
});

describe('ModelGuard output exclusive branches', () => {
  it('reports a definite oneOf to anyOf expansion with branch coordinates only', () => {
    const left = object({ id: leaf('string'), left: leaf('boolean') }, ['id', 'left']);
    const right = object({ id: leaf('string'), right: leaf('number') }, ['id', 'right']);
    expect(
      compareModelOutputExclusiveBranches(union('oneOf', left, right), union('anyOf', right, left)),
    ).toMatchObject({
      status: 'complete',
      diagnostics: [overlap('expanded', [0, 1])],
    });
    expect(
      compareModelOutputExclusiveBranches(union('oneOf', left, right), union('anyOf', right, left))
        .diagnostics[0],
    ).toEqual(overlap('expanded', [0, 1]));
  });

  it('does not report disjoint required properties with incompatible scalar types', () => {
    const before = union(
      'oneOf',
      object({ value: leaf('string') }, ['value']),
      object({ value: leaf('number') }, ['value']),
    );
    expect(
      compareModelOutputExclusiveBranches(
        before,
        union(
          'anyOf',
          object({ value: leaf('string') }, ['value']),
          object({ value: leaf('number') }, ['value']),
        ),
      ),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('allows overlapping required sets when every jointly required field is compatible', () => {
    const before = union(
      'oneOf',
      object({ shared: leaf('integer'), a: leaf('string') }, ['shared', 'a']),
      object({ shared: leaf('number'), b: leaf('boolean') }, ['shared', 'b']),
    );
    const after = union(
      'anyOf',
      object({ shared: leaf('integer'), a: leaf('string') }, ['shared', 'a']),
      object({ shared: leaf('number'), b: leaf('boolean') }, ['shared', 'b']),
    );
    expect(compareModelOutputExclusiveBranches(before, after).diagnostics).toEqual([
      overlap('expanded', [0, 1]),
    ]);
  });

  it('reports expansion from changed branch membership and the reverse transition', () => {
    const a = object({ tag: leaf('string'), a: leaf('boolean') }, ['tag', 'a']);
    const b = object({ tag: leaf('string'), b: leaf('boolean') }, ['tag', 'b']);
    const c = object({ tag: leaf('string'), c: leaf('boolean') }, ['tag', 'c']);
    expect(
      compareModelOutputExclusiveBranches(union('oneOf', a, b), union('anyOf', a, c)).diagnostics,
    ).toEqual([overlap('expanded', [0, 1])]);
    expect(
      compareModelOutputExclusiveBranches(union('anyOf', a, b), union('oneOf', b, a)).diagnostics,
    ).toEqual([overlap('contracted', [0, 1])]);
  });

  it('is deterministic for reordered alternatives and ignores overlap that was already present', () => {
    const a = object({ key: leaf('string'), a: leaf('boolean') }, ['key', 'a']);
    const b = object({ key: leaf('string'), b: leaf('boolean') }, ['key', 'b']);
    const c = object({ key: leaf('string'), c: leaf('boolean') }, ['key', 'c']);
    const first = compareModelOutputExclusiveBranches(
      union('oneOf', a, b, c),
      union('anyOf', a, b, c),
    );
    const shuffled = compareModelOutputExclusiveBranches(
      union('oneOf', c, a, b),
      union('anyOf', b, c, a),
    );
    expect(first.diagnostics).toEqual([
      overlap('expanded', [0, 1]),
      overlap('expanded', [0, 2]),
      overlap('expanded', [1, 2]),
    ]);
    expect(shuffled.diagnostics).toEqual([
      overlap('expanded', [0, 1]),
      overlap('expanded', [0, 2]),
      overlap('expanded', [1, 2]),
    ]);
    expect(
      compareModelOutputExclusiveBranches(union('anyOf', a, b), union('anyOf', b, a)).diagnostics,
    ).toEqual([]);
  });

  it('returns inconclusive for malformed, unsupported, or oversized schemas', () => {
    const valid = union('oneOf', object({ value: leaf('string') }, ['value']));
    const invalid: unknown[] = [
      { oneOf: [] },
      { oneOf: [object({ value: { type: 'string', enum: ['x'] } }, ['value'])] },
      { oneOf: [object({ value: leaf('string') }, ['missing'])] },
      { oneOf: [object({ value: leaf('string') }, ['value', 'value'])] },
      {
        oneOf: [
          object({ value: leaf('string') }),
          object({ value: leaf('string') }),
          object({ value: leaf('string') }),
        ],
        anyOf: [],
      },
      { oneOf: [object({ value: leaf('string') })], anyOf: [] },
    ];
    let deep: unknown = leaf('string');
    for (let index = 0; index < 15; index++) deep = object({ nested: deep }, ['nested']);
    invalid.push({ oneOf: [deep] });
    invalid.push(
      union(
        'anyOf',
        ...Array.from({ length: 24 }, (_, index) =>
          object({ key: leaf('string'), [`field${index}`]: leaf('boolean') }, [
            'key',
            `field${index}`,
          ]),
        ),
      ),
    );
    for (const candidate of invalid) {
      expect(compareModelOutputExclusiveBranches(valid, candidate).status).toBe('inconclusive');
      expect(compareModelOutputExclusiveBranches(candidate, valid).status).toBe('inconclusive');
    }
  });
});
