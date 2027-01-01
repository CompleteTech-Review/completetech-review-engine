import { describe, expect, it } from 'vitest';
import {
  MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS,
  MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
  compareModelArrayContainsItemFit,
} from '../src/model-array-contains-item-fit.js';

const DRAFT_2020_12 = 'https://json-schema.org/draft/2020-12/schema';
const DRAFT_2019_09 = 'https://json-schema.org/draft/2019-09/schema';
const DRAFT_07 = 'http://json-schema.org/draft-07/schema#';

const schema = (
  properties: Record<string, unknown>,
  options: { required?: string[]; dialect?: string } = {},
) => ({
  ...(options.dialect ? { $schema: options.dialect } : {}),
  type: 'object',
  properties,
  ...(options.required ? { required: options.required } : {}),
});

const arraySchema = (items: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  type: 'array',
  items,
  ...extra,
});

const enumDomain = (values: unknown[], type?: string | string[]) => ({
  ...(type === undefined ? {} : { type }),
  enum: values,
});

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

describe('ModelGuard array items/contains fit comparison', () => {
  it('detects incompatible items and contains enums with implicit minimum one', () => {
    const before = schema(
      {
        tags: arraySchema(enumDomain(['alpha', 'beta'], 'string'), {
          contains: enumDomain(['alpha'], 'string'),
        }),
      },
      { required: ['tags'], dialect: DRAFT_2020_12 },
    );
    const after = schema(
      {
        tags: arraySchema(enumDomain(['alpha', 'beta'], 'string'), {
          contains: enumDomain(['gamma'], 'string'),
        }),
      },
      { required: ['tags'], dialect: DRAFT_2020_12 },
    );

    expect(compareModelArrayContainsItemFit(before, after)).toEqual({
      validatorVersion: MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'no-matching-items',
          path: ['tags'],
          required: true,
          bounds: {
            allowedItemCount: 2,
            matchingItemCount: 0,
            nonMatchingItemCount: 2,
            effectiveMinItems: 0,
            effectiveMinContains: 1,
            minContainsImplicit: true,
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('detects mandatory array length forcing more matches than maxContains when all items match', () => {
    const before = schema(
      {
        roles: arraySchema(enumDomain(['admin', 'editor', 'viewer'], 'string'), {
          minItems: 3,
          contains: enumDomain(['admin', 'editor'], 'string'),
          maxContains: 2,
        }),
      },
      { required: ['roles'] },
    );
    const after = schema(
      {
        roles: arraySchema(enumDomain(['admin', 'editor'], 'string'), {
          minItems: 3,
          contains: enumDomain(['admin', 'editor', 'owner'], 'string'),
          maxContains: 2,
        }),
      },
      { required: ['roles'] },
    );

    expect(compareModelArrayContainsItemFit(before, after)).toEqual({
      validatorVersion: MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'min-items-exceeds-max-contains',
          path: ['roles'],
          required: true,
          bounds: {
            allowedItemCount: 2,
            matchingItemCount: 2,
            nonMatchingItemCount: 0,
            effectiveMinItems: 3,
            minItems: 3,
            effectiveMinContains: 1,
            minContainsImplicit: true,
            maxContains: 2,
          },
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('accepts a valid mixed array where non-matching items can pad mandatory length', () => {
    const before = schema({
      labels: arraySchema(enumDomain(['critical', 'warning', 'info'], 'string'), {
        minItems: 4,
        maxItems: 6,
        contains: enumDomain(['critical'], 'string'),
        minContains: 1,
        maxContains: 2,
        uniqueItems: false,
      }),
    });
    const after = schema({
      labels: arraySchema(enumDomain(['critical', 'info'], 'string'), {
        minItems: 5,
        maxItems: 6,
        contains: enumDomain(['critical'], 'string'),
        minContains: 1,
        maxContains: 2,
        uniqueItems: false,
      }),
    });

    expect(compareModelArrayContainsItemFit(before, after)).toEqual({
      validatorVersion: MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('handles explicit zero minContains for incompatible enums, maxItems zero, and all-matching cap zero', () => {
    const incompatibleAllowed = compareModelArrayContainsItemFit(
      schema({
        items: arraySchema(enumDomain(['a', 'b'], 'string'), {
          minItems: 2,
          contains: enumDomain(['a'], 'string'),
          minContains: 0,
        }),
      }),
      schema({
        items: arraySchema(enumDomain(['a', 'b'], 'string'), {
          minItems: 2,
          contains: enumDomain(['z'], 'string'),
          minContains: 0,
        }),
      }),
    );
    expect(incompatibleAllowed).toEqual({
      validatorVersion: MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });

    const zeroToImplicitOne = compareModelArrayContainsItemFit(
      schema({
        items: arraySchema(enumDomain(['a', 'b'], 'string'), {
          contains: enumDomain(['z'], 'string'),
          minContains: 0,
        }),
      }),
      schema({
        items: arraySchema(enumDomain(['a', 'b'], 'string'), {
          contains: enumDomain(['z'], 'string'),
        }),
      }),
    );
    expect(zeroToImplicitOne.diagnostics).toEqual([
      {
        code: 'no-matching-items',
        path: ['items'],
        required: false,
        bounds: {
          allowedItemCount: 2,
          matchingItemCount: 0,
          nonMatchingItemCount: 2,
          effectiveMinItems: 0,
          effectiveMinContains: 1,
          minContainsImplicit: true,
        },
        evidenceLevel: 'model_inferred',
      },
    ]);

    const emptyArrayAllowedWhenCapZero = compareModelArrayContainsItemFit(
      schema({
        onlyMatch: arraySchema(enumDomain(['a'], 'string'), {
          contains: enumDomain(['a'], 'string'),
          minContains: 0,
          maxContains: 0,
        }),
        zeroMaxItems: arraySchema(enumDomain(['a'], 'string'), {
          maxItems: 0,
          contains: enumDomain(['a'], 'string'),
          minContains: 0,
        }),
      }),
      schema({
        onlyMatch: arraySchema(enumDomain(['a'], 'string'), {
          minItems: 0,
          contains: enumDomain(['a'], 'string'),
          minContains: 0,
          maxContains: 0,
        }),
        zeroMaxItems: arraySchema(enumDomain(['a'], 'string'), {
          maxItems: 0,
          contains: enumDomain(['a'], 'string'),
          minContains: 0,
        }),
      }),
    );
    expect(emptyArrayAllowedWhenCapZero).toMatchObject({ status: 'complete', diagnostics: [] });

    const capZeroBrokenByMinItems = compareModelArrayContainsItemFit(
      schema({
        onlyMatch: arraySchema(enumDomain(['a'], 'string'), {
          contains: enumDomain(['a'], 'string'),
          minContains: 0,
          maxContains: 0,
        }),
      }),
      schema({
        onlyMatch: arraySchema(enumDomain(['a'], 'string'), {
          minItems: 1,
          contains: enumDomain(['a'], 'string'),
          minContains: 0,
          maxContains: 0,
        }),
      }),
    );
    expect(capZeroBrokenByMinItems.diagnostics).toEqual([
      {
        code: 'min-items-exceeds-max-contains',
        path: ['onlyMatch'],
        required: false,
        bounds: {
          allowedItemCount: 1,
          matchingItemCount: 1,
          nonMatchingItemCount: 0,
          effectiveMinItems: 1,
          minItems: 1,
          effectiveMinContains: 0,
          minContainsImplicit: false,
          minContains: 0,
          maxContains: 0,
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('detects maxItems below explicit or implicit minContains', () => {
    const before = schema(
      {
        implicitMin: arraySchema(enumDomain(['a'], 'string'), {
          maxItems: 1,
          contains: enumDomain(['a'], 'string'),
        }),
        explicitMin: arraySchema(enumDomain(['a', 'b'], 'string'), {
          maxItems: 2,
          contains: enumDomain(['a'], 'string'),
          minContains: 2,
        }),
      },
      { required: ['implicitMin'], dialect: DRAFT_2019_09 },
    );
    const after = schema(
      {
        implicitMin: arraySchema(enumDomain(['a'], 'string'), {
          maxItems: 0,
          contains: enumDomain(['a'], 'string'),
        }),
        explicitMin: arraySchema(enumDomain(['a', 'b'], 'string'), {
          maxItems: 1,
          contains: enumDomain(['a'], 'string'),
          minContains: 2,
        }),
      },
      { required: ['implicitMin'], dialect: DRAFT_2019_09 },
    );

    expect(compareModelArrayContainsItemFit(before, after).diagnostics).toEqual([
      {
        code: 'max-items-below-min-contains',
        path: ['explicitMin'],
        required: false,
        bounds: {
          allowedItemCount: 2,
          matchingItemCount: 1,
          nonMatchingItemCount: 1,
          effectiveMinItems: 0,
          maxItems: 1,
          effectiveMinContains: 2,
          minContainsImplicit: false,
          minContains: 2,
        },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'max-items-below-min-contains',
        path: ['implicitMin'],
        required: true,
        bounds: {
          allowedItemCount: 1,
          matchingItemCount: 1,
          nonMatchingItemCount: 0,
          effectiveMinItems: 0,
          maxItems: 0,
          effectiveMinContains: 1,
          minContainsImplicit: true,
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('preserves strict JSON distinction between null, boolean, string, and numeric enum members', () => {
    const before = schema({
      boolVsNull: arraySchema(enumDomain([false, null], ['boolean', 'null']), {
        contains: enumDomain([null], 'null'),
      }),
      mixedNullBool: arraySchema(enumDomain([false, null], ['boolean', 'null']), {
        minItems: 3,
        contains: enumDomain([null], 'null'),
        maxContains: 1,
      }),
      filteredByType: arraySchema(enumDomain([false, null], ['boolean', 'null']), {
        contains: enumDomain([null], 'null'),
      }),
      stringVsPrimitives: arraySchema(enumDomain(['false', 'null', false], ['string', 'boolean']), {
        contains: enumDomain([false], 'boolean'),
      }),
      numberIntegerEqual: arraySchema(enumDomain([1, 1.5], 'number'), {
        minItems: 3,
        contains: enumDomain([1, 1.5], 'integer'),
        maxContains: 1,
      }),
    });
    const after = schema({
      // Only boolean false remains; null does not equal false.
      boolVsNull: arraySchema(enumDomain([false], 'boolean'), {
        contains: enumDomain([null], 'null'),
      }),
      // Still valid mixed array: null matches, false does not match.
      mixedNullBool: arraySchema(enumDomain([false, null], ['boolean', 'null']), {
        minItems: 4,
        contains: enumDomain([null], 'null'),
        maxContains: 1,
      }),
      // Enum mentions null, but type: "boolean" excludes null from the effective items domain.
      filteredByType: arraySchema(enumDomain([false, null], 'boolean'), {
        contains: enumDomain([null], 'null'),
      }),
      // Strings "false" and "null" do not match boolean false.
      stringVsPrimitives: arraySchema(enumDomain(['false', 'null'], 'string'), {
        contains: enumDomain([false], 'boolean'),
      }),
      // JSON number 1 matches integer 1; 1.5 is excluded from contains by type: "integer", so valid mixed.
      numberIntegerEqual: arraySchema(enumDomain([1, 1.5], 'number'), {
        minItems: 4,
        contains: enumDomain([1, 1.5], 'integer'),
        maxContains: 1,
      }),
    });

    expect(compareModelArrayContainsItemFit(before, after).diagnostics).toEqual([
      {
        code: 'no-matching-items',
        path: ['boolVsNull'],
        required: false,
        bounds: {
          allowedItemCount: 1,
          matchingItemCount: 0,
          nonMatchingItemCount: 1,
          effectiveMinItems: 0,
          effectiveMinContains: 1,
          minContainsImplicit: true,
        },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'no-matching-items',
        path: ['filteredByType'],
        required: false,
        bounds: {
          allowedItemCount: 1,
          matchingItemCount: 0,
          nonMatchingItemCount: 1,
          effectiveMinItems: 0,
          effectiveMinContains: 1,
          minContainsImplicit: true,
        },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'no-matching-items',
        path: ['stringVsPrimitives'],
        required: false,
        bounds: {
          allowedItemCount: 2,
          matchingItemCount: 0,
          nonMatchingItemCount: 2,
          effectiveMinItems: 0,
          effectiveMinContains: 1,
          minContainsImplicit: true,
        },
        evidenceLevel: 'model_inferred',
      },
    ]);

    // When type is omitted, enum still distinguishes null from boolean false.
    const untypedBefore = schema({
      flags: arraySchema(enumDomain([null, false]), {
        minItems: 3,
        contains: enumDomain([null]),
        maxContains: 1,
      }),
    });
    const untypedAfter = schema({
      flags: arraySchema(enumDomain([null]), {
        minItems: 3,
        contains: enumDomain([null, false]),
        maxContains: 1,
      }),
    });
    expect(compareModelArrayContainsItemFit(untypedBefore, untypedAfter).diagnostics).toEqual([
      {
        code: 'min-items-exceeds-max-contains',
        path: ['flags'],
        required: false,
        bounds: {
          allowedItemCount: 1,
          matchingItemCount: 1,
          nonMatchingItemCount: 0,
          effectiveMinItems: 3,
          minItems: 3,
          effectiveMinContains: 1,
          minContainsImplicit: true,
          maxContains: 1,
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles omitted bounds and does not report already-empty or newly-fixed domains', () => {
    // Omitted maxContains lets all-matching arrays satisfy arbitrary minItems.
    // Omitted minItems allows 0-length arrays; omitted maxItems allows arbitrary minContains.
    const omittedBounds = compareModelArrayContainsItemFit(
      schema({
        noMaxContains: arraySchema(enumDomain(['a'], 'string'), {
          minItems: 10,
          contains: enumDomain(['a'], 'string'),
        }),
        noMaxItems: arraySchema(enumDomain(['a'], 'string'), {
          contains: enumDomain(['a'], 'string'),
          minContains: 10,
        }),
        containsAbsentMetadataIgnored: arraySchema(enumDomain(['a'], 'string'), {
          minItems: 5,
          minContains: 99,
          maxContains: 0,
        }),
      }),
      schema({
        noMaxContains: arraySchema(enumDomain(['a'], 'string'), {
          minItems: 20,
          contains: enumDomain(['a'], 'string'),
        }),
        noMaxItems: arraySchema(enumDomain(['a'], 'string'), {
          contains: enumDomain(['a'], 'string'),
          minContains: 25,
        }),
        containsAbsentMetadataIgnored: arraySchema(enumDomain(['a'], 'string'), {
          minItems: 5,
          minContains: 99,
          maxContains: 0,
        }),
      }),
    );
    expect(omittedBounds).toEqual({
      validatorVersion: MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });

    // Already-empty domains and domains that become valid do not emit newly-empty diagnostics.
    const alreadyEmpty = schema({
      stillBroken: arraySchema(enumDomain(['a'], 'string'), {
        contains: enumDomain(['b'], 'string'),
      }),
      repaired: arraySchema(enumDomain(['a'], 'string'), {
        minItems: 3,
        contains: enumDomain(['a'], 'string'),
        maxContains: 1,
      }),
    });
    const next = schema({
      stillBroken: arraySchema(enumDomain(['a'], 'string'), {
        contains: enumDomain(['c'], 'string'),
        minContains: 2,
      }),
      repaired: arraySchema(enumDomain(['a', 'x'], 'string'), {
        minItems: 3,
        contains: enumDomain(['a'], 'string'),
        maxContains: 1,
      }),
    });
    expect(compareModelArrayContainsItemFit(alreadyEmpty, next)).toMatchObject({
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports newly empty domains on nested objects, added properties, and empty item domains', () => {
    const before = schema(
      {
        summary: { type: 'string' },
        nested: {
          type: 'object',
          properties: {
            codes: arraySchema(enumDomain(['ok'], 'string'), { minItems: 1 }),
          },
          required: ['codes'],
        },
        optionalBranch: {
          type: 'object',
          properties: {
            flags: arraySchema(enumDomain([true, false], 'boolean'), { minItems: 2 }),
          },
          required: ['flags'],
        },
      },
      { required: ['nested'] },
    );
    const after = schema(
      {
        summary: { type: 'string' },
        nested: {
          type: 'object',
          properties: {
            // Effective items domain becomes empty (type boolean excludes null).
            codes: arraySchema(enumDomain([null], 'boolean'), { minItems: 1 }),
          },
          required: ['codes'],
        },
        optionalBranch: {
          type: 'object',
          properties: {
            flags: arraySchema(enumDomain([true], 'boolean'), {
              minItems: 2,
              contains: enumDomain([true], 'boolean'),
              maxContains: 1,
            }),
          },
          required: ['flags'],
        },
        added: arraySchema(enumDomain(['a'], 'string'), {
          contains: enumDomain(['b'], 'string'),
        }),
      },
      { required: ['nested', 'added'] },
    );

    expect(compareModelArrayContainsItemFit(before, after).diagnostics).toEqual([
      {
        code: 'no-matching-items',
        path: ['added'],
        required: true,
        bounds: {
          allowedItemCount: 1,
          matchingItemCount: 0,
          nonMatchingItemCount: 1,
          effectiveMinItems: 0,
          effectiveMinContains: 1,
          minContainsImplicit: true,
        },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'empty-item-domain',
        path: ['nested', 'codes'],
        required: true,
        bounds: {
          allowedItemCount: 0,
          effectiveMinItems: 1,
          minItems: 1,
        },
        evidenceLevel: 'model_inferred',
      },
      {
        code: 'min-items-exceeds-max-contains',
        path: ['optionalBranch', 'flags'],
        required: false,
        bounds: {
          allowedItemCount: 1,
          matchingItemCount: 1,
          nonMatchingItemCount: 0,
          effectiveMinItems: 2,
          minItems: 2,
          effectiveMinContains: 1,
          minContainsImplicit: true,
          maxContains: 1,
        },
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('produces identical deterministic results for reordered inventories without mutating inputs', () => {
    const beforeOrdered = deepFreeze(
      schema(
        {
          alpha: arraySchema(enumDomain(['a', 'b', 'c'], ['string', 'null']), {
            minItems: 2,
            contains: enumDomain(['a', 'b'], ['string', 'null']),
            maxContains: 1,
          }),
          beta: arraySchema(enumDomain([false, null], ['boolean', 'null']), {
            contains: enumDomain([null], 'null'),
          }),
        },
        { required: ['alpha', 'beta'] },
      ),
    );
    const afterOrdered = deepFreeze(
      schema(
        {
          alpha: arraySchema(enumDomain(['a', 'b'], ['string', 'null']), {
            minItems: 2,
            contains: enumDomain(['a', 'b'], ['string', 'null']),
            maxContains: 1,
          }),
          beta: arraySchema(enumDomain([false], 'boolean'), {
            contains: enumDomain([null], 'null'),
          }),
        },
        { required: ['alpha', 'beta'] },
      ),
    );

    const beforeReordered = deepFreeze(
      schema(
        {
          beta: arraySchema(enumDomain([null, false], ['null', 'boolean']), {
            contains: enumDomain([null], 'null'),
          }),
          alpha: arraySchema(enumDomain(['c', 'b', 'a'], ['null', 'string']), {
            minItems: 2,
            contains: enumDomain(['b', 'a'], ['null', 'string']),
            maxContains: 1,
          }),
        },
        { required: ['beta', 'alpha'] },
      ),
    );
    const afterReordered = deepFreeze(
      schema(
        {
          beta: arraySchema(enumDomain([false], 'boolean'), {
            contains: enumDomain([null], 'null'),
          }),
          alpha: arraySchema(enumDomain(['b', 'a'], ['null', 'string']), {
            minItems: 2,
            contains: enumDomain(['b', 'a'], ['null', 'string']),
            maxContains: 1,
          }),
        },
        { required: ['beta', 'alpha'] },
      ),
    );

    const first = compareModelArrayContainsItemFit(beforeOrdered, afterOrdered);
    const second = compareModelArrayContainsItemFit(beforeReordered, afterReordered);

    expect(first).toEqual(second);
    expect(first.status).toBe('complete');
    expect(first.diagnostics.map((d) => ('path' in d ? [d.path, d.code] : [d.code]))).toEqual([
      [['alpha'], 'min-items-exceeds-max-contains'],
      [['beta'], 'no-matching-items'],
    ]);
  });

  it('returns inconclusive for unsupported composition, tuples, uniqueness, dialects, and shape changes', () => {
    const baseline = schema({
      values: arraySchema(enumDomain(['a', 'b'], 'string'), {
        contains: enumDomain(['a'], 'string'),
      }),
    });

    const unsupportedCandidates = [
      // Unsupported compositions and references
      schema({ values: { anyOf: [arraySchema(enumDomain(['a'], 'string'))] } }),
      schema({ values: { oneOf: [arraySchema(enumDomain(['a'], 'string'))] } }),
      schema({ values: { allOf: [arraySchema(enumDomain(['a'], 'string'))] } }),
      schema({ values: { not: arraySchema(enumDomain(['a'], 'string')) } }),
      schema({ values: arraySchema({ anyOf: [enumDomain(['a'], 'string')] }) }),
      schema({
        values: arraySchema(enumDomain(['a'], 'string'), {
          contains: { $ref: '#/$defs/Item' },
        }),
      }),
      { allOf: [baseline] },
      // Tuple and uniqueness constructs kept separate
      schema({
        values: {
          type: 'array',
          prefixItems: [enumDomain(['a'], 'string')],
          contains: enumDomain(['a'], 'string'),
        },
      }),
      schema({
        values: {
          type: 'array',
          items: [enumDomain(['a'], 'string')],
          contains: enumDomain(['a'], 'string'),
        },
      }),
      schema({
        values: arraySchema(enumDomain(['a', 'b'], 'string'), {
          uniqueItems: true,
          contains: enumDomain(['a'], 'string'),
        }),
      }),
      // Non-enum infinite domains or unsupported keywords
      schema({
        values: arraySchema({ type: 'string' }, { contains: enumDomain(['a'], 'string') }),
      }),
      schema({
        values: arraySchema(enumDomain(['a'], 'string'), { contains: { type: 'string' } }),
      }),
      schema({
        values: arraySchema(enumDomain(['a'], 'string'), {
          contains: { type: 'string', const: 'a' },
        }),
      }),
      schema({ values: arraySchema(enumDomain(['a'], 'string'), { unevaluatedItems: false }) }),
      // Shape mismatch on retained path
      schema({ values: { type: 'string' } }),
      // Unsupported or mismatched dialects
      schema(
        {
          values: arraySchema(enumDomain(['a'], 'string'), {
            contains: enumDomain(['a'], 'string'),
          }),
        },
        { dialect: DRAFT_07 },
      ),
      schema(
        {
          values: arraySchema(enumDomain(['a'], 'string'), {
            contains: enumDomain(['a'], 'string'),
          }),
        },
        { dialect: DRAFT_2020_12 },
      ),
    ];

    for (const candidate of unsupportedCandidates) {
      expect(compareModelArrayContainsItemFit(baseline, candidate)).toEqual({
        validatorVersion: MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
      expect(compareModelArrayContainsItemFit(candidate, baseline)).toEqual({
        validatorVersion: MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('returns inconclusive for malformed data, invalid limits, duplicate enums, and hostile inputs', () => {
    const valid = schema({
      tags: arraySchema(enumDomain(['a', 'b'], 'string'), {
        contains: enumDomain(['a'], 'string'),
      }),
    });

    const cycle: Record<string, unknown> = { type: 'object', properties: {} };
    (cycle.properties as Record<string, unknown>).self = cycle;

    const withGetter = schema({});
    Object.defineProperty(withGetter.properties, 'tags', {
      enumerable: true,
      get() {
        throw new Error('getter must not run');
      },
    });

    const sparseEnum: unknown[] = ['a'];
    sparseEnum.length = 2;

    const malformedInputs: unknown[] = [
      null,
      'not-a-schema',
      42,
      [],
      cycle,
      withGetter,
      schema({ tags: arraySchema({ type: 'string', enum: sparseEnum }) }),
      schema({ tags: arraySchema(enumDomain([], 'string')) }),
      schema({ tags: arraySchema(enumDomain(['a', 'a'], 'string')) }),
      schema({ tags: arraySchema(enumDomain([1, 1.0], 'number')) }),
      schema({ tags: arraySchema(enumDomain([0, -0], 'number')) }),
      schema({ tags: arraySchema(enumDomain([Number.NaN], 'number')) }),
      schema({ tags: arraySchema(enumDomain([Number.POSITIVE_INFINITY], 'number')) }),
      schema({ tags: arraySchema(enumDomain([{}], 'string')) }),
      schema({ tags: arraySchema(enumDomain(['a'], ['string', 'string'])) }),
      schema({ tags: arraySchema(enumDomain(['a'], [])) }),
      schema({ tags: arraySchema(enumDomain(['a'], 'string'), { minItems: -1 }) }),
      schema({ tags: arraySchema(enumDomain(['a'], 'string'), { maxItems: 1.5 }) }),
      schema({ tags: arraySchema(enumDomain(['a'], 'string'), { minItems: '1' }) }),
      schema({ tags: arraySchema(enumDomain(['a'], 'string'), { minItems: 3, maxItems: 2 }) }),
      schema({
        tags: arraySchema(enumDomain(['a'], 'string'), {
          contains: enumDomain(['a'], 'string'),
          minContains: 3,
          maxContains: 2,
        }),
      }),
      schema({
        tags: arraySchema(enumDomain(['a'], 'string'), {
          contains: enumDomain(['a'], 'string'),
          maxContains: 0,
        }),
      }),
      schema({ tags: arraySchema(enumDomain(['a'], 'string'), { uniqueItems: 'false' }) }),
      schema({ tags: arraySchema(enumDomain(['a'], 'string')) }, { required: ['missing'] }),
      schema({ tags: arraySchema(enumDomain(['a'], 'string')) }, { required: ['tags', 'tags'] }),
      schema({ 'bad name with space': arraySchema(enumDomain(['a'], 'string')) }),
      { type: 'object', properties: { tags: { type: 'array' } } },
    ];

    for (const malformed of malformedInputs) {
      expect(compareModelArrayContainsItemFit(valid, malformed)).toEqual({
        validatorVersion: MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
        status: 'inconclusive',
        evidenceLevel: 'model_inferred',
        diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
      });
    }
  });

  it('enforces input and output bounds at exact thresholds', () => {
    const valid = schema({
      tags: arraySchema(enumDomain(['a'], 'string'), {
        contains: enumDomain(['a'], 'string'),
      }),
    });

    // Oversized string
    const longString = 'x'.repeat(MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxStringLength + 1);
    expect(
      compareModelArrayContainsItemFit(
        valid,
        schema({ tags: arraySchema(enumDomain([longString], 'string')) }),
      ).status,
    ).toBe('inconclusive');

    // Oversized enum
    const oversizedEnum = Array.from(
      { length: MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxEnumValues + 1 },
      (_, i) => `v${i}`,
    );
    expect(
      compareModelArrayContainsItemFit(
        valid,
        schema({ tags: arraySchema(enumDomain(oversizedEnum, 'string')) }),
      ).status,
    ).toBe('inconclusive');

    // Oversized object width
    const oversizedWidth = schema(
      Object.fromEntries(
        Array.from({ length: MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxWidth + 1 }, (_, i) => [
          `p${i}`,
          { type: 'string' },
        ]),
      ),
    );
    expect(compareModelArrayContainsItemFit(valid, oversizedWidth).status).toBe('inconclusive');

    // Oversized depth
    let deep: Record<string, unknown> = arraySchema(enumDomain(['a'], 'string'));
    for (let i = 0; i < MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxDepth; i++) {
      deep = { type: 'object', properties: { nested: deep } };
    }
    expect(compareModelArrayContainsItemFit(valid, deep).status).toBe('inconclusive');

    // Oversized node count (within width, enum, string, and depth limits)
    const mediumEnum = Array.from({ length: 100 }, (_, i) => `v${i}`);
    const oversizedNodes = schema(
      Object.fromEntries(
        Array.from({ length: 210 }, (_, i) => [
          `n${i}`,
          arraySchema(enumDomain(mediumEnum, 'string')),
        ]),
      ),
    );
    expect(compareModelArrayContainsItemFit(valid, oversizedNodes).status).toBe('inconclusive');

    // Output diagnostic bound: exactly maxDiagnostics succeeds, maxDiagnostics + 1 is inconclusive
    const makePair = (count: number) => {
      const beforeProps: Record<string, unknown> = {};
      const afterProps: Record<string, unknown> = {};
      for (let i = 0; i < count; i++) {
        const key = `p${String(i).padStart(3, '0')}`;
        beforeProps[key] = arraySchema(enumDomain(['a'], 'string'), {
          contains: enumDomain(['a'], 'string'),
        });
        afterProps[key] = arraySchema(enumDomain(['a'], 'string'), {
          contains: enumDomain(['b'], 'string'),
        });
      }
      return [schema(beforeProps), schema(afterProps)] as const;
    };

    const [beforeAtLimit, afterAtLimit] = makePair(
      MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxDiagnostics,
    );
    const atLimitResult = compareModelArrayContainsItemFit(beforeAtLimit, afterAtLimit);
    expect(atLimitResult.status).toBe('complete');
    expect(atLimitResult.diagnostics).toHaveLength(
      MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxDiagnostics,
    );

    const [beforeOverLimit, afterOverLimit] = makePair(
      MODEL_ARRAY_CONTAINS_ITEM_FIT_LIMITS.maxDiagnostics + 1,
    );
    expect(compareModelArrayContainsItemFit(beforeOverLimit, afterOverLimit)).toEqual({
      validatorVersion: MODEL_ARRAY_CONTAINS_ITEM_FIT_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });
});
