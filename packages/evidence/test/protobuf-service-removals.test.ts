import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_SERVICE_REMOVALS_VERSION,
  diffProtobufServiceRemovals,
  type ProtobufRpcMethod,
  type ProtobufService,
  type ProtobufServiceInventory,
} from '../src/protobuf-service-removals.js';

const method = (name: string): ProtobufRpcMethod => ({
  name,
  requestType: 'acme.v1.Request',
  responseType: 'acme.v1.Response',
});

const service = (
  fullName: string,
  methods: ProtobufRpcMethod[],
  extra: Partial<Omit<ProtobufService, 'fullName' | 'methods'>> = {},
): ProtobufService => ({ fullName, methods, ...extra });

const inventory = (
  services: ProtobufService[],
  status: ProtobufServiceInventory['status'] = 'complete',
): ProtobufServiceInventory => ({ status, services });

const diff = (before: unknown, after: unknown) =>
  diffProtobufServiceRemovals({ before, after } as never);

describe('protobuf service removals', () => {
  it('reports a vanished fully qualified service once, with bounded source and known method count', () => {
    const result = diff(
      inventory([
        service('acme.v1.Gone', [method('A'), method('B')], {
          source: { file: 'proto/acme.proto', line: 12 },
        }),
      ]),
      inventory([]),
    );

    expect(result).toEqual({
      validatorVersion: PROTOBUF_SERVICE_REMOVALS_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'removed-service',
          fullName: 'acme.v1.Gone',
          methodCount: 2,
          beforeSource: { file: 'proto/acme.proto', line: 12 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('treats a package rename as service removal and addition, preserving same short names', () => {
    const result = diff(
      inventory([service('old.v1.Gateway', [method('Call')]), service('other.v1.Gateway', [])]),
      inventory([service('new.v1.Gateway', [method('Call')]), service('other.v1.Gateway', [])]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-service',
        fullName: 'old.v1.Gateway',
        methodCount: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports empty services and does not turn retained service method changes into service removals', () => {
    const result = diff(
      inventory([service('acme.v1.Empty', []), service('acme.v1.Kept', [method('Old')])]),
      inventory([service('acme.v1.Kept', [method('New')])]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-service',
        fullName: 'acme.v1.Empty',
        methodCount: 0,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('keeps the method count unknown for an incomplete removed service', () => {
    const result = diff(
      inventory([service('acme.v1.Partial', [method('Observed')], { incomplete: true })]),
      inventory([]),
    );
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-service',
        fullName: 'acme.v1.Partial',
        methodCount: null,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not claim absence when head inventory is partial', () => {
    const result = diff(
      inventory([service('acme.v1.MaybeGone', [method('Call')])]),
      inventory([], 'incomplete'),
    );
    expect(result).toEqual({
      validatorVersion: PROTOBUF_SERVICE_REMOVALS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inventory-incomplete', side: 'after', evidenceLevel: 'static_tool' }],
    });
  });

  it('rejects duplicate fully qualified service identities and is deterministic for reordered inputs', () => {
    const before = inventory([
      service('zeta.v1.Gone', [method('Z')]),
      service('alpha.v1.Gone', []),
    ]);
    const reordered = inventory([
      service('alpha.v1.Gone', []),
      service('zeta.v1.Gone', [method('Z')]),
    ]);
    expect(diff(before, inventory([]))).toEqual(diff(reordered, inventory([])));
    expect(() =>
      diff(inventory([service('acme.v1.Dup', []), service('acme.v1.Dup', [])]), inventory([])),
    ).toThrow('invalid normalized input');
  });
});
