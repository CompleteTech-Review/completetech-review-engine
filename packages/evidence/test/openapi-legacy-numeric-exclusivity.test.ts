import { describe, expect, it } from 'vitest';
import { compareOpenApiResponseNumberBounds } from '../src/openapi-response-number-bounds.js';

const doc = (openapi: string, value: Record<string, unknown>) => ({
  openapi,
  paths: {
    '/items': {
      get: {
        responses: {
          '200': {
            description: 'OK',
            content: {
              'application/json': {
                schema: { type: 'object', properties: { value: { type: 'number', ...value } } },
              },
            },
          },
        },
      },
    },
  },
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseNumberBounds(before, after);
const inconclusive = {
  validatorVersion: '1.0.0',
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('OpenAPI 3.0 boolean numeric exclusivity', () => {
  it('compares equivalent 3.0 and 3.1 exclusive endpoints in both migration directions', () => {
    const legacy = doc('3.0.3', { minimum: -4, exclusiveMinimum: true, maximum: 8 });
    const modern = doc('3.1.0', { exclusiveMinimum: -4, maximum: 8 });
    expect(compare(legacy, modern)).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(compare(modern, legacy)).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('reports only widening when migrating either direction', () => {
    const oldLegacy = doc('3.0.3', { minimum: -4, exclusiveMinimum: true });
    const newModern = doc('3.1.0', { minimum: -4 });
    const oldModern = doc('3.1.0', { exclusiveMaximum: -2 });
    const newLegacy = doc('3.0.3', { maximum: -2, exclusiveMaximum: false });
    expect(compare(oldLegacy, newModern).diagnostics).toEqual([
      expect.objectContaining({
        code: 'relaxed-response-number-bound',
        bound: 'minimum',
        before: { value: -4, exclusive: true },
        after: { value: -4, exclusive: false },
        evidenceLevel: 'static_tool',
      }),
    ]);
    expect(compare(oldModern, newLegacy).diagnostics).toEqual([
      expect.objectContaining({
        code: 'relaxed-response-number-bound',
        bound: 'maximum',
        before: { value: -2, exclusive: true },
        after: { value: -2, exclusive: false },
      }),
    ]);
  });

  it('treats absent and false flags as inclusive and reports removed endpoints', () => {
    expect(
      compare(doc('3.0.3', { minimum: 0 }), doc('3.0.3', { minimum: 0, exclusiveMinimum: false })),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
    expect(
      compare(
        doc('3.0.3', { minimum: 0, exclusiveMinimum: true }),
        doc('3.0.3', { exclusiveMinimum: false }),
      ).diagnostics,
    ).toEqual([
      expect.objectContaining({
        code: 'removed-response-number-bound',
        bound: 'minimum',
        before: { value: 0, exclusive: true },
      }),
    ]);
  });

  it('keeps equal exclusive endpoints contradictory and requires a true flag companion', () => {
    for (const invalid of [
      doc('3.0.3', { minimum: 2, maximum: 2, exclusiveMinimum: true }),
      doc('3.0.3', { exclusiveMinimum: true }),
      doc('3.0.3', { minimum: 2, exclusiveMinimum: 2 }),
      doc('3.1.0', { minimum: 2, exclusiveMinimum: true }),
      doc('3.0.3', { minimum: 2, exclusiveMinimum: true, maximum: 1 }),
    ]) {
      expect(compare(doc('3.1.0', { minimum: 0 }), invalid)).toEqual(inconclusive);
      expect(compare(invalid, doc('3.1.0', { minimum: 0 }))).toEqual(inconclusive);
    }
  });
});
