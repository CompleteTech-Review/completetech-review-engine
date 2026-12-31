import { describe, expect, it } from 'vitest';
import {
  OPENAPI_SERVER_VARIABLE_CHOICES_VERSION,
  compareOpenApiServerVariableChoices,
} from '../src/openapi-server-variable-choices.js';

const server = (
  url: string,
  variables?: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) => ({
  url,
  ...(variables === undefined ? {} : { variables }),
  ...extra,
});

const doc = (
  options: {
    openapi?: string;
    servers?: unknown;
    paths?: Record<string, unknown>;
  } = {},
) => ({
  openapi: options.openapi ?? '3.0.3',
  ...(options.servers === undefined ? {} : { servers: options.servers }),
  paths: options.paths ?? {},
});

const compare = (before: unknown, after: unknown) =>
  compareOpenApiServerVariableChoices(before, after);

const inconclusive = {
  validatorVersion: OPENAPI_SERVER_VARIABLE_CHOICES_VERSION,
  status: 'inconclusive',
  diagnostics: [{ code: 'inconclusive' }],
};

describe('offline OpenAPI server variable choices', () => {
  it('reports removed choices with counts and variable identity without echoing enum values or URLs', () => {
    const before = doc({
      openapi: '3.1.0',
      servers: [
        server('https://{env}.internal-secret-host.example/{version}', {
          env: { default: 'prod-secret', enum: ['prod-secret', 'stage-secret', 'qa-secret'] },
          version: { default: 'v1', enum: ['v1', 'v2'] },
        }),
      ],
    });
    const after = doc({
      openapi: '3.1.0',
      servers: [
        server('https://{env}.internal-secret-host.example/{version}', {
          env: { default: 'prod-secret', enum: ['prod-secret', 'canary-secret'] },
          version: { default: 'v1', enum: ['v1', 'v2'] },
        }),
      ],
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_SERVER_VARIABLE_CHOICES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-server-variable-choices',
          scope: { kind: 'document' },
          variable: 'env',
          beforeCount: 3,
          afterCount: 2,
          removedCount: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });

    const serialized = JSON.stringify(result);
    for (const secret of [
      'internal-secret-host.example',
      'https://',
      'prod-secret',
      'stage-secret',
      'qa-secret',
      'canary-secret',
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('tracks multiple templates with the same variable independently in deterministic order', () => {
    const before = doc({
      servers: [
        server('https://b.example/{region}', {
          region: { default: 'us', enum: ['us', 'eu', 'ap'] },
        }),
        server('https://a.example/{region}', {
          region: { default: 'us', enum: ['us', 'eu'] },
        }),
      ],
    });
    const after = doc({
      servers: [
        server('https://a.example/{region}', {
          region: { default: 'us', enum: ['us'] },
        }),
        server('https://b.example/{region}', {
          region: { default: 'us', enum: ['us'] },
        }),
      ],
    });

    const result = compare(before, after);
    expect(result).toEqual({
      validatorVersion: OPENAPI_SERVER_VARIABLE_CHOICES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-server-variable-choices',
          scope: { kind: 'document' },
          variable: 'region',
          beforeCount: 2,
          afterCount: 1,
          removedCount: 1,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-server-variable-choices',
          scope: { kind: 'document' },
          variable: 'region',
          beforeCount: 3,
          afterCount: 1,
          removedCount: 2,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('isolates document, path, and operation scopes without inheriting servers', () => {
    const sharedUrl = 'https://{tier}.example.com/api';
    const before = doc({
      servers: [server(sharedUrl, { tier: { default: 'prod', enum: ['prod', 'dev'] } })],
      paths: {
        '/items': {
          servers: [
            server(sharedUrl, { tier: { default: 'prod', enum: ['prod', 'stage', 'dev'] } }),
          ],
          get: {
            servers: [server(sharedUrl, { tier: { default: 'prod', enum: ['prod', 'beta'] } })],
          },
          post: {},
        },
      },
    });
    const after = doc({
      servers: [server(sharedUrl, { tier: { default: 'prod', enum: ['prod'] } })],
      paths: {
        '/items': {
          servers: [server(sharedUrl, { tier: { default: 'prod', enum: ['prod', 'stage'] } })],
          get: {
            servers: [server(sharedUrl, { tier: { default: 'prod', enum: ['prod', 'beta'] } })],
          },
          post: {
            servers: [server(sharedUrl, { tier: { default: 'prod', enum: ['prod'] } })],
          },
        },
      },
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_SERVER_VARIABLE_CHOICES_VERSION,
      status: 'complete',
      diagnostics: [
        {
          code: 'removed-server-variable-choices',
          scope: { kind: 'document' },
          variable: 'tier',
          beforeCount: 2,
          afterCount: 1,
          removedCount: 1,
          evidenceLevel: 'static_tool',
        },
        {
          code: 'removed-server-variable-choices',
          scope: { kind: 'path', path: '/items' },
          variable: 'tier',
          beforeCount: 3,
          afterCount: 2,
          removedCount: 1,
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unchanged reordered enums, removed restrictions, added restrictions, and non-retained templates', () => {
    const before = doc({
      servers: [
        server('https://{env}.example/reordered', {
          env: { default: 'prod', enum: ['prod', 'stage', 'dev'] },
        }),
        server('https://{env}.example/unrestricted', {
          env: { default: 'prod', enum: ['prod', 'stage'] },
        }),
        server('https://{env}.example/constrained', {
          env: { default: 'prod' },
        }),
        server('https://{env}.example/removed-template', {
          env: { default: 'prod', enum: ['prod', 'old'] },
        }),
      ],
    });
    const after = doc({
      servers: [
        server('https://{env}.example/reordered', {
          env: { default: 'prod', enum: ['dev', 'prod', 'stage'] },
        }),
        server('https://{env}.example/unrestricted', {
          env: { default: 'prod' },
        }),
        server('https://{env}.example/constrained', {
          env: { default: 'prod', enum: ['prod'] },
        }),
        server('https://{env}.example/added-template', {
          env: { default: 'prod', enum: ['prod'] },
        }),
      ],
    });

    expect(compare(before, after)).toEqual({
      validatorVersion: OPENAPI_SERVER_VARIABLE_CHOICES_VERSION,
      status: 'complete',
      diagnostics: [],
    });
  });

  it('returns inconclusive for duplicate templates within the same scope', () => {
    const valid = doc({
      servers: [server('https://{env}.example', { env: { default: 'prod', enum: ['prod'] } })],
    });
    const duplicateDoc = doc({
      servers: [
        server('https://{env}.example', { env: { default: 'prod', enum: ['prod', 'dev'] } }),
        server('https://{env}.example', { env: { default: 'prod', enum: ['prod'] } }),
      ],
    });
    const duplicateOp = doc({
      paths: {
        '/x': {
          get: {
            servers: [server('https://x.example'), server('https://x.example')],
          },
        },
      },
    });

    expect(compare(valid, duplicateDoc)).toEqual(inconclusive);
    expect(compare(duplicateDoc, valid)).toEqual(inconclusive);
    expect(compare(valid, duplicateOp)).toEqual(inconclusive);
  });

  it('returns inconclusive for malformed defaults, invalid enums, partial declarations, and unsupported constructs', () => {
    const valid = doc({
      servers: [server('https://{env}.example', { env: { default: 'prod', enum: ['prod'] } })],
    });
    const candidates = [
      // Missing default (partial declaration)
      doc({ servers: [server('https://{env}.example', { env: { enum: ['prod'] } })] }),
      // Non-string default
      doc({ servers: [server('https://{env}.example', { env: { default: 123 } })] }),
      // Default not in enum
      doc({
        servers: [server('https://{env}.example', { env: { default: 'other', enum: ['prod'] } })],
      }),
      // Empty enum
      doc({ servers: [server('https://{env}.example', { env: { default: 'prod', enum: [] } })] }),
      // Duplicate enum value
      doc({
        servers: [
          server('https://{env}.example', { env: { default: 'prod', enum: ['prod', 'prod'] } }),
        ],
      }),
      // Non-string enum value
      doc({
        servers: [server('https://{env}.example', { env: { default: 'prod', enum: ['prod', 1] } })],
      }),
      // Partial server declaration: missing variable definition for placeholder
      doc({ servers: [server('https://{env}.example', {})] }),
      // Partial server declaration: missing variables object for placeholder
      doc({ servers: [server('https://{env}.example')] }),
      // Unclosed placeholder brace
      doc({ servers: [server('https://{env.example')] }),
      // Missing url on server
      doc({ servers: [{ variables: {} }] }),
      // Empty url on server
      doc({ servers: [server('')] }),
      // External / internal $ref on server
      doc({ servers: [{ $ref: '#/components/servers/Main' }] }),
      // Unknown variable keyword
      doc({
        servers: [
          server('https://{env}.example', {
            env: { default: 'prod', enum: ['prod'], 'x-extra': true },
          }),
        ],
      }),
      // Unsupported OpenAPI version
      doc({ openapi: '2.0.0', servers: [server('https://example.com')] }),
      // Non-array servers
      doc({ servers: { url: 'https://example.com' } }),
    ];

    for (const candidate of candidates) {
      expect(compare(valid, candidate)).toEqual(inconclusive);
      expect(compare(candidate, valid)).toEqual(inconclusive);
    }
  });

  it('rejects malformed, cyclic, sparse, or oversized input graphs', () => {
    const valid = doc();
    let deep: unknown = null;
    for (let i = 0; i < 13; i++) deep = [deep];
    expect(() => compare(deep, valid)).toThrow('invalid or oversized input');

    const cycle: Record<string, unknown> = {};
    cycle.self = cycle;
    expect(() => compare(cycle, valid)).toThrow('invalid or oversized input');

    const sparse: unknown[] = [];
    sparse.length = 2;
    expect(() => compare(sparse, valid)).toThrow('invalid or oversized input');
  });
});
