import { describe, expect, it } from 'vitest';
import {
  OPENAPI_MULTIPART_ENCODING_VERSION,
  compareOpenApiMultipartEncoding,
} from '../src/openapi-multipart-encoding.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const multipart = (encoding: Record<string, unknown>) => ({
  content: { 'multipart/form-data': { encoding } },
});
const operation = (encoding: Record<string, unknown>) => ({ requestBody: multipart(encoding) });
const compare = (before: unknown, after: unknown) => compareOpenApiMultipartEncoding(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_MULTIPART_ENCODING_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI multipart encoding delta', () => {
  it('reports removed concrete media types for multiple named file parts', () => {
    expect(
      compare(
        doc({
          '/upload': {
            post: operation({
              photo: { contentType: 'image/png, image/jpeg' },
              archive: { contentType: 'application/zip, application/gzip' },
            }),
          },
        }),
        doc({
          '/upload': {
            post: operation({
              photo: { contentType: 'IMAGE/PNG' },
              archive: { contentType: 'application/zip' },
            }),
          },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_MULTIPART_ENCODING_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-multipart-part-media-type',
          path: '/upload',
          method: 'post',
          mediaType: 'application/gzip',
          part: 'archive',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-multipart-part-media-type',
          path: '/upload',
          method: 'post',
          mediaType: 'image/jpeg',
          part: 'photo',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('matches operation and part identity, ignoring media list order and additions', () => {
    const before = doc({
      '/upload': {
        post: operation({ file: { contentType: 'image/png, image/jpeg' } }),
        put: operation({ file: { contentType: 'text/plain' } }),
      },
    });
    const after = doc({
      '/upload': {
        post: operation({ file: { contentType: ' IMAGE/JPEG , IMAGE/PNG, image/webp' } }),
        put: operation({ file: { contentType: 'text/plain' } }),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('compares each same named part only within its retained operation', () => {
    const before = doc({
      '/upload': {
        post: operation({ file: { contentType: 'image/png' } }),
        put: operation({ file: { contentType: 'application/pdf' } }),
      },
    });
    const after = doc({
      '/upload': {
        post: operation({ file: { contentType: 'image/png' } }),
        put: operation({ file: { contentType: 'application/json' } }),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      expect.objectContaining({ method: 'put', part: 'file', mediaType: 'application/pdf' }),
    ]);
  });

  it('ignores added or removed parts, operations and multipart media entries', () => {
    const before = doc({
      '/upload': {
        post: operation({ file: { contentType: 'image/png' } }),
        delete: operation({ gone: { contentType: 'text/plain' } }),
      },
    });
    const after = doc({
      '/upload': {
        post: operation({
          file: { contentType: 'image/png' },
          newFile: { contentType: 'image/webp' },
        }),
        put: operation({ added: { contentType: 'text/plain' } }),
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
  });

  it('is inconclusive for wildcards, missing defaults, references, ambiguous names and parameters', () => {
    const valid = doc({ '/upload': { post: operation({ file: { contentType: 'image/png' } }) } });
    const candidates = [
      doc({ '/upload': { post: operation({ file: { contentType: 'image/*' } }) } }),
      doc({ '/upload': { post: operation({ file: {} }) } }),
      doc({
        '/upload': {
          post: { requestBody: { $ref: '#/components/requestBodies/Upload' } },
        },
      }),
      doc({
        '/upload': {
          post: {
            requestBody: {
              content: {
                'multipart/form-data': {
                  schema: { $ref: '#/components/schemas/Upload' },
                  encoding: { file: { contentType: 'image/png' } },
                },
              },
            },
          },
        },
      }),
      doc({
        '/upload': {
          post: operation({
            file: { contentType: 'image/png' },
            FILE: { contentType: 'image/jpeg' },
          }),
        },
      }),
      doc({
        '/upload': { post: operation({ file: { contentType: 'image/png; charset=utf-8' } }) },
      }),
      doc({
        '/upload': { post: operation({ file: { contentType: 'image/png', style: 'form' } }) },
      }),
    ];
    for (const candidate of candidates) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('rejects malformed and oversized decoded documents', () => {
    const valid = doc({ '/upload': { post: operation({ file: { contentType: 'image/png' } }) } });
    expect(
      compare(valid, doc({ '/upload': { post: operation({ file: { contentType: 4 } }) } })),
    ).toEqual(inconclusive);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');
  });
});
