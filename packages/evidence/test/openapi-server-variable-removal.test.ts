import { describe, expect, it } from 'vitest';
import {
  compareOpenApiServerVariableRemovals,
  OPENAPI_SERVER_VARIABLE_REMOVAL_VERSION,
  type OpenApiServerInventory,
  type OpenApiServerTemplateToken,
  type OpenApiServerVariableEntry,
  type OpenApiServerVariableRemovalInput,
  type OpenApiServerVariableSourceAttribution,
} from '../src/openapi-server-variable-removal.js';

const defaultSource: OpenApiServerVariableSourceAttribution = {
  origin: 'executed',
  tool: 'openapi-normalizer',
  toolVersion: '1.0.0',
  artifactRef: 'artifact://openapi-diff/1',
};

const token = (name: string, start: number, end: number): OpenApiServerTemplateToken => ({
  name,
  start,
  end,
});

const server = (
  serverId: string,
  scope: OpenApiServerVariableEntry['scope'],
  tokens: readonly OpenApiServerTemplateToken[],
  declaredVariables: readonly string[],
  sourceRef?: string,
): OpenApiServerVariableEntry => ({
  serverId,
  scope,
  tokens,
  declaredVariables,
  ...(sourceRef !== undefined ? { sourceRef } : {}),
});

const complete = (servers: readonly OpenApiServerVariableEntry[]): OpenApiServerInventory => ({
  status: 'complete',
  servers,
});

const compare = (before: unknown, after: unknown, source: unknown = defaultSource) =>
  compareOpenApiServerVariableRemovals({
    before,
    after,
    source,
  } as OpenApiServerVariableRemovalInput);

