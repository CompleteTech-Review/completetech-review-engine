import { describe, expect, it } from 'vitest';
import {
  OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
  compareOpenApiResponseDiscriminators,
} from '../src/openapi-response-discriminator.js';

const ref = (name: string) => `#/components/schemas/${name}`;

const defaultSchemas = () => ({
  Card: { type: 'object', properties: { kind: { type: 'string' } } },
  Bank: { type: 'object', properties: { kind: { type: 'string' } } },
  Wallet: { type: 'object', properties: { kind: { type: 'string' } } },
});

const unionResponse = (
  alternatives: readonly string[],
  propertyName: string,
  mapping: Record<string, string>,
  mediaType = 'application/json',
) => ({
  description: 'Response',
  content: {
    [mediaType]: {
      schema: {
        oneOf: alternatives.map((name) => ({
          $ref:
            name.startsWith('#') || name.includes('://') || name.startsWith('.') ? name : ref(name),
        })),
        discriminator: {
          propertyName,
          mapping,
        },
      },
    },
  },
});

const doc = (
  paths: unknown,
  schemas: Record<string, unknown> = defaultSchemas(),
  openapi = '3.0.3',
) => ({
  openapi,
  paths,
  components: { schemas },
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiResponseDiscriminators(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI response discriminator comparison', () => {
  it('returns complete with no diagnostics for unchanged controls', () => {
    const spec = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              card: ref('Card'),
              bank: ref('Bank'),
            }),
          },
        },
      },
    });
    expect(compare(spec, spec)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('treats equivalent reordering of oneOf, mapping, paths, statuses and media types as unchanged', () => {
    const before = doc({
      '/b': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              card: ref('Card'),
              bank: ref('Bank'),
            }),
          },
        },
      },
      '/a': {
        post: {
          responses: {
            '201': unionResponse(
              ['Bank', 'Wallet'],
              'kind',
              {
                bank: ref('Bank'),
                wallet: ref('Wallet'),
              },
              'application/problem+json',
            ),
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              card: ref('Card'),
              bank: ref('Bank'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/a': {
        post: {
          responses: {
            '200': unionResponse(
              ['Bank', 'Card'],
              'kind',
              {
                bank: ref('Bank'),
                card: ref('Card'),
              },
              'APPLICATION/JSON',
            ),
            '201': unionResponse(
              ['Wallet', 'Bank'],
              'kind',
              {
                wallet: ref('Wallet'),
                bank: ref('Bank'),
              },
              'Application/Problem+Json',
            ),
          },
        },
      },
      '/b': {
        get: {
          responses: {
            '200': unionResponse(['Bank', 'Card'], 'kind', {
              bank: ref('Bank'),
              card: ref('Card'),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('flags a removed discriminator value even when the alternative remains in oneOf', () => {
    const before = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              card: ref('Card'),
              bank: ref('Bank'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              card: ref('Card'),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-discriminator-value',
          path: '/payments',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          discriminatorValue: 'bank',
          previousRef: ref('Bank'),
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('flags a retained discriminator value remapped while alternatives list is unchanged', () => {
    const before = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              card: ref('Card'),
              bank: ref('Bank'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              card: ref('Bank'),
              bank: ref('Card'),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'remapped-discriminator-value',
          path: '/payments',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          discriminatorValue: 'bank',
          previousRef: ref('Bank'),
          currentRef: ref('Card'),
          evidenceLevel: 'static_tool',
        },
        {
          code: 'remapped-discriminator-value',
          path: '/payments',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          discriminatorValue: 'card',
          previousRef: ref('Card'),
          currentRef: ref('Bank'),
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('flags a changed discriminator propertyName without cross-comparing mappings', () => {
    const before = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              card: ref('Card'),
              bank: ref('Bank'),
            }),
          },
        },
      },
    });
    const after = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'paymentType', {
              credit_card: ref('Card'),
              wire: ref('Bank'),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'changed-discriminator-property',
          path: '/payments',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          previousPropertyName: 'kind',
          currentPropertyName: 'paymentType',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('supports multiple discriminator values pointing at the same component', () => {
    const before = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              credit_card: ref('Card'),
              debit_card: ref('Card'),
              bank: ref('Bank'),
            }),
          },
        },
      },
    });
    expect(compare(before, before)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
      status: 'complete',
      diagnostics: [],
    });

    const after = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              credit_card: ref('Card'),
              debit_card: ref('Bank'),
              bank: ref('Bank'),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'remapped-discriminator-value',
          path: '/payments',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          discriminatorValue: 'debit_card',
          previousRef: ref('Card'),
          currentRef: ref('Bank'),
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('isolates response statuses and media types and ignores added values or removed operations', () => {
    const before = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              card: ref('Card'),
              bank: ref('Bank'),
            }),
            '201': unionResponse(['Card', 'Wallet'], 'kind', {
              card: ref('Card'),
              wallet: ref('Wallet'),
            }),
          },
        },
        delete: {
          responses: {
            '200': unionResponse(['Card'], 'kind', { card: ref('Card') }),
          },
        },
      },
    });
    const after = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank', 'Wallet'], 'kind', {
              card: ref('Card'),
              bank: ref('Bank'),
              wallet: ref('Wallet'),
            }),
            '201': unionResponse(['Card', 'Bank'], 'kind', {
              card: ref('Card'),
              bank: ref('Bank'),
            }),
          },
        },
      },
    });
    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-discriminator-value',
          path: '/payments',
          method: 'get',
          status: '201',
          mediaType: 'application/json',
          discriminatorValue: 'wallet',
          previousRef: ref('Wallet'),
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('returns inconclusive when a mapping target is not in declared oneOf alternatives', () => {
    const before = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {
              card: ref('Card'),
              bank: ref('Bank'),
              wallet: ref('Wallet'),
            }),
          },
        },
      },
    });
    expect(compare(before, before)).toEqual(inconclusive);
  });

  it('returns inconclusive for implicit discriminator mappings (missing or empty mapping)', () => {
    const implicit = doc({
      '/payments': {
        get: {
          responses: {
            '200': {
              description: 'Response',
              content: {
                'application/json': {
                  schema: {
                    oneOf: [{ $ref: ref('Card') }, { $ref: ref('Bank') }],
                    discriminator: { propertyName: 'kind' },
                  },
                },
              },
            },
          },
        },
      },
    });
    const emptyMapping = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Bank'], 'kind', {}),
          },
        },
      },
    });
    expect(compare(implicit, implicit)).toEqual(inconclusive);
    expect(compare(emptyMapping, emptyMapping)).toEqual(inconclusive);
  });

  it('returns inconclusive for unresolved, external and malformed references', () => {
    const cases = [
      // Unresolved local component
      doc({
        '/payments': {
          get: {
            responses: {
              '200': unionResponse(['Card', 'Missing'], 'kind', {
                card: ref('Card'),
                missing: ref('Missing'),
              }),
            },
          },
        },
      }),
      // External HTTP ref
      doc({
        '/payments': {
          get: {
            responses: {
              '200': unionResponse(['https://example.com/schemas/Card.json'], 'kind', {
                card: 'https://example.com/schemas/Card.json',
              }),
            },
          },
        },
      }),
      // Relative file ref
      doc({
        '/payments': {
          get: {
            responses: {
              '200': unionResponse(['./Card.json#/Card'], 'kind', {
                card: './Card.json#/Card',
              }),
            },
          },
        },
      }),
      // Malformed shorthand name in mapping
      doc({
        '/payments': {
          get: {
            responses: {
              '200': unionResponse(['Card'], 'kind', {
                card: 'Card',
              }),
            },
          },
        },
      }),
      // Malformed pointer path
      doc({
        '/payments': {
          get: {
            responses: {
              '200': unionResponse(['#/definitions/Card'], 'kind', {
                card: '#/definitions/Card',
              }),
            },
          },
        },
      }),
      // Extra pointer segment
      doc({
        '/payments': {
          get: {
            responses: {
              '200': unionResponse(['#/components/schemas/Card/extra'], 'kind', {
                card: '#/components/schemas/Card/extra',
              }),
            },
          },
        },
      }),
      // Chained $ref inside components.schemas
      doc(
        {
          '/payments': {
            get: {
              responses: {
                '200': unionResponse(['Alias'], 'kind', {
                  alias: ref('Alias'),
                }),
              },
            },
          },
        },
        { Alias: { $ref: ref('Card') }, Card: { type: 'object' } },
      ),
    ];

    for (const bad of cases) {
      expect(compare(bad, bad)).toEqual(inconclusive);
    }
  });

  it('returns inconclusive for ambiguous shapes and duplicate alternatives', () => {
    const anyOfDoc = doc({
      '/payments': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: {
                    anyOf: [{ $ref: ref('Card') }, { $ref: ref('Bank') }],
                    discriminator: {
                      propertyName: 'kind',
                      mapping: { card: ref('Card'), bank: ref('Bank') },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const noDiscriminator = doc({
      '/payments': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: {
                    oneOf: [{ $ref: ref('Card') }, { $ref: ref('Bank') }],
                  },
                },
              },
            },
          },
        },
      },
    });
    const duplicateAlt = doc({
      '/payments': {
        get: {
          responses: {
            '200': unionResponse(['Card', 'Card'], 'kind', { card: ref('Card') }),
          },
        },
      },
    });
    const extraKeyword = doc({
      '/payments': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: {
                    oneOf: [{ $ref: ref('Card') }],
                    nullable: true,
                    discriminator: {
                      propertyName: 'kind',
                      mapping: { card: ref('Card') },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const inlineAlt = doc({
      '/payments': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: {
                    oneOf: [{ type: 'object' }],
                    discriminator: {
                      propertyName: 'kind',
                      mapping: { card: ref('Card') },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const duplicateCaseMedia = doc({
      '/payments': {
        get: {
          responses: {
            '200': {
              content: {
                'application/json': {
                  schema: {
                    oneOf: [{ $ref: ref('Card') }],
                    discriminator: { propertyName: 'kind', mapping: { card: ref('Card') } },
                  },
                },
                'APPLICATION/JSON': {
                  schema: {
                    oneOf: [{ $ref: ref('Card') }],
                    discriminator: { propertyName: 'kind', mapping: { card: ref('Card') } },
                  },
                },
              },
            },
          },
        },
      },
    });

    for (const bad of [
      anyOfDoc,
      noDiscriminator,
      duplicateAlt,
      extraKeyword,
      inlineAlt,
      duplicateCaseMedia,
    ]) {
      expect(compare(bad, bad)).toEqual(inconclusive);
    }
  });

  it('produces deterministic sorted diagnostics and supports OpenAPI 3.1.x', () => {
    const before = doc(
      {
        '/z': {
          post: {
            responses: {
              '200': unionResponse(['Card', 'Bank'], 'kind', {
                b: ref('Bank'),
                a: ref('Card'),
              }),
            },
          },
        },
        '/a': {
          get: {
            responses: {
              '200': unionResponse(['Card', 'Bank'], 'kind', {
                b: ref('Bank'),
                a: ref('Card'),
              }),
            },
          },
        },
      },
      defaultSchemas(),
      '3.1.0',
    );
    const after = doc(
      {
        '/z': {
          post: {
            responses: {
              '200': unionResponse(['Card', 'Bank'], 'kind', {
                b: ref('Card'),
              }),
            },
          },
        },
        '/a': {
          get: {
            responses: {
              '200': unionResponse(['Card', 'Bank'], 'kind', {
                a: ref('Bank'),
              }),
            },
          },
        },
      },
      defaultSchemas(),
      '3.1.0',
    );
    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'remapped-discriminator-value',
          path: '/a',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          discriminatorValue: 'a',
          previousRef: ref('Card'),
          currentRef: ref('Bank'),
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-discriminator-value',
          path: '/a',
          method: 'get',
          status: '200',
          mediaType: 'application/json',
          discriminatorValue: 'b',
          previousRef: ref('Bank'),
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-discriminator-value',
          path: '/z',
          method: 'post',
          status: '200',
          mediaType: 'application/json',
          discriminatorValue: 'a',
          previousRef: ref('Card'),
          evidenceLevel: 'static_tool',
        },
        {
          code: 'remapped-discriminator-value',
          path: '/z',
          method: 'post',
          status: '200',
          mediaType: 'application/json',
          discriminatorValue: 'b',
          previousRef: ref('Bank'),
          currentRef: ref('Card'),
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('throws on cyclic, oversized or non-JSON inputs and does not mutate frozen inputs', () => {
    const cyclic: Record<string, unknown> = { openapi: '3.0.3', paths: {} };
    cyclic.self = cyclic;
    expect(() => compare(cyclic, cyclic)).toThrow('invalid or oversized input');

    const longString = 'a'.repeat(513);
    expect(() =>
      compare({ openapi: longString, paths: {} }, { openapi: '3.0.3', paths: {} }),
    ).toThrow('invalid or oversized input');

    const frozen = Object.freeze({
      openapi: '3.0.3',
      components: Object.freeze({
        schemas: Object.freeze({
          Card: Object.freeze({ type: 'object' }),
        }),
      }),
      paths: Object.freeze({
        '/payments': Object.freeze({
          get: Object.freeze({
            responses: Object.freeze({
              '200': Object.freeze({
                content: Object.freeze({
                  'application/json': Object.freeze({
                    schema: Object.freeze({
                      oneOf: Object.freeze([Object.freeze({ $ref: ref('Card') })]),
                      discriminator: Object.freeze({
                        propertyName: 'kind',
                        mapping: Object.freeze({ card: ref('Card') }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    });
    expect(compare(frozen, frozen)).toEqual({
      validatorVersion: OPENAPI_RESPONSE_DISCRIMINATOR_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });
});
