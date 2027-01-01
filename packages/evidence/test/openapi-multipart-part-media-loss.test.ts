import { describe, expect, it } from 'vitest';
import {
  OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
  compareOpenApiMultipartPartMediaLoss,
} from '../src/openapi-multipart-part-media-loss.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({ openapi, paths });
const multipartMedia = (
  encoding?: Record<string, unknown>,
  properties?: Record<string, unknown>,
  extra?: Record<string, unknown>,
) => ({
  ...(properties !== undefined ? { schema: { type: 'object', properties } } : {}),
  ...(encoding !== undefined ? { encoding } : {}),
  ...extra,
});
const multipartBody = (
  encoding?: Record<string, unknown>,
  properties?: Record<string, unknown>,
  extra?: Record<string, unknown>,
  mediaName = 'multipart/form-data',
) => ({
  content: { [mediaName]: multipartMedia(encoding, properties, extra) },
});
const operation = (
  encoding?: Record<string, unknown>,
  properties?: Record<string, unknown>,
  extra?: Record<string, unknown>,
) => ({
  requestBody: multipartBody(encoding, properties, extra),
});
const binaryProp = () => ({ type: 'string', format: 'binary' });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiMultipartPartMediaLoss(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI multipart part media loss', () => {
  it('detects loss of an individual alternative in a narrowed two-type list', () => {
    const before = doc({
      '/upload': {
        post: operation(
          { photo: { contentType: 'image/png, image/jpeg' } },
          { photo: binaryProp(), caption: { type: 'string' } },
        ),
      },
    });
    const after = doc({
      '/upload': {
        post: operation(
          { photo: { contentType: 'IMAGE/PNG' } },
          { photo: binaryProp(), caption: { type: 'string' } },
        ),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-multipart-part-media-type',
          path: '/upload',
          method: 'post',
          property: 'photo',
          mediaType: 'image/jpeg',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('normalizes type and subtype case and ignores list ordering and added alternatives', () => {
    const before = doc(
      {
        '/upload': {
          post: operation(
            { photo: { contentType: 'Image/PNG, image/JPEG' } },
            { photo: binaryProp() },
          ),
        },
      },
      '3.1.0',
    );
    const after = doc(
      {
        '/upload': {
          post: operation(
            { photo: { contentType: ' image/jpeg , IMAGE/PNG , image/webp ' } },
            { photo: binaryProp() },
          ),
        },
      },
      '3.1.0',
    );
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('deduplicates repeated tokens without false loss or duplicate findings', () => {
    const deduplicatedOnly = compare(
      doc({
        '/upload': {
          post: operation(
            { photo: { contentType: 'image/png, IMAGE/PNG, image/jpeg' } },
            { photo: binaryProp() },
          ),
        },
      }),
      doc({
        '/upload': {
          post: operation(
            { photo: { contentType: 'image/jpeg, image/png' } },
            { photo: binaryProp() },
          ),
        },
      }),
    );
    expect(deduplicatedOnly).toEqual({
      validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const repeatedRemoved = compare(
      doc({
        '/upload': {
          post: operation(
            { photo: { contentType: 'image/png, image/jpeg, IMAGE/JPEG' } },
            { photo: binaryProp() },
          ),
        },
      }),
      doc({
        '/upload': {
          post: operation(
            { photo: { contentType: 'image/png, IMAGE/PNG' } },
            { photo: binaryProp() },
          ),
        },
      }),
    );
    expect(repeatedRemoved).toEqual({
      validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-multipart-part-media-type',
          path: '/upload',
          method: 'post',
          property: 'photo',
          mediaType: 'image/jpeg',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches by operation and property even when another part still accepts the same type', () => {
    const before = doc({
      '/upload': {
        post: operation(
          {
            avatar: { contentType: 'image/png, image/jpeg' },
            thumbnail: { contentType: 'image/jpeg, image/webp' },
          },
          { avatar: binaryProp(), thumbnail: binaryProp() },
        ),
        put: operation(
          {
            avatar: { contentType: 'image/png, image/jpeg' },
          },
          { avatar: binaryProp() },
        ),
      },
      '/other': {
        post: operation(
          {
            avatar: { contentType: 'application/pdf, text/plain' },
          },
          { avatar: binaryProp() },
        ),
      },
    });
    const after = doc({
      '/upload': {
        post: operation(
          {
            avatar: { contentType: 'image/png' },
            thumbnail: { contentType: 'image/jpeg, image/webp' },
          },
          { avatar: binaryProp(), thumbnail: binaryProp() },
        ),
        put: operation(
          {
            avatar: { contentType: 'image/png, image/jpeg' },
          },
          { avatar: binaryProp() },
        ),
      },
      '/other': {
        post: operation(
          {
            avatar: { contentType: 'application/pdf' },
          },
          { avatar: binaryProp() },
        ),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-multipart-part-media-type',
          path: '/other',
          method: 'post',
          property: 'avatar',
          mediaType: 'text/plain',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-multipart-part-media-type',
          path: '/upload',
          method: 'post',
          property: 'avatar',
          mediaType: 'image/jpeg',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not match operations by operationId or match property names across case changes', () => {
    const before = doc({
      '/a': {
        post: {
          operationId: 'uploadFile',
          requestBody: multipartBody({ photo: { contentType: 'image/png, image/jpeg' } }),
        },
      },
      '/b': {
        post: operation({ photo: { contentType: 'image/png, image/jpeg' } }),
      },
    });
    const after = doc({
      '/a-moved': {
        post: {
          operationId: 'uploadFile',
          requestBody: multipartBody({ photo: { contentType: 'image/png' } }),
        },
      },
      '/b': {
        post: operation({ Photo: { contentType: 'image/png' } }),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports no loss when encoding, property encoding, or contentType is missing', () => {
    const withExplicit = doc({
      '/upload': {
        post: operation(
          { photo: { contentType: 'image/png, image/jpeg' } },
          { photo: binaryProp(), note: { type: 'string' } },
        ),
      },
    });
    const missingWholeEncoding = doc({
      '/upload': {
        post: operation(undefined, { photo: binaryProp(), note: { type: 'string' } }),
      },
    });
    const emptyEncoding = doc({
      '/upload': {
        post: operation({}, { photo: binaryProp(), note: { type: 'string' } }),
      },
    });
    const missingPropertyEncoding = doc({
      '/upload': {
        post: operation(
          { note: { contentType: 'text/plain' } },
          { photo: binaryProp(), note: { type: 'string' } },
        ),
      },
    });
    const missingContentType = doc({
      '/upload': {
        post: operation({ photo: {} }, { photo: binaryProp(), note: { type: 'string' } }),
      },
    });

    for (const candidate of [
      missingWholeEncoding,
      emptyEncoding,
      missingPropertyEncoding,
      missingContentType,
    ]) {
      expect(compare(withExplicit, candidate)).toEqual({
        validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
        status: 'complete',
        diagnostics: [],
      });
      expect(compare(candidate, withExplicit)).toEqual({
        validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
        status: 'complete',
        diagnostics: [],
      });
    }
  });

  it('compares retained explicit properties even when sibling operations or properties lack encoding', () => {
    const before = doc({
      '/contact': {
        post: operation(undefined, { message: { type: 'string' } }),
      },
      '/upload': {
        post: {
          requestBody: {
            content: {
              'application/json': { schema: { type: 'object' } },
              'Multipart/Form-Data': multipartMedia(
                { photo: { contentType: 'image/png, image/jpeg' } },
                { photo: binaryProp(), caption: { type: 'string' } },
              ),
            },
          },
        },
      },
    });
    const after = doc({
      '/contact': {
        post: operation(undefined, { message: { type: 'string' } }),
      },
      '/upload': {
        post: {
          requestBody: {
            content: {
              'application/json': { schema: { type: 'object' } },
              'multipart/form-data': multipartMedia(
                { photo: { contentType: 'image/png' } },
                { photo: binaryProp(), caption: { type: 'string' } },
              ),
            },
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-multipart-part-media-type',
          path: '/upload',
          method: 'post',
          property: 'photo',
          mediaType: 'image/jpeg',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats wildcards, parameters, malformed lists, references and unsupported shapes as inconclusive', () => {
    const valid = doc({
      '/upload': {
        post: operation({ photo: { contentType: 'image/png, image/jpeg' } }),
      },
    });
    const candidates = [
      // Wildcards / unsupported media ranges
      doc({ '/upload': { post: operation({ photo: { contentType: 'image/*' } }) } }),
      doc({ '/upload': { post: operation({ photo: { contentType: '*/*' } }) } }),
      doc({ '/upload': { post: operation({ photo: { contentType: 'image/png, image/*' } }) } }),
      doc({ '/upload': { post: operation({ photo: { contentType: '*/png' } }) } }),
      // Media type parameters
      doc({
        '/upload': { post: operation({ photo: { contentType: 'image/png; charset=utf-8' } }) },
      }),
      doc({
        '/upload': {
          post: operation({ photo: { contentType: 'image/png, text/plain; charset=utf-8' } }),
        },
      }),
      // Empty / malformed contentType values
      doc({ '/upload': { post: operation({ photo: { contentType: '' } }) } }),
      doc({ '/upload': { post: operation({ photo: { contentType: '   ' } }) } }),
      doc({ '/upload': { post: operation({ photo: { contentType: 'image/png,' } }) } }),
      doc({ '/upload': { post: operation({ photo: { contentType: ',image/png' } }) } }),
      doc({ '/upload': { post: operation({ photo: { contentType: 'image/png,,image/jpeg' } }) } }),
      doc({ '/upload': { post: operation({ photo: { contentType: 'image/png\n' } }) } }),
      doc({ '/upload': { post: operation({ photo: { contentType: 42 } }) } }),
      // Unsupported encoding fields and duplicate case-colliding property names
      doc({
        '/upload': {
          post: operation({ photo: { contentType: 'image/png', style: 'form' } }),
        },
      }),
      doc({
        '/upload': {
          post: operation({
            photo: { contentType: 'image/png', headers: { 'X-Meta': { schema: {} } } },
          }),
        },
      }),
      doc({
        '/upload': {
          post: operation({
            photo: { contentType: 'image/png' },
            PHOTO: { contentType: 'image/jpeg' },
          }),
        },
      }),
      // Encoding property absent from declared schema.properties
      doc({
        '/upload': {
          post: operation({ photo: { contentType: 'image/png' } }, { other: binaryProp() }),
        },
      }),
      // References and schema composition
      doc({
        '/upload': { post: { requestBody: { $ref: '#/components/requestBodies/Upload' } } },
      }),
      doc({
        '/upload': {
          post: {
            requestBody: {
              content: {
                'multipart/form-data': {
                  schema: { $ref: '#/components/schemas/Upload' },
                  encoding: { photo: { contentType: 'image/png' } },
                },
              },
            },
          },
        },
      }),
      doc({
        '/upload': {
          post: operation(
            { photo: { contentType: 'image/png' } },
            { photo: { $ref: '#/components/schemas/Photo' } },
          ),
        },
      }),
      doc({
        '/upload': {
          post: {
            requestBody: {
              content: {
                'multipart/form-data': {
                  schema: { allOf: [{ type: 'object' }] },
                  encoding: { photo: { contentType: 'image/png' } },
                },
              },
            },
          },
        },
      }),
      // Wildcard or duplicate content media keys and unsupported OpenAPI version
      doc({
        '/upload': {
          post: {
            requestBody: {
              content: {
                'multipart/*': { encoding: { photo: { contentType: 'image/png' } } },
              },
            },
          },
        },
      }),
      doc({
        '/upload': {
          post: {
            requestBody: {
              content: {
                'multipart/form-data': { encoding: { photo: { contentType: 'image/png' } } },
                'MULTIPART/FORM-DATA': { encoding: { photo: { contentType: 'image/jpeg' } } },
              },
            },
          },
        },
      }),
      doc(
        {
          '/upload': {
            post: operation({ photo: { contentType: 'image/png' } }),
          },
        },
        '2.0',
      ),
    ];

    for (const candidate of candidates) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('does not read or echo example bodies and does not mutate inputs', () => {
    const before = doc({
      '/upload': {
        post: {
          requestBody: {
            description: 'secret-body-description',
            content: {
              'multipart/form-data': {
                example: { photo: 'secret-example-body', contentType: 'image/*' },
                examples: {
                  sample: {
                    summary: 'secret-examples-entry',
                    value: { photo: 'image/*', contentType: 'text/plain; charset=utf-8' },
                  },
                },
                schema: {
                  type: 'object',
                  description: 'secret-schema-description',
                  properties: { photo: binaryProp() },
                  required: ['photo'],
                  additionalProperties: false,
                },
                encoding: {
                  photo: { contentType: 'image/png, image/jpeg, image/webp' },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/upload': {
        post: {
          requestBody: {
            content: {
              'multipart/form-data': {
                example: 'ignored-after-example',
                schema: {
                  type: 'object',
                  properties: { photo: binaryProp() },
                  required: ['photo'],
                  additionalProperties: false,
                },
                encoding: {
                  photo: { contentType: 'image/webp' },
                },
              },
            },
          },
        },
      },
    });
    const beforeSnapshot = structuredClone(before);
    const afterSnapshot = structuredClone(after);

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-multipart-part-media-type',
          path: '/upload',
          method: 'post',
          property: 'photo',
          mediaType: 'image/jpeg',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-multipart-part-media-type',
          path: '/upload',
          method: 'post',
          property: 'photo',
          mediaType: 'image/png',
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(before).toEqual(beforeSnapshot);
    expect(after).toEqual(afterSnapshot);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('secret-body-description');
    expect(serialized).not.toContain('secret-example-body');
    expect(serialized).not.toContain('secret-examples-entry');
    expect(serialized).not.toContain('secret-schema-description');
    expect(serialized).not.toContain('ignored-after-example');
  });

  it('produces deterministic output regardless of key order and handles null-prototype objects', () => {
    const nullProtoEncoding = Object.assign(Object.create(null) as Record<string, unknown>, {
      constructor: { contentType: 'image/png, image/jpeg' },
      alpha: { contentType: 'application/pdf, text/plain' },
    });
    const before = doc({
      '/z': {
        post: {
          requestBody: { content: { 'multipart/form-data': { encoding: nullProtoEncoding } } },
        },
      },
    });
    const after = doc({
      '/z': {
        post: operation({
          alpha: { contentType: 'application/pdf' },
          constructor: { contentType: 'image/png' },
        }),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-multipart-part-media-type',
          path: '/z',
          method: 'post',
          property: 'alpha',
          mediaType: 'text/plain',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-multipart-part-media-type',
          path: '/z',
          method: 'post',
          property: 'constructor',
          mediaType: 'image/jpeg',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('rejects cyclic, non-JSON, sparse and oversized inputs', () => {
    const valid = doc({
      '/upload': { post: operation({ photo: { contentType: 'image/png' } }) },
    });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');
    expect(() => compare(valid, cyclic)).toThrow('invalid or oversized input');

    const sparse: unknown[] = [];
    sparse[2] = 'x';
    expect(() => compare(sparse, valid)).toThrow('invalid or oversized input');

    expect(() =>
      compare(
        doc({ '/upload': { post: operation({ photo: { contentType: 'a'.repeat(513) } }) } }),
        valid,
      ),
    ).toThrow('invalid or oversized input');

    expect(() => compare(new Date(), valid)).toThrow('invalid or oversized input');
    expect(() => compare({ n: Number.NaN }, valid)).toThrow('invalid or oversized input');
    expect(() => compare({ ['k'.repeat(513)]: 1 }, valid)).toThrow('invalid or oversized input');

    let deep: Record<string, unknown> = {};
    for (let i = 0; i < 13; i += 1) deep = { nested: deep };
    expect(() => compare(deep, valid)).toThrow('invalid or oversized input');
  });

  it('ignores removed operations, removed request bodies, removed multipart media and removed properties', () => {
    const before = doc({
      '/gone-op': {
        post: operation(
          { photo: { contentType: 'image/png, image/jpeg' } },
          { photo: binaryProp() },
        ),
      },
      '/gone-body': {
        post: operation(
          { photo: { contentType: 'image/png, image/jpeg' } },
          { photo: binaryProp() },
        ),
      },
      '/gone-multipart': {
        post: operation(
          { photo: { contentType: 'image/png, image/jpeg' } },
          { photo: binaryProp() },
        ),
      },
      '/gone-prop': {
        post: operation(
          {
            photo: { contentType: 'image/png, image/jpeg' },
            keep: { contentType: 'application/pdf' },
          },
          { photo: binaryProp(), keep: binaryProp() },
        ),
      },
    });
    const after = doc({
      '/gone-body': { post: {} },
      '/gone-multipart': {
        post: { requestBody: { content: { 'application/json': { schema: { type: 'object' } } } } },
      },
      '/gone-prop': {
        post: operation({ keep: { contentType: 'application/pdf' } }, { keep: binaryProp() }),
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_MULTIPART_PART_MEDIA_LOSS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });
});
