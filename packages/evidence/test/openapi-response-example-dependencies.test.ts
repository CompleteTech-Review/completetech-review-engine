import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_EXAMPLE_DEPENDENCIES_VERSION,
  compareOpenApiResponseExampleDependencies,
} from '../src/openapi-response-example-dependencies.js';

const example = { value: { audit: false, count: 0, note: null } };
const schema = (dependentRequired: Record<string, unknown> = {}, required: unknown = []) => ({
  type: 'object',
  properties: {
    audit: { type: 'boolean' },
    count: { type: 'integer' },
    note: { type: 'null' },
    receipt: { type: 'string' },
  },
  required,
  dependentRequired,
});
const doc = (
  dependencies: Record<string, unknown> = {},
  options: {
    status?: string;
    value?: unknown;
    oldRequired?: unknown;
    newRequired?: unknown;
    oldDependencies?: Record<string, unknown>;
    composition?: Record<string, unknown>;
  } = {},
) => {
  const make = (schemaValue: unknown, value: unknown) => ({
    description: 'ok',
    content: { 'application/json': { schema: schemaValue, examples: { retained: { value } } } },
  });
  const operation = (response: unknown) => ({
    get: { responses: { [options.status ?? '200']: response } },
  });
  return [
    {
      openapi: '3.1.0',
      paths: {
        '/x': operation(
          make(
            schema(options.oldDependencies, options.oldRequired),
            options.value ?? example.value,
          ),
        ),
      },
    },
    {
      openapi: '3.1.0',
      paths: {
        '/x': operation(
          make(schema(dependencies, options.newRequired), options.value ?? example.value),
        ),
      },
    },
  ] as const;
};
const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseExampleDependencies(before, after);
const expected = (trigger: string, property: string) => ({
  code: 'missing-dependent-required-response-property',
  path: '/x',
  method: 'get',
  status: '200',
  mediaType: 'application/json',
  exampleName: 'retained',
  trigger,
  property,
  evidenceLevel: 'static_tool',
});
type MutableDoc = {
  paths: {
    '/x': {
      get: {
        responses: Record<
          string,
          {
            content: {
              'application/json': {
                schema: Record<string, unknown>;
                examples: Record<string, unknown>;
              };
            };
          }
        >;
      };
    };
  };
};

describe('offline OpenAPI response example dependencies', () => {
  it('reports missing companions for multiple triggers, including false, zero and null values', () => {
    const [before, after] = doc({ audit: ['receipt'], count: ['receipt'], note: ['receipt'] });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_EXAMPLE_DEPENDENCIES_VERSION,
      status: 'complete',
      diagnostics: [
        expected('audit', 'receipt'),
        expected('count', 'receipt'),
        expected('note', 'receipt'),
      ],
    });
  });
  it('handles reciprocal dependencies and distinguishes them from ordinary required fields', () => {
    const [before, after] = doc(
      { receipt: ['audit'], audit: ['receipt'] },
      { value: { audit: false }, oldRequired: [], newRequired: ['count'] },
    );
    expect(compare(before, after).diagnostics).toEqual([expected('audit', 'receipt')]);
    const [ordinaryBefore, ordinaryAfter] = doc({}, { newRequired: ['receipt'] });
    expect(compare(ordinaryBefore, ordinaryAfter).diagnostics).toEqual([]);
  });
  it('ignores absent triggers, satisfied dependencies, renamed or changed examples, other statuses, and old violations', () => {
    const [before, after] = doc({ audit: ['receipt'] }, { value: { count: 0 } });
    expect(compare(before, after).diagnostics).toEqual([]);
    const [satisfiedBefore, satisfiedAfter] = doc(
      { audit: ['receipt'] },
      { value: { audit: false, receipt: 'r' } },
    );
    expect(compare(satisfiedBefore, satisfiedAfter).diagnostics).toEqual([]);
    const [oldBad, stillBad] = doc(
      { audit: ['receipt'] },
      { oldDependencies: { audit: ['receipt'] } },
    );
    expect(compare(oldBad, stillBad).diagnostics).toEqual([]);
    const [wrongStatusBefore, wrongStatusAfter] = doc({ audit: ['receipt'] });
    const moved = structuredClone(wrongStatusAfter) as MutableDoc;
    moved.paths['/x'].get.responses['201'] = moved.paths['/x'].get.responses['200']!;
    delete moved.paths['/x'].get.responses['200'];
    expect(compare(wrongStatusBefore, moved).diagnostics).toEqual([]);
  });
  it('matches examples independent of declaration order and omits changed values', () => {
    const [before, after] = doc({ audit: ['receipt'] });
    const reorderedBefore = structuredClone(before) as MutableDoc;
    const reorderedAfter = structuredClone(after) as typeof reorderedBefore;
    const oldEx =
      reorderedBefore.paths['/x'].get.responses['200']!.content['application/json'].examples;
    const newEx =
      reorderedAfter.paths['/x'].get.responses['200']!.content['application/json'].examples;
    reorderedBefore.paths['/x'].get.responses['200']!.content['application/json'].examples = {
      ...oldEx,
      a: { value: { unrelated: 1 } },
    };
    reorderedAfter.paths['/x'].get.responses['200']!.content['application/json'].examples = {
      a: { value: { unrelated: 1 } },
      ...newEx,
    };
    expect(compare(reorderedBefore, reorderedAfter).diagnostics).toEqual([
      expected('audit', 'receipt'),
    ]);
    const changed = structuredClone(after) as typeof reorderedAfter;
    changed.paths['/x'].get.responses['200']!.content['application/json'].examples.retained = {
      value: { audit: true, count: 0, note: null },
    };
    expect(compare(before, changed).diagnostics).toEqual([]);
  });
  it('returns inconclusive for malformed dependency lists, references and compositions', () => {
    const [before, after] = doc({ audit: 'receipt' });
    expect(compare(before, after).status).toBe('inconclusive');
    const refDoc = structuredClone(after) as MutableDoc;
    refDoc.paths['/x'].get.responses['200']!.content['application/json'].schema.$ref = '#/A';
    expect(compare(refDoc, refDoc).status).toBe('inconclusive');
    const composed = structuredClone(after) as MutableDoc;
    composed.paths['/x'].get.responses['200']!.content['application/json'].schema.anyOf = [];
    expect(compare(before, composed).status).toBe('inconclusive');
  });
  it('throws on oversized or cyclic decoded graphs', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => compare(cyclic, {})).toThrow('invalid or oversized input');
  });
});
