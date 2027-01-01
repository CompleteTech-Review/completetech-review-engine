import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_LINK_TARGETS_VERSION,
  compareOpenApiResponseLinkTargets,
} from '../src/openapi-response-link-targets.js';

const link = (operationId: string) => ({ operationId });
const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseLinkTargets(before, after);
const target = (operationId = 'fetchItem') => ({
  '/items': { get: { operationId, responses: { '200': { description: 'OK' } } } },
});
const source = (links: unknown) => ({
  '/orders': {
    get: { operationId: 'listOrders', responses: { '200': { description: 'OK', links } } },
  },
});

describe('offline OpenAPI response link targets', () => {
  it('reports a renamed target with an unchanged link and accepts a matching link update', () => {
    const before = doc({ ...target(), ...source({ item: link('fetchItem') }) });
    expect(
      compare(before, doc({ ...target('readItem'), ...source({ item: link('fetchItem') }) }))
        .diagnostics,
    ).toEqual([
      {
        code: 'broken-response-link-target',
        path: '/orders',
        method: 'get',
        status: '200',
        linkName: 'item',
        oldTarget: { path: '/items', method: 'get', operationId: 'fetchItem' },
        reason: 'absent',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(
      compare(before, doc({ ...target('readItem'), ...source({ item: link('readItem') }) }))
        .diagnostics,
    ).toEqual([]);
  });

  it('distinguishes removed links and reports ambiguous or redirected targets', () => {
    const before = doc({
      ...target(),
      ...source({ item: link('fetchItem'), other: link('fetchItem') }),
    });
    expect(
      compare(before, doc({ ...target(), ...source({ other: link('fetchItem') }) })).diagnostics,
    ).toEqual([expect.objectContaining({ code: 'removed-response-link', linkName: 'item' })]);
    expect(
      compare(
        before,
        doc({
          ...target(),
          '/other': {
            post: { operationId: 'fetchItem', responses: { '200': { description: 'OK' } } },
          },
          ...source({ item: link('fetchItem'), other: link('fetchItem') }),
        }),
      ).diagnostics,
    ).toEqual(
      ['item', 'other'].map((linkName) =>
        expect.objectContaining({
          code: 'broken-response-link-target',
          linkName,
          reason: 'ambiguous',
        }),
      ),
    );
    expect(
      compare(
        before,
        doc({
          '/items': {
            get: { operationId: 'fetchItem', responses: { '200': { description: 'OK' } } },
          },
          '/other': {
            post: { operationId: 'newTarget', responses: { '200': { description: 'OK' } } },
          },
          ...source({ item: link('newTarget'), other: link('fetchItem') }),
        }),
      ).diagnostics,
    ).toEqual([expect.objectContaining({ linkName: 'item', reason: 'different-operation' })]);
  });

  it('keeps independent response links separate and notices path moves', () => {
    const before = doc({ ...target(), ...source({ '200': link('fetchItem') }) });
    const after = doc({
      '/moved': { get: { operationId: 'fetchItem', responses: { '200': { description: 'OK' } } } },
      ...source({ '200': link('fetchItem'), '201': link('fetchItem') }),
    });
    expect(compare(before, after).diagnostics).toEqual([
      expect.objectContaining({
        code: 'broken-response-link-target',
        reason: 'different-operation',
      }),
    ]);
    const twoStatuses = doc({
      ...target(),
      '/orders': {
        get: {
          operationId: 'listOrders',
          responses: {
            '200': { description: 'OK', links: { item: link('fetchItem') } },
            '201': { description: 'Created', links: { item: link('fetchItem') } },
          },
        },
      },
    });
    expect(
      compare(
        twoStatuses,
        doc({
          ...target(),
          '/orders': {
            get: {
              operationId: 'listOrders',
              responses: {
                '200': { description: 'OK', links: { item: link('fetchItem') } },
                '201': { description: 'Created' },
              },
            },
          },
        }),
      ).diagnostics,
    ).toEqual([expect.objectContaining({ status: '201', code: 'removed-response-link' })]);
  });

  it('is stable under reordering and inconclusive for references or partial inputs', () => {
    const before = doc({ ...target(), ...source({ z: link('fetchItem'), a: link('fetchItem') }) });
    const after = doc({
      ...target('renamed'),
      ...source({ a: link('fetchItem'), z: link('fetchItem') }),
    });
    expect(compare(before, after)).toEqual(
      compare(
        doc({ ...source({ a: link('fetchItem'), z: link('fetchItem') }), ...target() }),
        after,
      ),
    );
    expect(
      compare(
        before,
        doc({ ...target(), ...source({ a: { operationRef: 'https://example.test/#/x' } }) }),
      ),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
    expect(compare(before, { openapi: '3.0.3', paths: {} })).toMatchObject({
      validatorVersion: OPENAPI_RESPONSE_LINK_TARGETS_VERSION,
      status: 'complete',
    });
    expect(compare(before, { openapi: '3.0.3', paths: {}, extra: true })).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    expect(
      compare(before, doc({ ...target(), ...source({ newlyAdded: link('missingOperation') }) })),
    ).toMatchObject({ status: 'inconclusive', diagnostics: [{ code: 'inconclusive' }] });
  });
});
