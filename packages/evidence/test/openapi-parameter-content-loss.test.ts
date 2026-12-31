import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_CONTENT_LOSS_VERSION,
  compareOpenApiParameterContentLoss,
} from '../src/openapi-parameter-content-loss.js';

const doc = (paths: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example', version: '1' },
  paths,
});
const contentParam = (name: string, media: string, where = 'query') => ({
  name,
  in: where,
  content: { [media]: { schema: { type: 'string' } } },
});
const schemaParam = (name: string, where = 'query') => ({
  name,
  in: where,
  schema: { type: 'string' },
});
const compare = (before: unknown, after: unknown) =>
  compareOpenApiParameterContentLoss(before, after);
const inconclusive = {
  validatorVersion: OPENAPI_PARAMETER_CONTENT_LOSS_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI parameter content media loss', () => {
  it('ignores reserved headers, including duplicates, without ignoring other locations', () => {
    for (const name of ['Accept', 'Content-Type', 'Authorization']) {
      for (const openapi of ['3.0.3', '3.1.0']) {
        const before = doc(
          {
            '/items': {
              parameters: [
                contentParam(name, 'text/plain', 'header'),
                contentParam(name.toLowerCase(), 'text/plain', 'header'),
              ],
              get: {
                parameters: [
                  contentParam(name, 'text/plain'),
                  contentParam(name, 'text/plain', 'header'),
                ],
              },
            },
          },
          openapi,
        );
        const after = doc(
          {
            '/items': {
              parameters: [schemaParam(name.toLowerCase(), 'header')],
              get: { parameters: [schemaParam(name), schemaParam(name.toUpperCase(), 'header')] },
            },
          },
          openapi,
        );
        expect(compare(before, after)).toEqual({
          validatorVersion: OPENAPI_PARAMETER_CONTENT_LOSS_VERSION,
          status: 'complete',
          diagnostics: [
            {
              code: 'removed-parameter-content-media-type',
              path: '/items',
              method: 'get',
              parameter: { name, in: 'query' },
              oldMediaType: 'text/plain',
              newMediaType: null,
              evidenceLevel: 'static_tool',
            },
          ],
        });
      }
    }
  });
  it('reports removed and replaced sole media types for retained parameter identities', () => {
    expect(
      compare(
        doc({
          '/items': {
            get: {
              parameters: [
                contentParam('filter', 'application/json'),
                contentParam('view', 'text/plain'),
              ],
            },
          },
        }),
        doc({
          '/items': {
            get: { parameters: [schemaParam('filter'), contentParam('view', 'application/xml')] },
          },
        }),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_PARAMETER_CONTENT_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-parameter-content-media-type',
          path: '/items',
          method: 'get',
          parameter: { name: 'filter', in: 'query' },
          oldMediaType: 'application/json',
          newMediaType: null,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'replaced-parameter-content-media-type',
          path: '/items',
          method: 'get',
          parameter: { name: 'view', in: 'query' },
          oldMediaType: 'text/plain',
          newMediaType: 'application/xml',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('applies path inheritance and operation overrides independently per method', () => {
    const before = doc({
      '/items': {
        parameters: [contentParam('filter', 'application/json')],
        get: { parameters: [contentParam('filter', 'text/plain')] },
        post: {},
      },
    });
    const after = doc({
      '/items': {
        parameters: [contentParam('filter', 'application/xml')],
        get: { parameters: [contentParam('filter', 'text/plain')] },
        post: {},
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_CONTENT_LOSS_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'replaced-parameter-content-media-type',
          path: '/items',
          method: 'post',
          parameter: { name: 'filter', in: 'query' },
          oldMediaType: 'application/json',
          newMediaType: 'application/xml',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('keeps schema-only controls and same names in different locations distinct', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            schemaParam('plain'),
            contentParam('format', 'text/plain', 'query'),
            contentParam('format', 'application/json', 'header'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            schemaParam('plain'),
            contentParam('format', 'application/xml', 'query'),
            contentParam('format', 'application/json', 'header'),
          ],
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'replaced-parameter-content-media-type',
        path: '/items',
        method: 'get',
        parameter: { name: 'format', in: 'query' },
        oldMediaType: 'text/plain',
        newMediaType: 'application/xml',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(
      compare(
        doc({ '/items': { get: { parameters: [schemaParam('plain')] } } }),
        doc({ '/items': { get: { parameters: [schemaParam('plain')] } } }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('matches headers case-insensitively and query names case-sensitively', () => {
    const before = doc({
      '/items': {
        get: {
          parameters: [
            contentParam('X-Mode', 'text/plain', 'header'),
            contentParam('mode', 'text/plain'),
          ],
        },
      },
    });
    const after = doc({
      '/items': {
        get: {
          parameters: [
            contentParam('x-mode', 'application/json', 'header'),
            contentParam('Mode', 'application/json'),
          ],
        },
      },
    });
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'replaced-parameter-content-media-type',
        path: '/items',
        method: 'get',
        parameter: { name: 'x-mode', in: 'header' },
        oldMediaType: 'text/plain',
        newMediaType: 'application/json',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects malformed and ambiguous parameter definitions as inconclusive', () => {
    const invalidParameters = [
      [
        contentParam('x', 'text/plain'),
        { name: 'x', in: 'query', schema: {}, content: { 'text/plain': {} } },
      ],
      [contentParam('x', 'text/plain'), { $ref: '#/components/parameters/X' }],
      [
        contentParam('x', 'text/plain'),
        { name: 'x', in: 'query', content: { 'text/plain': {}, 'application/json': {} } },
      ],
      [{ name: 'x', in: 'query', content: {} }],
      [{ name: 'x', in: 'query', content: { 'bad media': {} } }],
      [contentParam('x', 'text/plain'), contentParam('x', 'application/json')],
    ];
    for (const parameters of invalidParameters) {
      const candidate = doc({ '/items': { get: { parameters } } });
      expect(compare(candidate, doc({ '/items': { get: {} } }))).toEqual(inconclusive);
      expect(compare(doc({ '/items': { get: {} } }), candidate)).toEqual(inconclusive);
    }
  });

  it('emits deterministic versioned static_tool evidence and bounds malformed graphs', () => {
    const a = doc({
      '/z': { get: { parameters: [contentParam('b', 'text/plain')] } },
      '/a': { post: { parameters: [contentParam('a', 'text/plain')] } },
    });
    const b = doc({
      '/z': { get: { parameters: [contentParam('b', 'application/json')] } },
      '/a': { post: { parameters: [contentParam('a', 'application/json')] } },
    });
    expect(compare(a, b)).toEqual(compare(structuredClone(a), structuredClone(b)));
    expect(compare(a, b).diagnostics.map((d) => d.code)).toEqual([
      'replaced-parameter-content-media-type',
      'replaced-parameter-content-media-type',
    ]);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, doc({}))).toThrow('invalid or oversized input');
  });
});
