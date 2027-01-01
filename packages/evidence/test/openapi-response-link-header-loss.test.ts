import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_LINK_HEADER_LOSS_VERSION,
  compareOpenApiResponseLinkHeaderLoss,
} from '../src/openapi-response-link-header-loss.js';

const doc = (paths: unknown) => ({ openapi: '3.1.0', paths });
const header = (name: string) => ({
  [name]: { description: 'source value', schema: { type: 'string' } },
});
const operation = (status: string, headers: unknown, links: unknown) => ({
  responses: { [status]: { description: 'OK', headers, links } },
});
const link = (expression: string) => ({
  next: { operationId: 'target', parameters: { token: expression } },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseLinkHeaderLoss(before, after);
const source = (status: string, headers: unknown, expression: string) =>
  doc({ '/source': { get: operation(status, headers, link(expression)) } });
const diagnostic = (status = '200', headerName = 'X-Token', method = 'get') => ({
  code: 'removed-response-link-header-source',
  source: { path: '/source', method },
  status,
  link: 'next',
  parameter: 'token',
  header: headerName,
  evidenceLevel: 'static_tool',
});

describe('offline OpenAPI response link header source loss', () => {
  it('reports removal of a declared header while the same mapping and target operation survive', () => {
    const before = doc({
      '/source': { get: operation('200', header('X-Token'), link('$response.header.X-Token')) },
      '/target': { get: { operationId: 'target', parameters: [{ name: 'token', in: 'query' }] } },
    });
    const after = doc({
      '/source': { get: operation('200', {}, link('$response.header.X-Token')) },
      '/target': { get: { operationId: 'target', parameters: [{ name: 'token', in: 'query' }] } },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_LINK_HEADER_LOSS_VERSION,
      status: 'complete',
      diagnostics: [diagnostic()],
    });
  });

  it('folds header case and treats a case-only declaration edit as retained', () => {
    expect(
      compare(
        source('200', header('X-Token'), '$response.header.X-Token'),
        source('200', header('x-token'), '$response.header.x-token'),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        source('200', header('X-Token'), '$response.header.X-Token'),
        source('200', {}, '$response.header.x-token'),
      ).diagnostics,
    ).toEqual([diagnostic()]);
  });

  it('isolates statuses and same link names on different operations', () => {
    const make = (secondMethodHeader: boolean) =>
      doc({
        '/source': {
          get: {
            responses: {
              '200': {
                description: 'OK',
                headers: header('X-Token'),
                links: link('$response.header.X-Token'),
              },
              '201': { description: 'OK', headers: {}, links: link('$response.header.X-Token') },
            },
          },
          post: operation(
            '200',
            secondMethodHeader ? {} : header('X-Token'),
            link('$response.header.X-Token'),
          ),
        },
      });
    expect(compare(make(false), make(true)).diagnostics).toEqual([
      diagnostic('200', 'X-Token', 'post'),
    ]);
    const statusOnly = doc({
      '/source': {
        get: {
          responses: {
            '200': { description: 'OK', headers: {}, links: link('$response.header.X-Token') },
            '201': {
              description: 'OK',
              headers: header('X-Token'),
              links: link('$response.header.X-Token'),
            },
          },
        },
      },
    });
    const before = doc({
      '/source': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              headers: header('X-Token'),
              links: link('$response.header.X-Token'),
            },
            '201': {
              description: 'OK',
              headers: header('X-Token'),
              links: link('$response.header.X-Token'),
            },
          },
        },
      },
    });
    expect(compare(before, statusOnly).diagnostics).toEqual([diagnostic('200')]);
  });

  it('ignores literal values, unrelated links, repaired expressions and preexisting gaps', () => {
    const before = doc({
      '/source': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              headers: header('X-Token'),
              links: {
                next: {
                  operationId: 'target',
                  parameters: { literal: 'static text', token: '$response.header.X-Token' },
                },
                other: { operationId: 'target', parameters: { token: '$response.body#/token' } },
                gap: {
                  operationId: 'target',
                  parameters: { missing: '$response.header.X-Missing' },
                },
              },
            },
          },
        },
      },
    });
    const after = doc({
      '/source': {
        get: {
          responses: {
            '200': {
              description: 'OK',
              headers: header('X-Other'),
              links: {
                next: {
                  operationId: 'target',
                  parameters: { literal: 'static text', token: '$response.header.X-Other' },
                },
                other: { operationId: 'target', parameters: { token: '$response.body#/token' } },
                gap: {
                  operationId: 'target',
                  parameters: { missing: '$response.header.X-Missing' },
                },
              },
            },
          },
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([]);
    expect(
      compare(
        source('200', {}, '$response.header.X-Token'),
        source('200', {}, '$response.header.X-Token'),
      ).diagnostics,
    ).toEqual([]);
  });

  it('marks header references and case-conflicting declarations inconclusive', () => {
    const ref = source(
      '200',
      { 'X-Token': { $ref: '#/components/headers/Token' } },
      '$response.header.X-Token',
    );
    const conflict = source(
      '200',
      { ...header('X-Token'), ...header('x-token') },
      '$response.header.X-Token',
    );
    const valid = source('200', header('X-Token'), '$response.header.X-Token');
    expect(compare(ref, valid).status).toBe('inconclusive');
    expect(compare(valid, conflict).diagnostics).toEqual([{ code: 'inconclusive' }]);
  });

  it('sorts diagnostics deterministically and applies traversal bounds', () => {
    const make = (reverse: boolean, keep: boolean) =>
      doc({
        '/source': {
          get: {
            responses: Object.fromEntries(
              (reverse ? ['201', '200'] : ['200', '201']).map((status) => [
                status,
                {
                  description: 'OK',
                  headers: keep ? header('X-Token') : {},
                  links: link('$response.header.X-Token'),
                },
              ]),
            ),
          },
        },
      });
    expect(compare(make(false, true), make(false, false)).diagnostics).toEqual(
      compare(make(true, true), make(true, false)).diagnostics,
    );
    expect(() => compare({ openapi: '3.1.0', paths: {}, extra: 'x'.repeat(513) }, doc({}))).toThrow(
      'invalid or oversized input',
    );
  });
});
