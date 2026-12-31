import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_HEADER_CASE_FOLD_VERSION,
  compareOpenApiResponseHeaderCaseFold,
} from '../src/openapi-response-header-case-fold.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths,
});
const response = (headers?: Record<string, unknown>) => ({
  description: 'OK',
  ...(headers === undefined ? {} : { headers }),
});
const header = { schema: { type: 'string' } };
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseHeaderCaseFold(before, after);
const collision = (status: string, spellings: [string, string]) => ({
  code: 'new-response-header-case-collision',
  path: '/items',
  method: 'get',
  status,
  normalizedHeader: 'x-token',
  spellings,
  evidenceLevel: 'static_tool',
});

const empty = doc({ '/items': { get: { responses: { '200': response({}) } } } });

describe('offline OpenAPI response header case collisions', () => {
  it('reports newly competing spellings on retained explicit responses', () => {
    const after = doc({
      '/items': {
        get: { responses: { '200': response({ 'X-Token': header, 'x-token': header }) } },
      },
    });
    expect(compare(empty, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_CASE_FOLD_VERSION,
      status: 'complete',
      diagnostics: [collision('200', ['X-Token', 'x-token'])],
    });
  });

  it('ignores harmless casing changes and collisions that existed already', () => {
    const oldSingle = doc({
      '/items': { get: { responses: { '200': response({ 'X-Token': header }) } } },
    });
    const newSingle = doc({
      '/items': { get: { responses: { '200': response({ 'x-token': header }) } } },
    });
    expect(compare(oldSingle, newSingle).diagnostics).toEqual([]);
    const alreadyAmbiguous = doc({
      '/items': {
        get: { responses: { '200': response({ 'X-Token': header, 'x-token': header }) } },
      },
    });
    expect(compare(alreadyAmbiguous, alreadyAmbiguous).diagnostics).toEqual([]);
  });

  it('reports each new pair when a third spelling joins an existing collision', () => {
    const before = doc({
      '/items': {
        get: { responses: { '200': response({ 'X-Token': header, 'x-token': header }) } },
      },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({ 'X-Token': header, 'x-token': header, 'X-TOKEN': header }),
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      collision('200', ['X-TOKEN', 'X-Token']),
      collision('200', ['X-TOKEN', 'x-token']),
    ]);
  });

  it('keeps statuses and operations independent and ignores repaired collisions', () => {
    const before = doc({
      '/items': { get: { responses: { '200': response({}), '201': response({}) } } },
      '/other': { get: { responses: { '200': response({}) } } },
    });
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({ 'X-Token': header, 'x-token': header }),
            '201': response({ 'X-Token': header, 'x-token': header }),
          },
        },
      },
      '/other': { get: { responses: { '200': response({}) } } },
    });
    expect(compare(before, after).diagnostics).toEqual([
      collision('200', ['X-Token', 'x-token']),
      { ...collision('201', ['X-Token', 'x-token']), status: '201' },
    ]);
    const repaired = doc({
      '/items': { get: { responses: { '200': response({ 'x-token': header }) } } },
    });
    expect(compare(after, repaired).diagnostics).toEqual([]);
  });

  it('does not compare added or removed statuses and rejects implicit/unsupported response declarations', () => {
    const old = doc({ '/items': { get: { responses: { '200': response({}) } } } });
    const addedStatus = doc({
      '/items': {
        get: {
          responses: {
            '200': response({}),
            '201': response({ 'X-Token': header, 'x-token': header }),
          },
        },
      },
    });
    expect(compare(old, addedStatus).diagnostics).toEqual([]);
    const removedStatus = doc({ '/items': { get: { responses: {} } } });
    expect(compare(addedStatus, removedStatus).diagnostics).toEqual([]);
    for (const unsupported of [
      doc({ '/items': { get: { responses: { default: response({}) } } } }),
      doc({ '/items': { get: { responses: { '2XX': response({}) } } } }),
      doc({ '/items': { get: { responses: { '200': { $ref: '#/components/responses/OK' } } } } }),
      doc({ '/items': { get: { responses: { '200': response({ 'Bad Header': header }) } } } }),
    ]) {
      expect(compare(old, unsupported).status).toBe('inconclusive');
    }
  });

  it('returns fixed inconclusive diagnostics for malformed documents and is deterministic under reordering', () => {
    const malformed = doc({
      '/items': { get: { responses: { '200': response({ 'X-Token': { required: 'yes' } }) } } },
    });
    expect(compare(empty, malformed)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_HEADER_CASE_FOLD_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    const a = doc({
      '/items': {
        get: {
          responses: {
            '201': response({ 'X-Token': header, 'x-token': header }),
            '200': response({}),
          },
        },
      },
    });
    const b = doc({
      '/items': {
        get: {
          responses: {
            '200': response({}),
            '201': response({ 'x-token': header, 'X-Token': header }),
          },
        },
      },
    });
    expect(compare(empty, a)).toEqual(compare(empty, b));
  });

  it('bounds inputs, does not mutate them, and retains no declaration payloads', () => {
    const before = empty;
    const after = doc({
      '/items': {
        get: {
          responses: {
            '200': response({
              'X-Secret': { ...header, example: 'private value' },
              'x-secret': { ...header, example: 'other private value' },
            }),
          },
        },
      },
    });
    const snapshot = structuredClone(after);
    const result = compare(before, after);
    expect(after).toEqual(snapshot);
    expect(JSON.stringify(result)).not.toContain('private value');
    expect(() => compare({ ...empty, ignored: 'z'.repeat(513) }, empty)).toThrow(
      'invalid or oversized input',
    );
  });
});
