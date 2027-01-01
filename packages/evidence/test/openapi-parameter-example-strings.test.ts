import { describe, expect, it } from 'vitest';
import {
  OPENAPI_PARAMETER_EXAMPLE_STRINGS_VERSION,
  compareOpenApiParameterExampleStrings,
} from '../src/openapi-parameter-example-strings.js';

const doc = (paths: unknown) => ({ openapi: '3.0.3', paths });
const param = (
  name: string,
  location: string,
  minLength = 0,
  maxLength?: number,
  examples?: unknown,
) => ({
  name,
  in: location,
  schema: { type: 'string', minLength, ...(maxLength === undefined ? {} : { maxLength }) },
  ...(examples === undefined ? {} : { examples }),
});
const compare = (a: unknown, b: unknown) => compareOpenApiParameterExampleStrings(a, b);
const path = (parameters: unknown[], operation: unknown[] = []) => ({
  '/items': { parameters, get: { parameters: operation, responses: {} } },
});

describe('offline OpenAPI retained parameter string examples', () => {
  it('counts astral characters as one code point and reports an exceeded maximum without values', () => {
    const before = doc(path([param('q', 'query', 0, 4, { sample: { value: '🧭ab' } })]));
    const after = doc(path([param('q', 'query', 0, 2, { sample: { value: '🧭ab' } })]));
    expect(compare(before, after).diagnostics).toEqual([
      {
        code: 'parameter-example-max-length',
        path: '/items',
        method: 'get',
        parameter: 'q',
        location: 'query',
        exampleName: 'sample',
        observedLength: 3,
        bound: 2,
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(JSON.stringify(compare(before, after))).not.toContain('🧭');
  });

  it('counts combining marks separately and observes exact inclusive boundaries', () => {
    const example = { sample: { value: 'e\u0301' } };
    expect(
      compare(
        doc(path([param('q', 'query', 1, 2, example)])),
        doc(path([param('q', 'query', 3, 3, example)])),
      ).diagnostics,
    ).toMatchObject([{ code: 'parameter-example-min-length', observedLength: 2, bound: 3 }]);
    expect(
      compare(
        doc(path([param('q', 'query', 0, 3, example)])),
        doc(path([param('q', 'query', 0, 2, example)])),
      ).diagnostics,
    ).toEqual([]);
  });

  it('uses operation parameters as overrides and folds header names when matching', () => {
    const before = doc(
      path([param('X-Trace', 'header', 0, 12, { retained: { value: 'long-value' } })]),
    );
    const after = doc(
      path(
        [param('X-Trace', 'header', 0, 20, { retained: { value: 'long-value' } })],
        [param('x-trace', 'header', 0, 4, { retained: { value: 'long-value' } })],
      ),
    );
    expect(compare(before, after).diagnostics).toMatchObject([
      {
        code: 'parameter-example-max-length',
        parameter: 'x-trace',
        location: 'header',
        observedLength: 10,
        bound: 4,
      },
    ]);
  });

  it('keeps identical parameter names in distinct locations separate', () => {
    const old = doc(
      path([
        param('id', 'query', 0, 9, { sample: { value: '12345' } }),
        param('id', 'path', 0, 9, { sample: { value: '12345' } }),
      ]),
    );
    const current = doc(
      path([
        param('id', 'query', 0, 4, { sample: { value: '12345' } }),
        param('id', 'path', 0, 9, { sample: { value: '12345' } }),
      ]),
    );
    expect(compare(old, current).diagnostics).toMatchObject([
      { location: 'query', parameter: 'id' },
    ]);
  });

  it('skips referenced examples and does not infer success from missing coverage', () => {
    const old = doc(
      path([
        param('q', 'query', 0, 8, {
          external: { $ref: 'https://example.invalid/sample' },
          retained: { value: 'long-value' },
        }),
      ]),
    );
    const after = doc(
      path([
        param('q', 'query', 0, 4, {
          external: { $ref: 'https://example.invalid/sample' },
        }),
      ]),
    );
    expect(compare(old, after)).toEqual({
      validatorVersion: OPENAPI_PARAMETER_EXAMPLE_STRINGS_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('reports only newly violated bounds and makes unsupported parameter references inconclusive', () => {
    const old = doc(path([param('q', 'query', 0, 4, { sample: { value: 'long-value' } })]));
    const current = doc(path([param('q', 'query', 0, 3, { sample: { value: 'long-value' } })]));
    expect(compare(old, current).diagnostics).toEqual([]);
    const ref = doc(path([{ $ref: '#/components/parameters/Query' }]));
    expect(compare(old, ref).diagnostics).toEqual([{ code: 'inconclusive' }]);
  });
});
