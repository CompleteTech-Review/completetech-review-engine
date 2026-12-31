import { describe, expect, it } from 'vitest';
import { compareOpenApiNestedRequiredProperties } from '../src/openapi-nested-required-properties.js';

const object = (required: string[] = [], properties: Record<string, unknown> = {}) => ({
  type: 'object',
  properties,
  required,
});
const operation = (schema: unknown) => ({
  requestBody: { content: { 'application/json': { schema } } },
});
const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const compare = (before: unknown, after: unknown) =>
  compareOpenApiNestedRequiredProperties(before, after);

describe('offline OpenAPI nested required property delta', () => {
  it('reports required changes at multiple retained levels with escaped JSON Pointers', () => {
    const before = doc({
      '/records': {
        post: operation(
          object(['profile'], {
            profile: object([], { 'a/b~c': { type: 'string' } }),
          }),
        ),
      },
    });
    const after = doc({
      '/records': {
        post: operation(
          object(['profile'], {
            profile: object(['a/b~c'], { 'a/b~c': { type: 'string' } }),
          }),
        ),
      },
    });
    expect(compare(before, after)).toMatchObject({
      status: 'complete',
      diagnostics: [
        {
          code: 'new-required-nested-request-property',
          path: '/records',
          method: 'post',
          pointer: '/profile/a~1b~0c',
          property: 'a/b~c',
          requiredness: 'unconditional',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('marks nested requirements conditional under optional parents and skips new optional objects', () => {
    const before = doc({
      '/records': {
        post: operation(object([], { profile: object([], { name: { type: 'string' } }) })),
      },
    });
    const after = doc({
      '/records': {
        post: operation(
          object([], {
            profile: object(['name'], { name: { type: 'string' } }),
            newGroup: object(['token'], { token: { type: 'string' } }),
          }),
        ),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([
      {
        pointer: '/profile/name',
        requiredness: 'conditional-on-parent',
      },
    ]);
  });

  it('keeps same-named children separate by parent path and ignores relaxed constraints', () => {
    const before = doc({
      '/records': {
        post: operation(
          object(['left', 'right'], {
            left: object([], { code: { type: 'string', minLength: 8 } }),
            right: object([], { code: { type: 'string', maxLength: 32 } }),
          }),
        ),
      },
    });
    const after = doc({
      '/records': {
        post: operation(
          object(['left', 'right'], {
            left: object(['code'], { code: { type: 'string', minLength: 2 } }),
            right: object([], { code: { type: 'string', maxLength: 64 } }),
          }),
        ),
      },
    });
    expect(compare(before, after).diagnostics).toMatchObject([{ pointer: '/left/code' }]);
  });

  it('is inconclusive for references, composition, incomplete parent shapes, and depth exhaustion', () => {
    const baseSchema = object([], { group: object([], { child: { type: 'string' } }) });
    const base = doc({ '/records': { post: operation(baseSchema) } });
    const unsupported = [
      object([], { group: { $ref: '#/components/schemas/Group' } }),
      object([], { group: { allOf: [object()] } }),
      object([], { group: object(['absent'], {}) }),
    ];
    for (const schema of unsupported) {
      expect(compare(base, doc({ '/records': { post: operation(schema) } }))).toMatchObject({
        status: 'inconclusive',
        diagnostics: [{ code: 'inconclusive' }],
      });
    }

    let deep: unknown = { type: 'string' };
    for (let i = 0; i < 14; i++) deep = object([], { next: deep });
    expect(() => compare(doc({}), doc({ '/records': { post: operation(deep) } }))).toThrow(
      'invalid or oversized input',
    );
  });
});
