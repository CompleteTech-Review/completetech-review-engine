import { describe, expect, it } from 'vitest';
import {
  MODEL_OUTPUT_TUPLE_SCHEMA_DIALECT,
  MODEL_OUTPUT_TUPLE_SHAPE_VERSION,
  compareModelOutputTupleSchemas,
} from '../src/model-output-tuple-shape.js';

const root = (schema: Record<string, unknown>) => ({
  $schema: MODEL_OUTPUT_TUPLE_SCHEMA_DIALECT,
  ...schema,
});
const tuple = (prefixItems: readonly unknown[], items: boolean) => ({
  type: 'array',
  prefixItems,
  items,
});
const object = (properties: Record<string, unknown>, required?: readonly string[]) =>
  required === undefined
    ? { type: 'object', properties }
    : { type: 'object', properties, required };
const leaf = (type: string) => ({ type });

describe('ModelGuard output tuple shape comparison', () => {
  it('reports primitive type changes for reordered tuple positions', () => {
    const before = root(tuple([leaf('string'), leaf('number'), leaf('boolean')], false));
    const after = root(tuple([leaf('number'), leaf('string'), leaf('boolean')], false));

    expect(compareModelOutputTupleSchemas(before, after)).toEqual({
      validatorVersion: MODEL_OUTPUT_TUPLE_SHAPE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'changed-primitive-type',
          path: [{ kind: 'tuple', index: 0 }],
          beforeType: 'string',
          afterType: 'number',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'changed-primitive-type',
          path: [{ kind: 'tuple', index: 1 }],
          beforeType: 'number',
          afterType: 'string',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports changes within nested object properties while keeping tuple indices separate', () => {
    const before = root(
      object({
        coords: tuple(
          [object({ label: leaf('string'), '0': leaf('boolean') }, ['label']), leaf('integer')],
          true,
        ),
      }),
    );
    const after = root(
      object({
        coords: tuple(
          [object({ label: leaf('number'), '0': leaf('string') }, ['label']), leaf('integer')],
          true,
        ),
      }),
    );

    const result = compareModelOutputTupleSchemas(before, after);
    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-primitive-type',
        path: [
          { kind: 'property', name: 'coords' },
          { kind: 'tuple', index: 0 },
          { kind: 'property', name: '0' },
        ],
        beforeType: 'boolean',
        afterType: 'string',
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'changed-primitive-type',
        path: [
          { kind: 'property', name: 'coords' },
          { kind: 'tuple', index: 0 },
          { kind: 'property', name: 'label' },
        ],
        beforeType: 'string',
        afterType: 'number',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('reports removed tuple positions and newly disallowed trailing items', () => {
    const before = root(tuple([leaf('string'), leaf('number'), leaf('boolean')], true));
    const after = root(tuple([leaf('string')], false));

    expect(compareModelOutputTupleSchemas(before, after).diagnostics).toEqual([
      {
        code: 'newly-disallowed-trailing-items',
        path: [],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-tuple-position',
        path: [{ kind: 'tuple', index: 1 }],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-tuple-position',
        path: [{ kind: 'tuple', index: 2 }],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('treats equivalent tuples as clean and permits trailing additions or relaxed trailing items', () => {
    const equivalent = root(
      object({
        b: tuple([leaf('string'), leaf('integer')], false),
        a: object({ z: leaf('boolean'), y: leaf('null') }),
      }),
    );
    const reorderedProperties = root(
      object({
        a: object({ y: leaf('null'), z: leaf('boolean') }),
        b: tuple([leaf('string'), leaf('integer')], false),
      }),
    );
    expect(compareModelOutputTupleSchemas(equivalent, reorderedProperties)).toEqual({
      validatorVersion: MODEL_OUTPUT_TUPLE_SHAPE_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });

    const extendedBefore = root(tuple([leaf('string')], false));
    const extendedAfter = root(tuple([leaf('string'), leaf('number')], true));
    expect(compareModelOutputTupleSchemas(extendedBefore, extendedAfter).diagnostics).toEqual([]);
  });

  it('reports each newly constrained trailing position, including in nested tuples', () => {
    for (const items of [true, false]) {
      const before = root(object({ pair: tuple([leaf('string')], true) }));
      const after = root(
        object({ pair: tuple([leaf('string'), leaf('number'), leaf('boolean')], items) }),
      );
      const result = compareModelOutputTupleSchemas(before, after);
      expect(result.status).toBe('complete');
      expect(
        result.diagnostics.filter(
          (diagnostic) => diagnostic.code === 'newly-constrained-trailing-position',
        ),
      ).toEqual(
        [1, 2].map((index) => ({
          code: 'newly-constrained-trailing-position',
          path: [
            { kind: 'property', name: 'pair' },
            { kind: 'tuple', index },
          ],
          evidenceLevel: 'model_inferred',
        })),
      );
    }
  });

  it('supports nested tuples while preserving segment ordering', () => {
    const before = root(tuple([tuple([leaf('string'), leaf('number')], true)], true));
    const after = root(tuple([tuple([leaf('string')], false)], true));

    expect(compareModelOutputTupleSchemas(before, after).diagnostics).toEqual([
      {
        code: 'newly-disallowed-trailing-items',
        path: [{ kind: 'tuple', index: 0 }],
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'removed-tuple-position',
        path: [
          { kind: 'tuple', index: 0 },
          { kind: 'tuple', index: 1 },
        ],
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('returns inconclusive without echoing prompt or example content for dialect ambiguity, references, composition, partial inputs, and invalid shapes', () => {
    const valid = root(tuple([leaf('string')], false));
    const secretMarker = 'PROMPT_CONTENT_DO_NOT_ECHO';
    const invalid: unknown[] = [
      // Missing or unsupported dialect
      tuple([leaf('string')], false),
      {
        $schema: 'https://json-schema.org/draft/2019-09/schema',
        ...tuple([leaf('string')], false),
      },
      { $schema: 'http://json-schema.org/draft-07/schema#', ...tuple([leaf('string')], false) },
      root(object({ nested: root(tuple([leaf('string')], false)) })),
      // References and composition
      root({ $ref: '#/$defs/Tuple' }),
      root({ allOf: [tuple([leaf('string')], false)] }),
      root(tuple([{ anyOf: [leaf('string'), leaf('number')] }], false)),
      root(tuple([{ oneOf: [leaf('string'), leaf('number')] }], false)),
      // Unsupported keywords (bounds, enums, examples, additionalItems, prompt metadata)
      root({ ...tuple([leaf('string')], false), minItems: 1 }),
      root({ ...tuple([leaf('string')], false), maxItems: 2 }),
      root(tuple([{ type: 'string', enum: ['a'] }], false)),
      root({ ...tuple([leaf('string')], false), examples: [[secretMarker]] }),
      root({ ...tuple([leaf('string')], false), description: secretMarker }),
      root({ type: 'array', prefixItems: [leaf('string')], additionalItems: false }),
      // Partial / invalid node shapes
      undefined,
      null,
      root(leaf('string')),
      root(tuple([], false)),
      root({ type: 'array', prefixItems: [leaf('string')] }),
      root({ type: 'array', prefixItems: [leaf('string')], items: leaf('number') }),
      root({ type: 'array', prefixItems: 'string', items: false }),
      root(object({ pair: object({ a: leaf('string') }, ['missing']) })),
      root(object({ pair: object({ a: leaf('string') }, ['a', 'a']) })),
    ];

    for (const [index, candidate] of invalid.entries()) {
      const forward = compareModelOutputTupleSchemas(valid, candidate);
      const backward = compareModelOutputTupleSchemas(candidate, valid);
      expect(forward.status, `forward case ${index}`).toBe('inconclusive');
      expect(backward.status, `backward case ${index}`).toBe('inconclusive');
      expect(forward.diagnostics, `forward diagnostics ${index}`).toEqual([
        { code: 'inconclusive', evidenceLevel: 'model_inferred' },
      ]);
      expect(JSON.stringify(forward)).not.toContain(secretMarker);
      expect(JSON.stringify(backward)).not.toContain(secretMarker);
    }

    // Incompatible node kind change between before and after
    const shapeChange = compareModelOutputTupleSchemas(
      root(tuple([leaf('string')], false)),
      root(tuple([object({ a: leaf('string') })], false)),
    );
    expect(shapeChange.status).toBe('inconclusive');
  });

  it('returns inconclusive when depth limits or cycles are exceeded', () => {
    const valid = root(tuple([leaf('string')], false));
    let deepTuple: unknown = leaf('string');
    for (let index = 0; index < 14; index++) {
      deepTuple = tuple([deepTuple], false);
    }
    const deepRoot = root(deepTuple as Record<string, unknown>);
    expect(compareModelOutputTupleSchemas(valid, deepRoot).status).toBe('inconclusive');
    expect(compareModelOutputTupleSchemas(deepRoot, valid).status).toBe('inconclusive');

    const cyclic: Record<string, unknown> = { type: 'array', items: false };
    cyclic.prefixItems = [cyclic];
    const cyclicRoot = root(cyclic);
    expect(compareModelOutputTupleSchemas(valid, cyclicRoot).status).toBe('inconclusive');
  });
});
