import { describe, expect, it } from 'vitest';
import { compareModelMapEnumExpansion } from '../src/model-map-enum-expansion.js';

const object = (properties: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  ...extra,
});
const map = (enumValues?: unknown) => ({
  type: 'object',
  additionalProperties:
    enumValues === undefined ? { type: 'string' } : { type: 'string', enum: enumValues },
});

describe('ModelGuard dictionary enum expansion', () => {
  it('reports added string alternatives and complete constraint loss by structured path', () => {
    const before = object({
      first: map(['red', 'blue']),
      nested: object({ first: map(['on']) }),
    });
    const after = object({
      first: map(['blue', 'green', 'red']),
      nested: object({ first: map() }),
    });
    expect(compareModelMapEnumExpansion(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'map-enum-expanded',
          path: ['first'],
          addedCount: 1,
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'map-enum-constraint-removed',
          path: ['nested', 'first'],
          evidenceLevel: 'model_inferred',
        },
      ],
    });
    const serialized = JSON.stringify(compareModelMapEnumExpansion(before, after));
    for (const sample of ['"red"', '"blue"', '"green"', '"on"']) {
      expect(serialized).not.toContain(sample);
    }
  });

  it('ignores reordered equivalent enums and narrowing, and is deterministic', () => {
    const before = object({ values: map(['alpha', 'beta']) });
    const same = object({ values: map(['beta', 'alpha']) });
    const narrower = object({ values: map(['alpha']) });
    expect(compareModelMapEnumExpansion(before, same).diagnostics).toEqual([]);
    expect(compareModelMapEnumExpansion(before, narrower).diagnostics).toEqual([]);
    expect(compareModelMapEnumExpansion(before, same)).toEqual(
      compareModelMapEnumExpansion(before, same),
    );
  });

  it('treats malformed enums, mixed types, references and overlapping patterns as inconclusive', () => {
    const valid = object({ values: map(['a']) });
    const candidates = [
      object({ values: map(['a', 2]) }),
      object({
        values: { type: 'object', additionalProperties: { type: 'string', enum: ['a', 'a'] } },
      }),
      object({ values: { $ref: '#/$defs/Values' } }),
      object({ values: map(['a']) }, { patternProperties: { '^v': map(['a']) } }),
      object({
        values: {
          type: 'object',
          patternProperties: { '^x': { type: 'string' } },
          additionalProperties: { type: 'string', enum: ['a'] },
        },
      }),
    ];
    for (const candidate of candidates) {
      expect(compareModelMapEnumExpansion(valid, candidate)).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('requires explicit comparable map schemas and bounds traversal and output', () => {
    expect(compareModelMapEnumExpansion(object({}), object({}))).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
    expect(
      compareModelMapEnumExpansion(
        object({ values: map(['a']) }),
        object({ values: { type: 'object' } }),
      ),
    ).toMatchObject({ status: 'inconclusive' });
    const huge = Array.from({ length: 1001 }, (_, index) => `v${index}`);
    expect(
      compareModelMapEnumExpansion(object({ values: map(['a']) }), object({ values: map(huge) })),
    ).toMatchObject({ status: 'inconclusive' });
  });
});
