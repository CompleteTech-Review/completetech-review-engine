import { describe, expect, it } from 'vitest';
import {
  MODEL_TUPLE_POSITION_ENUMS_SCHEMA_DIALECT,
  MODEL_TUPLE_POSITION_ENUMS_VERSION,
  compareModelTuplePositionEnums,
} from '../src/model-tuple-position-enums.js';

const root = (schema: Record<string, unknown>) => ({
  $schema: MODEL_TUPLE_POSITION_ENUMS_SCHEMA_DIALECT,
  ...schema,
});
const tuple = (prefixItems: readonly unknown[], items = false) => ({
  type: 'array',
  prefixItems,
  items,
});
const object = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const leaf = (type: string, values?: readonly unknown[]) =>
  values === undefined ? { type } : { type, enum: values };
const inconclusive = {
  validatorVersion: MODEL_TUPLE_POSITION_ENUMS_VERSION,
  status: 'inconclusive',
  evidenceLevel: 'model_inferred',
  diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
};

describe('ModelGuard tuple position enum comparison', () => {
  it('detects added members and removed enum restrictions at multiple same-type positions', () => {
    const before = root(
      tuple([leaf('string', ['red']), leaf('string', ['small', 'medium']), leaf('number', [1])]),
    );
    const after = root(
      tuple([leaf('string', ['red', 'blue']), leaf('string'), leaf('number', [1])]),
    );
    const result = compareModelTuplePositionEnums(before, after);
    expect(result).toEqual({
      validatorVersion: MODEL_TUPLE_POSITION_ENUMS_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'enum-widened',
          path: [{ kind: 'tuple', index: 0 }],
          primitiveType: 'string',
          newlyAdmittedValuesCount: 1,
          removedValuesCount: 0,
          beforeConstraint: 'enum',
          afterConstraint: 'enum',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'enum-widened',
          path: [{ kind: 'tuple', index: 1 }],
          primitiveType: 'string',
          newlyAdmittedValuesCount: null,
          removedValuesCount: 0,
          beforeConstraint: 'enum',
          afterConstraint: 'absent',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    const serialized = JSON.stringify(result);
    for (const rawMember of ['red', 'blue', 'small', 'medium'])
      expect(serialized).not.toContain(`"${rawMember}"`);
  });

  it('compares nested tuples and keeps numeric-looking properties separate from indexes', () => {
    const before = root(
      object({
        '0': leaf('string', ['property-old']),
        entries: tuple([object({ '1': leaf('string', ['nested-old']) })]),
      }),
    );
    const after = root(
      object({
        entries: tuple([object({ '1': leaf('string', ['nested-old', 'nested-new']) })]),
        '0': leaf('string', ['property-old', 'property-new']),
      }),
    );
    expect(compareModelTuplePositionEnums(before, after).diagnostics).toMatchObject([
      { path: [{ kind: 'property', name: '0' }], newlyAdmittedValuesCount: 1 },
      {
        path: [
          { kind: 'property', name: 'entries' },
          { kind: 'tuple', index: 0 },
          { kind: 'property', name: '1' },
        ],
        newlyAdmittedValuesCount: 1,
      },
    ]);
  });

  it('treats reordered sets as equivalent and narrowing alone as clean', () => {
    expect(
      compareModelTuplePositionEnums(
        root(tuple([leaf('string', ['a', 'b', 'c'])])),
        root(tuple([leaf('string', ['c', 'b', 'a'])])),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compareModelTuplePositionEnums(
        root(tuple([leaf('string', ['a', 'b', 'c'])])),
        root(tuple([leaf('string', ['a'])])),
      ).diagnostics,
    ).toEqual([]);
  });

  it('reports only common retained positions and preserves deterministic path order', () => {
    const before = root(
      object({ z: tuple([leaf('integer', [1])]), a: tuple([leaf('boolean', [false])]) }),
    );
    const after = root(
      object({
        z: tuple([leaf('integer', [1, 2]), leaf('string', ['new'])]),
        a: tuple([leaf('boolean', [false, true])]),
      }),
    );
    expect(compareModelTuplePositionEnums(before, after).diagnostics).toMatchObject([
      {
        path: [
          { kind: 'property', name: 'a' },
          { kind: 'tuple', index: 0 },
        ],
      },
      {
        path: [
          { kind: 'property', name: 'z' },
          { kind: 'tuple', index: 0 },
        ],
      },
    ]);
  });

  it('returns one inconclusive result for unsupported, contradictory, malformed, or oversized data', () => {
    const valid = root(tuple([leaf('string', ['ok'])]));
    const invalid: unknown[] = [
      tuple([leaf('string', ['ok'])]),
      { ...valid, $schema: 'https://json-schema.org/draft-07/schema' },
      root(tuple([leaf('string', [1])])),
      root(tuple([leaf('integer', [1.5])])),
      root(tuple([leaf('string', [])])),
      root(tuple([leaf('string', ['duplicate', 'duplicate'])])),
      root(tuple([{ type: 'string', enum: ['x'], const: 'x' }])),
      root(tuple([{ type: ['string', 'null'], enum: ['x'] }])),
      root({ ...tuple([leaf('string', ['x'])]), minItems: 1 }),
      root(tuple([leaf('string', ['ok'])], 'invalid' as unknown as boolean)),
      root(tuple([leaf('string', ['x'.repeat(513)])])),
    ];
    for (const candidate of invalid) {
      expect(compareModelTuplePositionEnums(valid, candidate)).toEqual(inconclusive);
      expect(compareModelTuplePositionEnums(candidate, valid)).toEqual(inconclusive);
    }
    const tooWide = root(
      tuple([
        leaf(
          'string',
          Array.from({ length: 1001 }, (_, index) => `v${index}`),
        ),
      ]),
    );
    expect(compareModelTuplePositionEnums(valid, tooWide)).toEqual(inconclusive);
  });

  it('does not echo raw enum values or prompt text', () => {
    const marker = 'PRIVATE_PROMPT_AND_ENUM_MARKER';
    const result = compareModelTuplePositionEnums(
      root(tuple([leaf('string', [marker])])),
      root(tuple([leaf('string', [marker, 'new-secret-member'])])),
    );
    expect(result.status).toBe('complete');
    expect(JSON.stringify(result)).not.toContain(marker);
    expect(JSON.stringify(result)).not.toContain('new-secret-member');
  });
});
