import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  OPENAPI_REQUEST_ARRAY_EXAMPLE_FIT_VERSION,
  compareOpenApiRequestArrayExampleFit,
} from '../src/openapi-request-array-example-fit.js';

const doc = (media: Record<string, unknown>, method = 'post') => ({
  openapi: '3.1.0',
  paths: { '/items': { [method]: { requestBody: { content: { 'application/json': media } } } } },
});
const media = (schema: unknown, examples: Record<string, unknown>, example?: unknown) => ({
  schema,
  examples,
  ...(example === undefined ? {} : { example }),
});
const schema = (uniqueItems?: boolean) => ({
  type: 'array',
  items: {},
  ...(uniqueItems === undefined ? {} : { uniqueItems }),
});
const compare = compareOpenApiRequestArrayExampleFit;

describe('OpenAPI request array example fit', () => {
  it('reports retained singular and named examples newly rejected by uniqueItems', () => {
    const examples = { named: { value: [1, { b: 2, a: [true] }, { a: [true], b: 2 }] } };
    expect(
      compare(
        doc(media(schema(false), examples, ['x', 'x'])),
        doc(media(schema(true), examples, ['x', 'x'])),
      ),
    ).toEqual({
      validatorVersion: OPENAPI_REQUEST_ARRAY_EXAMPLE_FIT_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'duplicate-request-array-example',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          exampleKey: 'example',
          duplicateIndices: [0, 1],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'duplicate-request-array-example',
          path: '/items',
          method: 'post',
          mediaType: 'application/json',
          exampleKey: 'named',
          duplicateIndices: [1, 2],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('uses JSON equality with numeric equivalence and type distinctions', () => {
    const result = compare(
      doc(media(schema(), { sample: { value: [1, { x: 1 }, [1], true, '1'] } })),
      doc(media(schema(true), { sample: { value: [1, { x: 1.0 }, [1], true, '1'] } })),
    );
    expect(result.diagnostics).toEqual([]);
    expect(
      compare(
        doc(media(schema(), { sample: { value: [1, { x: 1 }, [1], true, '1', { x: 1 }] } })),
        doc(media(schema(true), { sample: { value: [1, { x: 1.0 }, [1], true, '1', { x: 1 }] } })),
      ).diagnostics[0],
    ).toMatchObject({ duplicateIndices: [1, 5] });
  });

  it('requires old uniqueness acceptance and an unchanged retained example', () => {
    const old = media(schema(false), { kept: { value: [1, 1] }, changed: { value: [2, 2] } });
    const next = media(schema(true), { kept: { value: [1, 1] }, changed: { value: [2, 3] } });
    expect(
      compare(doc(old), doc(next)).diagnostics.map((d) => 'exampleKey' in d && d.exampleKey),
    ).toEqual(['kept']);
    expect(
      compare(
        doc(media(schema(true), { preexisting: { value: [3, 3] } })),
        doc(media(schema(true), { preexisting: { value: [3, 3] } })),
      ).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        doc(media(schema(), { clean: { value: [1, 1] } })),
        doc(media(schema(), { clean: { value: [1, 1] } })),
      ).diagnostics,
    ).toEqual([]);
  });

  it('ignores changed operations, non-JSON media, and absent examples', () => {
    const old = doc(media(schema(), { sample: { value: [1, 1] } }));
    expect(
      compare(old, doc(media(schema(true), { sample: { value: [1, 1] } }), 'put')).diagnostics,
    ).toEqual([]);
    expect(
      compare(old, { openapi: '3.1.0', paths: { '/items': { post: {} } } }).diagnostics,
    ).toEqual([]);
    expect(
      compare(
        doc({ schema: schema(), example: [1, 1] }),
        doc({ schema: schema(true), example: [1, 1] }),
      ).diagnostics,
    ).toHaveLength(1);
  });

  it('returns inconclusive for composition and oversized values without exposing payloads', () => {
    const unsupported = doc(
      media({ allOf: [schema(true)] }, { private: { value: ['secret', 'secret'] } }),
    );
    expect(compare(unsupported, unsupported)).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'inconclusive' }],
    });
    const huge = Array.from({ length: 101 }, (_, i) => i);
    expect(
      compare(
        doc(media(schema(), { sample: { value: huge } })),
        doc(media(schema(true), { sample: { value: huge } })),
      ),
    ).toMatchObject({ status: 'inconclusive' });
    expect(JSON.stringify(compare(unsupported, unsupported))).not.toContain('secret');
  });

  it('replays the local corpus and scores exact witnesses, with unknowns separate', () => {
    const corpus = JSON.parse(
      readFileSync(
        new URL(
          '../../../fixtures/evaluation/openapi-request-array-example-fit-v1/corpus.json',
          import.meta.url,
        ),
        'utf8',
      ),
    ) as {
      cases: {
        id: string;
        before: unknown;
        after: unknown;
        labels:
          | {
              path: string;
              method: string;
              mediaType: string;
              exampleKey: string;
              duplicateIndices: readonly number[];
            }[]
          | null;
      }[];
    };
    const counts = { tp: 0, fp: 0, fn: 0, unknown: 0, clean: 0 };
    for (const item of corpus.cases) {
      const result = compare(item.before, item.after);
      if (item.labels === null || result.status !== 'complete') {
        counts.unknown++;
        continue;
      }
      const key = (x: {
        path: string;
        method: string;
        mediaType: string;
        exampleKey: string;
        duplicateIndices: readonly number[];
      }) => JSON.stringify([x.path, x.method, x.mediaType, x.exampleKey, x.duplicateIndices]);
      const expected = new Set(item.labels.map(key));
      const actual = new Set(
        result.diagnostics.flatMap((d) => ('exampleKey' in d ? [key(d)] : [])),
      );
      counts.tp += [...actual].filter((x) => expected.has(x)).length;
      counts.fp += [...actual].filter((x) => !expected.has(x)).length;
      counts.fn += [...expected].filter((x) => !actual.has(x)).length;
      if (expected.size === 0) counts.clean++;
    }
    expect(counts).toEqual({ tp: 2, fp: 0, fn: 0, unknown: 1, clean: 1 });
  });
});
