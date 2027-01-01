import { describe, expect, it } from 'vitest';
import {
  MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
  compareModelRequiredKeyPatternFit,
} from '../src/model-required-key-pattern-fit.js';

const leaf = (type = 'string') => ({ type });

const objectSchema = (options: {
  properties?: Record<string, unknown>;
  patternProperties?: Record<string, unknown>;
  required?: readonly string[];
  additionalProperties?: unknown;
}) => ({
  type: 'object',
  ...(options.properties === undefined ? {} : { properties: options.properties }),
  ...(options.patternProperties === undefined
    ? {}
    : { patternProperties: options.patternProperties }),
  ...(options.required === undefined ? {} : { required: options.required }),
  ...(options.additionalProperties === undefined
    ? {}
    : { additionalProperties: options.additionalProperties }),
});

describe('ModelGuard required-key pattern fit', () => {
  it('allows a deleted explicit property when still covered by a prefix pattern', () => {
    const before = objectSchema({
      properties: { meta_owner: leaf() },
      patternProperties: { '^meta_': leaf() },
      required: ['meta_owner'],
      additionalProperties: false,
    });
    const after = objectSchema({
      properties: {},
      patternProperties: { '^meta_': leaf() },
      required: ['meta_owner'],
      additionalProperties: false,
    });

    expect(compareModelRequiredKeyPatternFit(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('reports a newly impossible required key when a prefix pattern is tightened', () => {
    const before = objectSchema({
      properties: {},
      patternProperties: { '^meta_': leaf() },
      required: ['meta_owner'],
      additionalProperties: false,
    });
    const after = objectSchema({
      properties: {},
      patternProperties: { '^meta_v2_': leaf() },
      required: ['meta_owner'],
      additionalProperties: false,
    });

    expect(compareModelRequiredKeyPatternFit(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-impossible-required-key',
          path: [],
          key: 'meta_owner',
          reason: 'uncovered-required-key',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('reports a newly impossible required key when an explicit property is deleted without pattern coverage', () => {
    const before = objectSchema({
      properties: { id: leaf() },
      required: ['id'],
      additionalProperties: false,
    });
    const after = objectSchema({
      properties: {},
      required: ['id'],
      additionalProperties: false,
    });

    expect(compareModelRequiredKeyPatternFit(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-key',
        path: [],
        key: 'id',
        reason: 'uncovered-required-key',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('supports escaped literal punctuation in anchored literal and prefix patterns', () => {
    const before = objectSchema({
      properties: {
        'x.id': leaf(),
        'a+b': leaf(),
        cost$usd: leaf(),
        'tag[0]': leaf(),
      },
      patternProperties: {
        '^x\\.id$': leaf(),
        '^a\\+': leaf(),
        '^cost\\$usd$': leaf(),
        '^tag\\[0\\]$': leaf(),
      },
      required: ['x.id', 'a+b', 'cost$usd', 'tag[0]'],
      additionalProperties: false,
    });
    const after = objectSchema({
      properties: {},
      patternProperties: {
        '^x\\.id$': leaf(),
        '^a\\+': leaf(),
        '^cost\\$usd$': leaf(),
        '^tag\\[0\\]$': leaf(),
      },
      required: ['x.id', 'a+b', 'cost$usd', 'tag[0]'],
      additionalProperties: false,
    });

    expect(compareModelRequiredKeyPatternFit(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('does not treat an escaped dot as a wildcard', () => {
    const before = objectSchema({
      properties: { x_id: leaf() },
      patternProperties: { '^x\\.id$': leaf() },
      required: ['x_id'],
      additionalProperties: false,
    });
    const after = objectSchema({
      properties: {},
      patternProperties: { '^x\\.id$': leaf() },
      required: ['x_id'],
      additionalProperties: false,
    });

    expect(compareModelRequiredKeyPatternFit(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-key',
        path: [],
        key: 'x_id',
        reason: 'uncovered-required-key',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('handles nested objects with sorted segment paths and distinguishes dotted names', () => {
    const before = objectSchema({
      properties: {
        'metrics.latency': objectSchema({
          properties: { p99: leaf('number') },
          required: ['p99'],
          additionalProperties: false,
        }),
        metrics: objectSchema({
          properties: {
            latency: objectSchema({
              properties: { p95: leaf('number'), p50: leaf('number') },
              required: ['p95', 'p50'],
              additionalProperties: false,
            }),
          },
        }),
      },
    });
    const after = objectSchema({
      properties: {
        'metrics.latency': objectSchema({
          properties: {},
          required: ['p99'],
          additionalProperties: false,
        }),
        metrics: objectSchema({
          properties: {
            latency: objectSchema({
              properties: {},
              required: ['p95', 'p50'],
              additionalProperties: false,
            }),
          },
        }),
      },
    });

    expect(compareModelRequiredKeyPatternFit(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'newly-impossible-required-key',
          path: ['metrics', 'latency'],
          key: 'p50',
          reason: 'uncovered-required-key',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'newly-impossible-required-key',
          path: ['metrics', 'latency'],
          key: 'p95',
          reason: 'uncovered-required-key',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'newly-impossible-required-key',
          path: ['metrics.latency'],
          key: 'p99',
          reason: 'uncovered-required-key',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('allows uncovered required keys on open objects when no false schema forbids them', () => {
    const before = objectSchema({
      properties: { note: leaf() },
      required: ['note'],
    });
    const afterOmitted = objectSchema({
      properties: {},
      required: ['note'],
    });
    const afterTrue = objectSchema({
      properties: {},
      required: ['note'],
      additionalProperties: true,
    });

    expect(compareModelRequiredKeyPatternFit(before, afterOmitted)).toEqual({
      validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
    expect(compareModelRequiredKeyPatternFit(before, afterTrue)).toEqual({
      validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('accounts for explicit false property schemas even on open objects or with matching patterns', () => {
    const before = objectSchema({
      properties: {
        secret: objectSchema({}),
      },
      patternProperties: { '^sec': leaf() },
      required: ['secret'],
    });
    const after = objectSchema({
      properties: {
        secret: false,
      },
      patternProperties: { '^sec': leaf() },
      required: ['secret'],
    });

    expect(compareModelRequiredKeyPatternFit(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-key',
        path: [],
        key: 'secret',
        reason: 'explicit-false-property',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('accounts for explicit false patternProperties even when the key has an explicit property or object is open', () => {
    const before = objectSchema({
      properties: { internal_token: leaf() },
      required: ['internal_token'],
    });
    const after = objectSchema({
      properties: { internal_token: leaf() },
      patternProperties: { '^internal_': false },
      required: ['internal_token'],
    });

    expect(compareModelRequiredKeyPatternFit(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-key',
        path: [],
        key: 'internal_token',
        reason: 'explicit-false-pattern',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it('ignores unchanged conflicts that were already impossible before', () => {
    const unchanged = objectSchema({
      properties: {},
      patternProperties: { '^v2_': leaf() },
      required: ['v1_id'],
      additionalProperties: false,
    });

    expect(compareModelRequiredKeyPatternFit(unchanged, unchanged)).toEqual({
      validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });

    const unchangedFalse = objectSchema({
      properties: { blocked: false },
      required: ['blocked'],
    });
    expect(compareModelRequiredKeyPatternFit(unchangedFalse, unchangedFalse).diagnostics).toEqual(
      [],
    );
  });

  it('returns inconclusive when an ambiguous pattern could cover a required key in a closed object', () => {
    const before = objectSchema({
      properties: { item_1: leaf() },
      required: ['item_1'],
      additionalProperties: false,
    });
    const after = objectSchema({
      properties: {},
      patternProperties: { '^item_[0-9]+$': leaf() },
      required: ['item_1'],
      additionalProperties: false,
    });

    expect(compareModelRequiredKeyPatternFit(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });

  it('returns inconclusive when an ambiguous false pattern could reject a required key', () => {
    const before = objectSchema({
      properties: { item_1: leaf() },
      required: ['item_1'],
    });
    const after = objectSchema({
      properties: { item_1: leaf() },
      patternProperties: { '^item_.*$': false },
      required: ['item_1'],
    });

    expect(compareModelRequiredKeyPatternFit(before, after).status).toBe('inconclusive');
  });

  it('completes when an ambiguous non-false pattern cannot affect a key already covered by properties or known prefix', () => {
    const before = objectSchema({
      properties: { meta_owner: leaf() },
      required: ['meta_owner'],
      additionalProperties: false,
    });
    const after = objectSchema({
      properties: {},
      patternProperties: {
        '^meta_': leaf(),
        '^(other|alt)$': leaf(),
      },
      required: ['meta_owner'],
      additionalProperties: false,
    });

    expect(compareModelRequiredKeyPatternFit(before, after)).toEqual({
      validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('returns inconclusive when a required key is newly impossible after and was inconclusive before', () => {
    const before = objectSchema({
      properties: {},
      patternProperties: { '^item_.*$': leaf() },
      required: ['item_1'],
      additionalProperties: false,
    });
    const after = objectSchema({
      properties: {},
      required: ['item_1'],
      additionalProperties: false,
    });

    expect(compareModelRequiredKeyPatternFit(before, after).status).toBe('inconclusive');
  });

  it('does not confuse literal dollar or caret escapes with anchors and rejects unescaped interior anchors', () => {
    const before = objectSchema({
      properties: { a$b: leaf(), 'c^d': leaf() },
      patternProperties: { '^a\\$b$': leaf(), '^c\\^d$': leaf() },
      required: ['a$b', 'c^d'],
      additionalProperties: false,
    });
    const after = objectSchema({
      properties: {},
      patternProperties: { '^a\\$b$': leaf(), '^c\\^d$': leaf() },
      required: ['a$b', 'c^d'],
      additionalProperties: false,
    });
    expect(compareModelRequiredKeyPatternFit(before, after).diagnostics).toEqual([]);

    const ambiguousInterior = objectSchema({
      properties: {},
      patternProperties: { '^a$b': leaf() },
      required: ['a'],
      additionalProperties: false,
    });
    expect(compareModelRequiredKeyPatternFit(before, ambiguousInterior).status).toBe(
      'inconclusive',
    );
  });

  it('handles newly added required keys that are impossible in after', () => {
    const before = objectSchema({
      properties: {},
      required: [],
      additionalProperties: false,
    });
    const after = objectSchema({
      properties: {},
      required: ['missing'],
      additionalProperties: false,
    });

    expect(compareModelRequiredKeyPatternFit(before, after).diagnostics).toEqual([
      {
        code: 'newly-impossible-required-key',
        path: [],
        key: 'missing',
        reason: 'uncovered-required-key',
        evidenceLevel: 'model_inferred',
      },
    ]);
  });

  it.each([
    [
      'unanchored pattern',
      objectSchema({
        patternProperties: { meta_: leaf() },
        required: ['meta_a'],
        additionalProperties: false,
      }),
    ],
    [
      'trailing escape',
      objectSchema({
        patternProperties: { '^meta_\\': leaf() },
        required: ['meta_a'],
        additionalProperties: false,
      }),
    ],
    [
      'character class escape',
      objectSchema({
        patternProperties: { '^\\d': leaf() },
        required: ['1'],
        additionalProperties: false,
      }),
    ],
    ['schema-valued additionalProperties', objectSchema({ additionalProperties: leaf() })],
    ['$ref keyword', { type: 'object', $ref: '#/$defs/x' }],
    ['composition keyword', { type: 'object', anyOf: [] }],
  ])('returns inconclusive for %s', (_label, schema) => {
    const baseline = objectSchema({ properties: { meta_a: leaf(), '1': leaf() } });
    expect(compareModelRequiredKeyPatternFit(baseline, schema).status).toBe('inconclusive');
  });

  it('returns inconclusive when a schema exceeds the traversal depth limit', () => {
    let schema: unknown = objectSchema({});
    for (let index = 0; index < 13; index++)
      schema = objectSchema({ properties: { child: schema } });
    expect(compareModelRequiredKeyPatternFit(schema, schema)).toEqual({
      validatorVersion: MODEL_REQUIRED_KEY_PATTERN_FIT_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    });
  });
});