describe('offline OpenAPI server variable removal comparator', () => {
  it('detects a removed variable declaration while its placeholder reference remains', () => {
    const result = compare(
      complete([
        server(
          'primary',
          { level: 'document' },
          [token('region', 8, 16), token('version', 33, 42)],
          ['region', 'version'],
          'openapi.yaml#servers[0]',
        ),
      ]),
      complete([
        server(
          'primary',
          { level: 'document' },
          [token('region', 8, 16), token('version', 33, 42)],
          ['version'],
          'openapi.yaml#servers[0]',
        ),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: OPENAPI_SERVER_VARIABLE_REMOVAL_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      source: defaultSource,
      status: 'complete',
      unavailable: [],
      comparedServers: 1,
      diagnostics: [
        {
          code: 'server-variable-declaration-removed',
          serverId: 'primary',
          scope: { level: 'document' },
          variable: 'region',
          occurrences: [{ start: 8, end: 16 }],
          occurrenceCount: 1,
          beforeSourceRef: 'openapi.yaml#servers[0]',
          afterSourceRef: 'openapi.yaml#servers[0]',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports every occurrence when a newly unresolved token is repeated', () => {
    const result = compare(
      complete([
        server(
          'regional',
          { level: 'document' },
          [token('region', 8, 16), token('region', 33, 41)],
          ['region'],
        ),
      ]),
      complete([
        server(
          'regional',
          { level: 'document' },
          [token('region', 45, 53), token('region', 8, 16), token('region', 25, 33)],
          [],
        ),
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.diagnostics).toEqual([
      {
        code: 'server-variable-declaration-removed',
        serverId: 'regional',
        scope: { level: 'document' },
        variable: 'region',
        occurrences: [
          { start: 8, end: 16 },
          { start: 25, end: 33 },
          { start: 45, end: 53 },
        ],
        occurrenceCount: 3,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('distinguishes removed declaration with placeholder, unchanged missing declaration, and renamed pair', () => {
    const result = compare(
      complete([
        server(
          'api',
          { level: 'document' },
          [token('dropped', 8, 17), token('missing', 18, 27), token('env', 28, 33)],
          ['dropped', 'env'],
        ),
      ]),
      complete([
        server(
          'api',
          { level: 'document' },
          [token('missing', 18, 27), token('stage', 28, 35)],
          ['stage'],
        ),
      ]),
    );

    expect(result.status).toBe('complete');
    expect(result.comparedServers).toBe(1);
    expect(result.diagnostics).toEqual([]);
  });

  it('detects a partially renamed pair where declaration changes but reference stays', () => {
    const result = compare(
      complete([server('api', { level: 'document' }, [token('env', 8, 13)], ['env'])]),
      complete([server('api', { level: 'document' }, [token('env', 8, 13)], ['stage'])]),
    );

    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]?.variable).toBe('env');
  });

  it('does not treat another server declaring the same variable as satisfying the retained server', () => {
    const result = compare(
      complete([
        server('alpha', { level: 'document' }, [token('env', 8, 13)], ['env']),
        server('beta', { level: 'document' }, [token('env', 8, 13)], ['env']),
      ]),
      complete([
        server('alpha', { level: 'document' }, [token('env', 8, 13)], []),
        server('beta', { level: 'document' }, [token('env', 8, 13)], ['env']),
      ]),
    );

    expect(result.comparedServers).toBe(2);
    expect(result.diagnostics).toEqual([
      {
        code: 'server-variable-declaration-removed',
        serverId: 'alpha',
        scope: { level: 'document' },
        variable: 'env',
        occurrences: [{ start: 8, end: 13 }],
        occurrenceCount: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('binds comparison strictly to scope and server identity including path and operation overrides', () => {
    const result = compare(
      complete([
        server('shared', { level: 'document' }, [token('env', 8, 13)], ['env']),
        server('shared', { level: 'path', path: '/orders' }, [token('env', 8, 13)], ['env']),
        server(
          'shared',
          { level: 'operation', path: '/orders', method: 'post' },
          [token('tenant', 8, 16)],
          ['tenant'],
        ),
        server('only-before', { level: 'document' }, [token('old', 8, 13)], ['old']),
      ]),
      complete([
        server('shared', { level: 'document' }, [token('env', 8, 13)], ['env']),
        server('shared', { level: 'path', path: '/orders' }, [token('env', 8, 13)], []),
        server(
          'shared',
          { level: 'operation', path: '/orders', method: 'post' },
          [token('tenant', 8, 16)],
          [],
        ),
        server('only-after', { level: 'document' }, [token('old', 8, 13)], []),
      ]),
    );

    expect(result.comparedServers).toBe(3);
    expect(result.diagnostics).toEqual([
      {
        code: 'server-variable-declaration-removed',
        serverId: 'shared',
        scope: { level: 'path', path: '/orders' },
        variable: 'env',
        occurrences: [{ start: 8, end: 13 }],
        occurrenceCount: 1,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'server-variable-declaration-removed',
        serverId: 'shared',
        scope: { level: 'operation', path: '/orders', method: 'post' },
        variable: 'tenant',
        occurrences: [{ start: 8, end: 16 }],
        occurrenceCount: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('returns incomplete when either inventory is incomplete without emitting false findings', () => {
    const ok = complete([server('api', { level: 'document' }, [token('env', 8, 13)], ['env'])]);
    const incomplete: OpenApiServerInventory = { status: 'incomplete' };

    expect(compare(incomplete, ok)).toEqual({
      validatorVersion: OPENAPI_SERVER_VARIABLE_REMOVAL_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      source: defaultSource,
      status: 'incomplete',
      unavailable: ['before'],
      comparedServers: 0,
      diagnostics: [],
    });

    expect(compare(ok, { status: 'omitted' })).toEqual({
      validatorVersion: OPENAPI_SERVER_VARIABLE_REMOVAL_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      source: defaultSource,
      status: 'incomplete',
      unavailable: ['after'],
      comparedServers: 0,
      diagnostics: [],
    });

    expect(compare({ status: 'parse_failed' }, incomplete)).toEqual({
      validatorVersion: OPENAPI_SERVER_VARIABLE_REMOVAL_VERSION,
      evidenceCeiling: 'static_tool',
      evidenceLevel: 'static_tool',
      source: defaultSource,
      status: 'incomplete',
      unavailable: ['before', 'after'],
      comparedServers: 0,
      diagnostics: [],
    });
  });

  it('caps evidenceLevel at model_inferred when source origin is model_inferred', () => {
    const modelSource: OpenApiServerVariableSourceAttribution = {
      origin: 'model_inferred',
      tool: 'llm-normalizer',
    };
    const result = compare(
      complete([server('api', { level: 'document' }, [token('env', 8, 13)], ['env'])]),
      complete([server('api', { level: 'document' }, [token('env', 8, 13)], [])]),
      modelSource,
    );

    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.evidenceLevel).toBe('model_inferred');
    expect(result.diagnostics[0]?.evidenceLevel).toBe('model_inferred');
  });

  it('keeps default value and allowed choice fields separate by rejecting them here', () => {
    const before = complete([server('api', { level: 'document' }, [token('env', 8, 13)], ['env'])]);
    const withDefault = {
      status: 'complete',
      servers: [
        {
          serverId: 'api',
          scope: { level: 'document' },
          tokens: [token('env', 8, 13)],
          declaredVariables: ['env'],
          defaults: { env: 'prod' },
        },
      ],
    };
    const withEnum = {
      status: 'complete',
      servers: [
        {
          serverId: 'api',
          scope: { level: 'document' },
          tokens: [token('env', 8, 13)],
          declaredVariables: ['env'],
          allowedChoices: { env: ['prod'] },
        },
      ],
    };

    expect(compare(before, withDefault).status).toBe('inconclusive');
    expect(compare(before, withEnum).status).toBe('inconclusive');
  });

  it('returns inconclusive for duplicate server keys, duplicate spans, overlapping tokens, or invalid scopes', () => {
    const valid = complete([]);

    // Duplicate (scope, serverId)
    expect(
      compare(
        complete([
          server('api', { level: 'document' }, [], []),
          server('api', { level: 'document' }, [], []),
        ]),
        valid,
      ).status,
    ).toBe('inconclusive');

    // Duplicate exact token span
    expect(
      compare(
        complete([
          server('api', { level: 'document' }, [token('a', 8, 11), token('b', 8, 11)], ['a', 'b']),
        ]),
        valid,
      ).status,
    ).toBe('inconclusive');

    // Overlapping token spans
    expect(
      compare(
        complete([
          server('api', { level: 'document' }, [token('a', 8, 12), token('b', 10, 14)], ['a', 'b']),
        ]),
        valid,
      ).status,
    ).toBe('inconclusive');

    // Invalid scope method
    expect(
      compare(
        {
          status: 'complete',
          servers: [
            {
              serverId: 'api',
              scope: { level: 'operation', path: '/items', method: 'GET' },
              tokens: [],
              declaredVariables: [],
            },
          ],
        },
        valid,
      ).status,
    ).toBe('inconclusive');

    // Path not starting with /
    expect(
      compare(complete([server('api', { level: 'path', path: 'items' }, [], [])]), valid).status,
    ).toBe('inconclusive');
  });

  it('produces deterministic diagnostic ordering and does not mutate inputs', () => {
    const before = complete([
      server(
        'z-server',
        { level: 'operation', path: '/b', method: 'post' },
        [token('z', 1, 4), token('a', 5, 8)],
        ['z', 'a'],
      ),
      server(
        'a-server',
        { level: 'operation', path: '/b', method: 'get' },
        [token('x', 1, 4)],
        ['x'],
      ),
      server('p-server', { level: 'path', path: '/a' }, [token('v', 1, 4)], ['v']),
      server('d-server', { level: 'document' }, [token('env', 1, 6)], ['env']),
    ]);
    const after = complete([
      server(
        'z-server',
        { level: 'operation', path: '/b', method: 'post' },
        [token('z', 1, 4), token('a', 5, 8)],
        [],
      ),
      server('a-server', { level: 'operation', path: '/b', method: 'get' }, [token('x', 1, 4)], []),
      server('p-server', { level: 'path', path: '/a' }, [token('v', 1, 4)], []),
      server('d-server', { level: 'document' }, [token('env', 1, 6)], []),
    ]);

    const beforeSnapshot = structuredClone(before);
    const afterSnapshot = structuredClone(after);
    const result = compare(before, after);

    expect(before).toEqual(beforeSnapshot);
    expect(after).toEqual(afterSnapshot);
    expect(result.diagnostics.map((d) => `${d.scope.level}:${d.serverId}:${d.variable}`)).toEqual([
      'document:d-server:env',
      'path:p-server:v',
      'operation:a-server:x',
      'operation:z-server:a',
      'operation:z-server:z',
    ]);
  });

  it('bounds oversized, cyclic, and non-JSON inputs and rejects invalid source attribution', () => {
    const valid = complete([]);
    const cyclic: Record<string, unknown> = { status: 'complete', servers: [] };
    cyclic.self = cyclic;

    expect(() => compare(cyclic, valid)).toThrow('invalid or oversized input');
    expect(() =>
      compare(complete([server('a'.repeat(513), { level: 'document' }, [], [])]), valid),
    ).toThrow('invalid or oversized input');
    expect(() => compare(valid, valid, { origin: 'unknown_origin' })).toThrow(
      'invalid or oversized input',
    );
    expect(() => compare(valid, valid, { origin: 'executed', extra: true })).toThrow(
      'invalid or oversized input',
    );
    expect(() =>
      compare({ status: 'complete', servers: [], info: { n: Number.NaN } }, valid),
    ).toThrow('invalid or oversized input');
  });
});
