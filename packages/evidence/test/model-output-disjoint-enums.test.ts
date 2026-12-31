import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_DISJOINT_ENUMS_VERSION,
  compareModelOutputDisjointEnums,
} from '../src/model-output-disjoint-enums.js';

const object = (properties: Record<string, unknown>, required: readonly string[] = []) => ({
  type: 'object',
  properties,
  required,
});
const finite = (constraint: Record<string, unknown>) => constraint;
const leaf = (type: string) => ({ type });
const inconclusiveResult = {
  validatorVersion: MODEL_OUTPUT_DISJOINT_ENUMS_VERSION,
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
} as const;

describe('ModelGuard disjoint finite output domains', () => {
  it('reports an enum replaced by a disjoint const with counts and no literals', () => {
    expect(
      compareModelOutputDisjointEnums(
        object({ state: finite({ type: 'string', enum: ['queued', 'running', 'done'] }) }, [
          'state',
        ]),
        object({ state: finite({ type: 'string', const: 'failed' }) }, ['state']),
      ),
    ).toEqual({
      validatorVersion: MODEL_OUTPUT_DISJOINT_ENUMS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'disjoint-required-domain',
          path: ['state'],
          beforeCount: 3,
          afterCount: 1,
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('preserves JSON type identity and recognizes shared null', () => {
    const compare = (before: unknown, after: unknown) =>
      compareModelOutputDisjointEnums(
        object({ value: before }, ['value']),
        object({ value: after }, ['value']),
      );
    expect(compare(finite({ enum: [1] }), finite({ const: '1' })).diagnostics).toHaveLength(1);
    expect(compare(finite({ enum: [null, 'x'] }), finite({ const: null })).diagnostics).toEqual([]);
  });

  it('does not report partially overlapping domains', () => {
    const result = compareModelOutputDisjointEnums(
      object({ state: finite({ type: 'string', enum: ['ready', 'busy'] }) }, ['state']),
      object({ state: finite({ type: 'string', enum: ['busy', 'closed'] }) }, ['state']),
    );
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([]);
  });

  it('ignores fields made optional and descendants under optional parents', () => {
    const before = object(
      {
        direct: finite({ enum: ['a'] }),
        parent: object({ child: finite({ enum: ['a'] }) }, ['child']),
      },
      ['direct', 'parent'],
    );
    const after = object(
      {
        direct: finite({ enum: ['b'] }),
        parent: object({ child: finite({ enum: ['b'] }) }, ['child']),
      },
      [],
    );
    expect(compareModelOutputDisjointEnums(before, after).diagnostics).toEqual([]);
  });

  it('reports nested required paths and sorts them deterministically', () => {
    const before = object(
      { z: finite({ const: true }), nested: object({ item: finite({ enum: [1, 2] }) }, ['item']) },
      ['z', 'nested'],
    );
    const after = object(
      { nested: object({ item: finite({ const: 3 }) }, ['item']), z: finite({ const: false }) },
      ['nested', 'z'],
    );
    expect(compareModelOutputDisjointEnums(before, after).diagnostics).toMatchObject([
      { path: ['nested', 'item'], beforeCount: 2, afterCount: 1 },
      { path: ['z'], beforeCount: 1, afterCount: 1 },
    ]);
  });

  it('intersects finite constraints with primitive types and rejects inconsistent restrictions', () => {
    const compare = (before: unknown, after: unknown) =>
      compareModelOutputDisjointEnums(
        object({ value: before }, ['value']),
        object({ value: after }, ['value']),
      );
    expect(
      compare(finite({ type: 'integer', enum: [1, 2.5] }), finite({ type: 'integer', const: 2 }))
        .diagnostics,
    ).toMatchObject([{ beforeCount: 1, afterCount: 1 }]);
    expect(
      compare(finite({ type: 'string', const: 1 }), finite({ type: 'string', const: 'x' })),
    ).toEqual(inconclusiveResult);
    expect(
      compare(finite({ type: 'integer', enum: ['x'] }), finite({ type: 'integer', const: 2 })),
    ).toEqual(inconclusiveResult);
  });

  it('returns inconclusive for composed schemas and malformed finite constraints', () => {
    const valid = object({ value: finite({ type: 'string', enum: ['a'] }) }, ['value']);
    const invalid: unknown[] = [
      object({ value: { anyOf: [finite({ const: 'a' }), finite({ const: 'b' })] } }, ['value']),
      object({ value: { allOf: [finite({ const: 'a' })] } }, ['value']),
      object({ value: { type: 'string', enum: [] } }, ['value']),
      object({ value: { type: 'string', enum: ['a', 'a'] } }, ['value']),
      object({ value: { type: 'array', const: [] } }, ['value']),
      object({ value: { type: ['string', 'null'], const: null } }, ['value']),
    ];
    for (const schema of invalid) {
      expect(compareModelOutputDisjointEnums(valid, schema)).toEqual(inconclusiveResult);
      expect(compareModelOutputDisjointEnums(schema, valid)).toEqual(inconclusiveResult);
    }
  });

  it('is deterministic and emits versioned model-inferred evidence', () => {
    const before = object({ b: finite({ const: 'old' }), a: finite({ const: 1 }) }, ['a', 'b']);
    const after = object({ a: finite({ const: 2 }), b: finite({ const: 'new' }) }, ['b', 'a']);
    const result = compareModelOutputDisjointEnums(before, after);
    expect(result).toEqual(compareModelOutputDisjointEnums(before, after));
    expect(result.validatorVersion).toBe(MODEL_OUTPUT_DISJOINT_ENUMS_VERSION);
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(JSON.stringify(result)).not.toMatch(/old|new/);
  });

  it('ignores unconstrained leaves', () => {
    expect(
      compareModelOutputDisjointEnums(
        object({ value: leaf('string') }, ['value']),
        object({ value: finite({ type: 'string', const: 'x' }) }, ['value']),
      ).diagnostics,
    ).toEqual([]);
  });
});
