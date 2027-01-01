import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_HEADER_EXAMPLE_RANGE_VERSION,
  compareOpenApiResponseHeaderExampleRange,
} from '../src/openapi-response-header-example-range.js';

const doc = (paths: unknown, openapi = '3.1.0') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});

const response = (headers?: Record<string, unknown>) => ({
  description: 'Response',
  ...(headers === undefined ? {} : { headers }),
});

const header = (
  schema: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): Record<string, unknown> => ({
  schema,
  ...extra,
});

const singleOpDoc = (headers: Record<string, unknown>, status = '200', openapi = '3.1.0') =>
  doc(
    {
      '/items': {
        get: {
          responses: {
            [status]: response(headers),
          },
        },
      },
    },
    openapi,
  );

const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseHeaderExampleRange(before, after);

const complete = {
  validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_RANGE_VERSION,
  status: 'complete' as const,
};

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_HEADER_EXAMPLE_RANGE_VERSION,
  status: 'inconclusive' as const,
  diagnostics: [{ code: 'inconclusive' as const }],
};

describe('offline OpenAPI response header example range', () => {
  it('flags inclusive and exclusive bound transitions without leaking values', () => {
    const before = singleOpDoc({
      'X-Retry-After': header({ type: 'integer', minimum: 0, maximum: 60 }, { example: 10 }),
      'X-Quota': header({ type: 'number', minimum: 0, maximum: 100 }, { example: 10 }),
    });
    const after = singleOpDoc({
      'X-Retry-After': header({ type: 'integer', minimum: 15, maximum: 60 }, { example: 10 }),
      'X-Quota': header({ type: 'number', exclusiveMinimum: 10, maximum: 100 }, { example: 10 }),
    });

    const result = compare(before, after);
    expect(result).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'response-header-example-out-of-range',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-quota',
          exampleSource: 'example',
          bound: 'minimum',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'response-header-example-out-of-range',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-retry-after',
          exampleSource: 'example',
          bound: 'minimum',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('10');
    expect(serialized).not.toContain('15');
    expect(serialized).not.toContain('60');
    expect(serialized).not.toContain('100');
  });

  it('handles equality at either endpoint for inclusive and exclusive bounds', () => {
    const inclusiveOk = compare(
      singleOpDoc({
        'X-Min': header({ type: 'number', minimum: 0 }, { example: 5 }),
        'X-Max': header({ type: 'number', maximum: 10 }, { example: 5 }),
      }),
      singleOpDoc({
        'X-Min': header({ type: 'number', minimum: 5 }, { example: 5 }),
        'X-Max': header({ type: 'number', maximum: 5 }, { example: 5 }),
      }),
    );
    expect(inclusiveOk).toEqual({ ...complete, diagnostics: [] });

    const exclusiveFail = compare(
      singleOpDoc({
        'X-Min': header({ type: 'number', minimum: 5 }, { example: 5 }),
        'X-Max': header({ type: 'number', maximum: 5 }, { example: 5 }),
      }),
      singleOpDoc({
        'X-Min': header({ type: 'number', exclusiveMinimum: 5 }, { example: 5 }),
        'X-Max': header({ type: 'number', exclusiveMaximum: 5 }, { example: 5 }),
      }),
    );
    expect(exclusiveFail).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'response-header-example-out-of-range',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-max',
          exampleSource: 'example',
          bound: 'maximum',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'response-header-example-out-of-range',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-min',
          exampleSource: 'example',
          bound: 'minimum',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches headers across a case-only header rename', () => {
    const before = singleOpDoc({
      'X-Rate-Limit': header({ type: 'integer', minimum: 1, maximum: 100 }, { example: 50 }),
    });
    const after = singleOpDoc({
      'x-rate-limit': header({ type: 'integer', minimum: 1, maximum: 25 }, { example: 50 }),
    });
    expect(compare(before, after)).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'response-header-example-out-of-range',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-rate-limit',
          exampleSource: 'example',
          bound: 'maximum',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('evaluates two different retained status codes independently', () => {
    const before = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Limit': header({ type: 'integer', minimum: 1, maximum: 100 }, { example: 20 }),
            }),
            '429': response({
              'X-Limit': header({ type: 'integer', minimum: 1, maximum: 100 }, { example: 80 }),
            }),
          },
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Limit': header({ type: 'integer', minimum: 1, maximum: 50 }, { example: 20 }),
            }),
            '429': response({
              'X-Limit': header({ type: 'integer', minimum: 1, maximum: 50 }, { example: 80 }),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'response-header-example-out-of-range',
          path: '/items',
          method: 'get',
          status: '429',
          header: 'x-limit',
          exampleSource: 'example',
          bound: 'maximum',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('suppresses findings for simultaneous example correction and old violations', () => {
    const beforeCorrected = singleOpDoc({
      'X-Count': header({ type: 'integer', minimum: 0, maximum: 100 }, { example: 10 }),
    });
    const afterCorrected = singleOpDoc({
      'X-Count': header({ type: 'integer', minimum: 20, maximum: 100 }, { example: 25 }),
    });
    expect(compare(beforeCorrected, afterCorrected)).toEqual({ ...complete, diagnostics: [] });

    const beforeOldViolation = singleOpDoc({
      'X-Count': header({ type: 'integer', minimum: 20, maximum: 100 }, { example: 10 }),
    });
    const afterStillViolating = singleOpDoc({
      'X-Count': header({ type: 'integer', minimum: 30, maximum: 100 }, { example: 10 }),
    });
    expect(compare(beforeOldViolation, afterStillViolating)).toEqual({
      ...complete,
      diagnostics: [],
    });
  });

  it('does not convert quoted numeric strings or non-numeric examples', () => {
    const before = singleOpDoc({
      'X-Quoted': header({ type: 'integer', minimum: 0, maximum: 100 }, { example: '5' }),
      'X-Bool': header({ type: 'number', minimum: 0, maximum: 100 }, { example: true }),
      'X-Named': header(
        { type: 'integer', minimum: 0, maximum: 100 },
        {
          examples: {
            quoted: { value: '5', summary: 'secret summary' },
            numeric: { value: 5, description: 'secret description' },
          },
        },
      ),
    });
    const after = singleOpDoc({
      'X-Quoted': header({ type: 'integer', minimum: 10, maximum: 100 }, { example: '5' }),
      'X-Bool': header({ type: 'number', minimum: 10, maximum: 100 }, { example: true }),
      'X-Named': header(
        { type: 'integer', minimum: 10, maximum: 100 },
        {
          examples: {
            quoted: { value: '5', summary: 'secret summary' },
            numeric: { value: 5, description: 'secret description' },
          },
        },
      ),
    });
    const result = compare(before, after);
    expect(result).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'response-header-example-out-of-range',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-named',
          exampleSource: 'examples',
          exampleName: 'numeric',
          bound: 'minimum',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('secret');
  });

  it('returns inconclusive for duplicate folded header names', () => {
    const dup = singleOpDoc({
      'X-Token': header({ type: 'integer', minimum: 0 }, { example: 1 }),
      'x-token': header({ type: 'integer', minimum: 0 }, { example: 1 }),
    });
    const clean = singleOpDoc({
      'X-Token': header({ type: 'integer', minimum: 5 }, { example: 1 }),
    });
    expect(compare(dup, clean)).toEqual(inconclusive);
    expect(compare(clean, dup)).toEqual(inconclusive);
  });

  it('returns inconclusive for unsupported content encodings on headers', () => {
    const withContent = singleOpDoc({
      'X-Encoded': {
        content: {
          'application/json': {
            schema: { type: 'integer', minimum: 0 },
            example: 5,
          },
        },
      },
    });
    const plain = singleOpDoc({
      'X-Encoded': header({ type: 'integer', minimum: 10 }, { example: 5 }),
    });
    expect(compare(withContent, plain)).toEqual(inconclusive);
    expect(compare(plain, withContent)).toEqual(inconclusive);
  });

  it('restricts dialect to OpenAPI 3.1.x and ignores non-retained operations and statuses', () => {
    const v30 = singleOpDoc(
      { 'X-Limit': header({ type: 'integer', minimum: 0 }, { example: 5 }) },
      '200',
      '3.0.3',
    );
    const v31 = singleOpDoc(
      { 'X-Limit': header({ type: 'integer', minimum: 10 }, { example: 5 }) },
      '200',
      '3.1.0',
    );
    expect(compare(v30, v31)).toEqual(inconclusive);
    expect(compare(v31, v30)).toEqual(inconclusive);
    expect(compare(v30, v30)).toEqual(inconclusive);

    const addedStatus = doc({
      '/items': {
        get: {
          responses: {
            '200': response({}),
            '201': response({
              'X-Limit': header({ type: 'integer', minimum: 10 }, { example: 5 }),
            }),
          },
        },
      },
    });
    const base = doc({
      '/items': {
        get: {
          responses: {
            '200': response({}),
          },
        },
      },
    });
    expect(compare(base, addedStatus)).toEqual({ ...complete, diagnostics: [] });
  });

  it('returns inconclusive for refs, composition, contradictory ranges, and empty integer domains', () => {
    const valid = singleOpDoc({
      'X-Limit': header({ type: 'integer', minimum: 0 }, { example: 5 }),
    });
    for (const unsupported of [
      singleOpDoc({ 'X-Limit': { $ref: '#/components/headers/Limit' } }),
      singleOpDoc({ 'X-Limit': header({ $ref: '#/components/schemas/Limit' }) }),
      singleOpDoc({ 'X-Limit': header({ oneOf: [{ type: 'integer' }] }) }),
      singleOpDoc({ 'X-Limit': header({ type: 'integer', minimum: 10, maximum: 5 }) }),
      singleOpDoc({
        'X-Limit': header({ type: 'integer', exclusiveMinimum: 1, exclusiveMaximum: 2 }),
      }),
    ]) {
      expect(compare(valid, unsupported)).toEqual(inconclusive);
      expect(compare(unsupported, valid)).toEqual(inconclusive);
    }
  });

  it('bounds inputs, skips external examples without resolving, and is deterministic', () => {
    const before = singleOpDoc({
      'X-B': header({ type: 'number', minimum: 0 }, { example: 1 }),
      'X-A': header(
        { type: 'number', minimum: 0 },
        {
          examples: {
            ext: { externalValue: 'https://example.invalid/example.json' },
            ref: { $ref: '#/components/examples/Five' },
            inline: { value: 2 },
          },
        },
      ),
    });
    const after = singleOpDoc({
      'X-A': header(
        { type: 'number', minimum: 5 },
        {
          examples: {
            inline: { value: 2 },
            ref: { $ref: '#/components/examples/Five' },
            ext: { externalValue: 'https://example.invalid/example.json' },
          },
        },
      ),
      'X-B': header({ type: 'number', minimum: 5 }, { example: 1 }),
    });
    const snapshot = structuredClone(after);
    const result = compare(before, after);
    expect(after).toEqual(snapshot);
    expect(result).toEqual({
      ...complete,
      diagnostics: [
        {
          code: 'response-header-example-out-of-range',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-a',
          exampleSource: 'examples',
          exampleName: 'inline',
          bound: 'minimum',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'response-header-example-out-of-range',
          path: '/items',
          method: 'get',
          status: '200',
          header: 'x-b',
          exampleSource: 'example',
          bound: 'minimum',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(() => compare({ ...before, ignored: 'x'.repeat(513) }, after)).toThrow(
      'invalid or oversized input',
    );
  });
});
