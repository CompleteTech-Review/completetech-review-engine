import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_REQUIRED_HEADERS_VERSION,
  compareOpenApiResponseRequiredHeaders,
} from '../src/openapi-response-required-headers.js';

const doc = (responses: unknown, openapi = '3.0.3') => ({
  openapi,
  info: { title: 'Example API', version: '1.0.0' },
  paths: { '/items': { get: { responses } } },
});
const resp = (headers: unknown) => ({ description: 'OK', headers });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseRequiredHeaders(before, after);
const finding = (status: string, header = 'x-token') => ({
  code: 'weakened-required-response-header',
  path: '/items',
  method: 'get',
  status,
  header,
  evidenceLevel: 'static_tool',
});

describe('offline OpenAPI response required header weakening', () => {
  it('reports required to optional and required to the version default', () => {
    for (const openapi of ['3.0.3', '3.1.0']) {
      expect(
        compare(
          doc({ '200': resp({ 'X-Token': { required: true } }) }, openapi),
          doc({ '200': resp({ 'x-token': { required: false } }) }, openapi),
        ),
      ).toEqual({
        validatorVersion: OPENAPI_RESPONSE_REQUIRED_HEADERS_VERSION,
        status: 'complete',
        diagnostics: [finding('200')],
      });
      expect(
        compare(
          doc({ '200': resp({ 'X-Token': { required: true } }) }, openapi),
          doc({ '200': resp({ 'X-Token': {} }) }, openapi),
        ).diagnostics,
      ).toEqual([finding('200')]);
    }
  });

  it('compares exact response statuses and ignores removed headers owned elsewhere', () => {
    expect(
      compare(
        doc({
          '200': resp({ 'X-Token': { required: true } }),
          '201': resp({ 'X-Token': { required: true } }),
          '202': resp({ 'X-Removed': { required: true } }),
        }),
        doc({
          '200': resp({ 'X-Token': { required: true } }),
          '201': resp({ 'X-Token': {} }),
        }),
      ).diagnostics,
    ).toEqual([finding('201')]);
  });

  it('treats case-only renames as the same header and accepts one spelling', () => {
    expect(
      compare(
        doc({ '200': resp({ 'X-Token': { required: true } }) }),
        doc({ '200': resp({ 'x-token': { required: true } }) }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('does not infer required from omission or emit for an unchanged required header', () => {
    expect(
      compare(
        doc({ '200': resp({ 'X-Token': {} }) }),
        doc({ '200': resp({ 'X-Token': { required: true } }) }),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        doc({ '200': resp({ 'X-Token': { required: true } }) }),
        doc({ '200': resp({ 'X-Token': { required: true } }) }),
      ).diagnostics,
    ).toEqual([]);
  });

  it('returns inconclusive for duplicate case variants, invalid flags and references', () => {
    const invalid = [
      doc({ '200': resp({ 'X-Token': { required: true }, 'x-token': {} }) }),
      doc({ '200': resp({ 'X-Token': { required: 'true' } }) }),
      doc({ '200': resp({ 'X-Token': { $ref: '#/components/headers/Token' } }) }),
      doc({ '200': { $ref: '#/components/responses/Success' } }),
    ];
    for (const after of invalid) {
      expect(compare(doc({ '200': resp({ 'X-Token': { required: true } }) }), after)).toEqual({
        validatorVersion: OPENAPI_RESPONSE_REQUIRED_HEADERS_VERSION,
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }
  });
});
