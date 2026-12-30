import { describe, expect, it } from 'vitest';
import { compareOutputSchemas, OUTPUT_SCHEMA_DELTA_VERSION } from '../src/output-schema-delta.js';

const objectSchema = (properties: Record<string, unknown>, required?: readonly string[]) =>
  required === undefined
    ? { type: 'object', properties }
    : { type: 'object', properties, required };

describe('ModelGuard output schema delta', () => {
  it('detects removed required properties, required fields becoming optional, and changed primitive types', () => {
    const before = objectSchema(
      {
        id: { type: 'string' },
        score: { type: 'number' },
        count: { type: 'integer' },
        ok: { type: 'boolean' },
      },
      ['id', 'score', 'count'],
    );
    const after = objectSchema(
      {
        score: { type: 'string' },
        count: { type: 'number' },
        ok: { type: 'null' },
      },
      ['score'],
    );

    const result = compareOutputSchemas(before, after);
    expect(OUTPUT_SCHEMA_DELTA_VERSION).toBe('1.0.0');
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'required-became-optional',
          property: 'count',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'changed-primitive-type',
          property: 'count',
          beforeType: 'integer',
          afterType: 'number',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'removed-required-property',
          property: 'id',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'changed-primitive-type',
          property: 'ok',
          beforeType: 'boolean',
          afterType: 'null',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'changed-primitive-type',
          property: 'score',
          beforeType: 'number',
          afterType: 'string',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('preserves exact property names including case and punctuation', () => {
    const before = objectSchema(
      {
        UserId: { type: 'string' },
        user_id: { type: 'string' },
        'trace.id': { type: 'string' },
        'a:b-c': { type: 'boolean' },
      },
      ['UserId', 'user_id', 'trace.id', 'a:b-c'],
    );
    const after = objectSchema(
      {
        userid: { type: 'string' },
        user_id: { type: 'string' },
        'trace.id': { type: 'integer' },
      },
      ['userid', 'user_id', 'trace.id'],
    );

    expect(compareOutputSchemas(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [
        {
          code: 'removed-required-property',
          property: 'UserId',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'removed-required-property',
          property: 'a:b-c',
          evidenceLevel: 'model_inferred',
        },
        {
          code: 'changed-primitive-type',
          property: 'trace.id',
          beforeType: 'string',
          afterType: 'integer',
          evidenceLevel: 'model_inferred',
        },
      ],
    });
  });

  it('allows additive optional fields without diagnostics', () => {
    const before = objectSchema({ summary: { type: 'string' } }, ['summary']);
    const after = objectSchema(
      {
        summary: { type: 'string' },
        confidence: { type: 'number' },
        notes: { type: 'string' },
      },
      ['summary'],
    );

    expect(compareOutputSchemas(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('reports no diagnostics for a corrected contract that restores required fields and types', () => {
    const before = objectSchema(
      {
        summary: { type: 'string' },
        confidence: { type: 'number' },
        flagged: { type: 'boolean' },
      },
      ['summary'],
    );
    const after = objectSchema(
      {
        summary: { type: 'string' },
        confidence: { type: 'number' },
        flagged: { type: 'boolean' },
      },
      ['summary', 'confidence', 'flagged'],
    );

    expect(compareOutputSchemas(before, after)).toEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: [],
    });
  });

  it('produces identical deterministic ordering when properties and required arrays are reordered', () => {
    const beforeA = objectSchema(
      {
        zeta: { type: 'string' },
        alpha: { type: 'boolean' },
        middle: { type: 'integer' },
      },
      ['zeta', 'alpha', 'middle'],
    );
    const beforeB = objectSchema(
      {
        middle: { type: 'integer' },
        zeta: { type: 'string' },
        alpha: { type: 'boolean' },
      },
      ['middle', 'zeta', 'alpha'],
    );
    const after = objectSchema(
      {
        alpha: { type: 'string' },
      },
      [],
    );

    const snapshotA = structuredClone(beforeA);
    const snapshotAfter = structuredClone(after);
    const first = compareOutputSchemas(beforeA, after);
    const second = compareOutputSchemas(beforeB, after);

    expect(first).toEqual(second);
    expect(
      first.diagnostics.map((d) => ('property' in d ? `${d.property}:${d.code}` : d.code)),
    ).toEqual([
      'alpha:required-became-optional',
      'alpha:changed-primitive-type',
      'middle:removed-required-property',
      'zeta:removed-required-property',
    ]);
    expect(beforeA).toEqual(snapshotA);
    expect(after).toEqual(snapshotAfter);
  });

  it('treats unresolved references, unsupported composition, nested/unsupported shapes, and incomplete inputs as inconclusive', () => {
    const valid = objectSchema({ id: { type: 'string' } }, ['id']);
    const inconclusiveCases: unknown[] = [
      // Unresolved references
      { $ref: '#/$defs/Output' },
      objectSchema({ id: { $ref: '#/$defs/Id' } }, ['id']),
      // Unsupported composition
      { allOf: [valid] },
      { anyOf: [valid] },
      { oneOf: [valid] },
      { not: valid },
      objectSchema({ id: { oneOf: [{ type: 'string' }, { type: 'null' }] } }, ['id']),
      // Unsupported shapes and extra keywords
      { type: 'array', items: { type: 'string' } },
      { type: 'string' },
      { type: 'object', properties: { id: { type: 'string' } }, additionalProperties: false },
      { type: 'object', properties: { id: { type: 'string' } }, title: 'Output' },
      objectSchema({ id: { type: 'object' } }, ['id']),
      objectSchema({ id: { type: 'array' } }, ['id']),
      objectSchema({ id: { type: ['string', 'null'] } }, ['id']),
      objectSchema({ id: { type: 'string', enum: ['a', 'b'] } }, ['id']),
      objectSchema({ id: { type: 'string', format: 'uuid' } }, ['id']),
      objectSchema({ id: { type: 'string', description: 'secret note' } }, ['id']),
      // Incomplete or inconsistent schemas
      {},
      { type: 'object' },
      { properties: { id: { type: 'string' } } },
      objectSchema({ id: { type: 'string' } }, ['id', 'missing']),
      objectSchema({ id: { type: 'string' } }, ['id', 'id']),
      objectSchema({ id: {} }, ['id']),
      // Bounded malformed JSON values
      null,
      42,
      'schema',
      [],
      { type: 'object', properties: [] },
      { type: 'object', properties: { id: { type: 'string' } }, required: 'id' },
      { type: 'object', properties: { id: { type: 'string' } }, required: [123] },
      { type: 'object', properties: { '': { type: 'string' } } },
      { type: 'object', properties: { 'bad name': { type: 'string' } } },
      { type: 'object', properties: { 'bad/name': { type: 'string' } } },
    ];

    const expected = {
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
    };

    for (const candidate of inconclusiveCases) {
      expect(compareOutputSchemas(valid, candidate)).toEqual(expected);
      expect(compareOutputSchemas(candidate, valid)).toEqual(expected);
    }
  });

  it('never echoes unsupported data or non-identifier text into diagnostics', () => {
    const valid = objectSchema({ id: { type: 'string' } }, ['id']);
    const leaky = {
      type: 'object',
      properties: { id: { type: 'string', description: 'sensitive prompt leak' } },
      required: ['id'],
      extra: 'secret value',
    };

    const output = JSON.stringify(compareOutputSchemas(valid, leaky));
    expect(output).not.toContain('sensitive prompt leak');
    expect(output).not.toContain('secret value');
  });

  it('rejects cyclic, non-JSON, sparse, and oversized inputs with a fixed error', () => {
    const valid = objectSchema({ id: { type: 'string' } }, ['id']);

    const cyclic: Record<string, unknown> = { type: 'object' };
    cyclic.properties = cyclic;
    expect(() => compareOutputSchemas(cyclic, valid)).toThrow('invalid or oversized input');

    const sparse: unknown[] = [];
    sparse.length = 2;
    expect(() =>
      compareOutputSchemas({ type: 'object', properties: {}, required: sparse }, valid),
    ).toThrow('invalid or oversized input');

    const wide = Object.fromEntries(
      Array.from({ length: 1001 }, (_, index) => [`p${index}`, { type: 'string' }]),
    );
    expect(() => compareOutputSchemas(objectSchema(wide), valid)).toThrow(
      'invalid or oversized input',
    );

    const longString = 'a'.repeat(513);
    expect(() =>
      compareOutputSchemas(
        { type: 'object', properties: { [longString]: { type: 'string' } } },
        valid,
      ),
    ).toThrow('invalid or oversized input');

    expect(() => compareOutputSchemas(undefined, valid)).toThrow('invalid or oversized input');
    expect(() => compareOutputSchemas(Number.NaN, valid)).toThrow('invalid or oversized input');
    expect(() => compareOutputSchemas(() => null, valid)).toThrow('invalid or oversized input');
    expect(() => compareOutputSchemas(new Date(), valid)).toThrow('invalid or oversized input');

    const getter = Object.defineProperty({ type: 'object' }, 'properties', {
      enumerable: true,
      get: () => ({ id: { type: 'string' } }),
    });
    const symbol = { ...valid, [Symbol('hidden')]: true };
    const hidden = Object.defineProperty(objectSchema({ id: { type: 'string' } }), 'required', {
      value: ['id'],
    });
    const arrayWithExtra = Object.assign(['id'], { extra: true });
    const arrayWithGetter = Object.defineProperty(['id'], '0', { get: () => 'id' });
    for (const candidate of [
      getter,
      symbol,
      hidden,
      objectSchema({}, arrayWithExtra),
      objectSchema({}, arrayWithGetter),
    ]) {
      expect(() => compareOutputSchemas(candidate, valid)).toThrow('invalid or oversized input');
      expect(() => compareOutputSchemas(valid, candidate)).toThrow('invalid or oversized input');
    }

    // Deeply nested graph beyond depth limit
    let deep: Record<string, unknown> = { type: 'string' };
    for (let i = 0; i < 15; i++) deep = { nested: deep };
    expect(() => compareOutputSchemas(deep, valid)).toThrow('invalid or oversized input');
  });
});
