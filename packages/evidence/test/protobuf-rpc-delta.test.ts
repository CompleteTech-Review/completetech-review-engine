import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_RPC_DELTA_VERSION,
  diffProtobufRpcs,
  type ProtobufRpcMethod,
  type ProtobufService,
  type ProtobufServiceInventory,
} from '../src/protobuf-rpc-delta.js';

const method = (
  name: string,
  requestType: string,
  responseType: string,
  extra: Partial<Omit<ProtobufRpcMethod, 'name' | 'requestType' | 'responseType'>> = {},
): ProtobufRpcMethod => ({
  name,
  requestType,
  responseType,
  ...extra,
});

const service = (
  fullName: string,
  methods: ProtobufRpcMethod[],
  extra: Partial<Omit<ProtobufService, 'fullName' | 'methods'>> = {},
): ProtobufService => ({
  fullName,
  methods,
  ...extra,
});

const inventory = (
  services: ProtobufService[],
  status: ProtobufServiceInventory['status'] = 'complete',
): ProtobufServiceInventory => ({ status, services });

const diff = (before: unknown, after: unknown) => diffProtobufRpcs({ before, after } as never);

describe('protobuf rpc delta', () => {
  it('keeps identical service and method names distinct across packages', () => {
    const before = inventory([
      service('acme.v1.OrderService', [
        method('GetOrder', 'acme.v1.GetOrderRequest', 'acme.v1.Order', {
          source: { file: 'proto/acme/v1/order.proto', line: 10 },
        }),
      ]),
      service('beta.v1.OrderService', [
        method('GetOrder', 'beta.v1.GetOrderRequest', 'beta.v1.Order', {
          source: { file: 'proto/beta/v1/order.proto', line: 12 },
        }),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.OrderService', [
        method('GetOrder', 'acme.v2.GetOrderRequest', 'acme.v1.Order', {
          source: { file: 'proto/acme/v1/order.proto', line: 11 },
        }),
      ]),
      service('beta.v1.OrderService', [
        method('GetOrder', 'beta.v1.GetOrderRequest', 'beta.v1.Order', {
          source: { file: 'proto/beta/v1/order.proto', line: 12 },
        }),
      ]),
    ]);

    const result = diff(before, after);
    expect(result.validatorVersion).toBe(PROTOBUF_RPC_DELTA_VERSION);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-request-type',
        fullName: 'acme.v1.OrderService',
        methodName: 'GetOrder',
        beforeType: 'acme.v1.GetOrderRequest',
        afterType: 'acme.v2.GetOrderRequest',
        beforeSource: { file: 'proto/acme/v1/order.proto', line: 10 },
        afterSource: { file: 'proto/acme/v1/order.proto', line: 11 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.additions).toEqual([]);
  });

  it('reports removed methods and records added methods separately on retained services', () => {
    const before = inventory([
      service('acme.v1.CustomerService', [
        method('GetCustomer', 'acme.v1.GetRequest', 'acme.v1.Customer'),
        method('DeleteCustomer', 'acme.v1.DeleteRequest', 'acme.v1.Empty', {
          clientStreaming: false,
          serverStreaming: true,
          source: { file: 'proto/customer.proto', line: 24 },
        }),
      ]),
      service('acme.v1.RemovedService', [method('Ping', 'acme.v1.Empty', 'acme.v1.Empty')]),
    ]);
    const after = inventory([
      service('acme.v1.CustomerService', [
        method('GetCustomer', 'acme.v1.GetRequest', 'acme.v1.Customer'),
        method('ListCustomers', 'acme.v1.ListRequest', 'acme.v1.Customer', {
          serverStreaming: true,
          source: { file: 'proto/customer.proto', line: 30 },
        }),
      ]),
      service('acme.v1.AddedService', [method('Pong', 'acme.v1.Empty', 'acme.v1.Empty')]),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'removed-method',
        fullName: 'acme.v1.CustomerService',
        methodName: 'DeleteCustomer',
        requestType: 'acme.v1.DeleteRequest',
        responseType: 'acme.v1.Empty',
        clientStreaming: false,
        serverStreaming: true,
        beforeSource: { file: 'proto/customer.proto', line: 24 },
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(result.additions).toEqual([
      {
        fullName: 'acme.v1.CustomerService',
        methodName: 'ListCustomers',
        requestType: 'acme.v1.ListRequest',
        responseType: 'acme.v1.Customer',
        clientStreaming: false,
        serverStreaming: true,
        afterSource: { file: 'proto/customer.proto', line: 30 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports changes to response type and either streaming direction independently', () => {
    const before = inventory([
      service('acme.v1.StreamService', [
        method('Upload', 'acme.v1.Chunk', 'acme.v1.Summary', {
          clientStreaming: true,
          serverStreaming: false,
          source: { file: 'proto/stream.proto', line: 5 },
        }),
        method('Watch', 'acme.v1.WatchRequest', 'acme.v1.Event', {
          clientStreaming: false,
          serverStreaming: false,
          source: { file: 'proto/stream.proto', line: 6 },
        }),
      ]),
    ]);
    const after = inventory([
      service('acme.v1.StreamService', [
        method('Upload', 'acme.v1.Chunk', 'acme.v1.SummaryV2', {
          clientStreaming: false,
          serverStreaming: false,
          source: { file: 'proto/stream.proto', line: 7 },
        }),
        method('Watch', 'acme.v1.WatchRequest', 'acme.v1.Event', {
          clientStreaming: false,
          serverStreaming: true,
          source: { file: 'proto/stream.proto', line: 8 },
        }),
      ]),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-response-type',
        fullName: 'acme.v1.StreamService',
        methodName: 'Upload',
        beforeType: 'acme.v1.Summary',
        afterType: 'acme.v1.SummaryV2',
        beforeSource: { file: 'proto/stream.proto', line: 5 },
        afterSource: { file: 'proto/stream.proto', line: 7 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-client-streaming',
        fullName: 'acme.v1.StreamService',
        methodName: 'Upload',
        beforeStreaming: true,
        afterStreaming: false,
        beforeSource: { file: 'proto/stream.proto', line: 5 },
        afterSource: { file: 'proto/stream.proto', line: 7 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-server-streaming',
        fullName: 'acme.v1.StreamService',
        methodName: 'Watch',
        beforeStreaming: false,
        afterStreaming: true,
        beforeSource: { file: 'proto/stream.proto', line: 6 },
        afterSource: { file: 'proto/stream.proto', line: 8 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('distinguishes unknown and incomplete inventories and suppresses unsafe deltas', () => {
    const before = inventory([
      service('acme.v1.UserService', [
        method('Get', 'acme.v1.GetReq', 'acme.v1.User'),
        method('Remove', 'acme.v1.RemoveReq', 'acme.v1.Empty'),
      ]),
    ]);
    const afterIncomplete = inventory(
      [
        service('acme.v1.UserService', [
          method('Get', 'acme.v2.GetReq', 'acme.v1.User'),
          method('Create', 'acme.v1.CreateReq', 'acme.v1.User'),
        ]),
      ],
      'incomplete',
    );

    const res1 = diff(before, afterIncomplete);
    expect(res1.status).toBe('inconclusive');
    expect(res1.diagnostics).toEqual([
      { code: 'inventory-incomplete', side: 'after', evidenceLevel: 'static_tool' },
      {
        code: 'changed-request-type',
        fullName: 'acme.v1.UserService',
        methodName: 'Get',
        beforeType: 'acme.v1.GetReq',
        afterType: 'acme.v2.GetReq',
        evidenceLevel: 'static_tool',
      },
    ]);
    expect(res1.additions).toEqual([
      {
        fullName: 'acme.v1.UserService',
        methodName: 'Create',
        requestType: 'acme.v1.CreateReq',
        responseType: 'acme.v1.User',
        clientStreaming: false,
        serverStreaming: false,
        evidenceLevel: 'static_tool',
      },
    ]);

    const beforeUnknown = inventory(
      [service('acme.v1.UserService', [method('Get', 'acme.v1.GetReq', 'acme.v1.User')])],
      'unknown',
    );
    const afterComplete = inventory([
      service('acme.v1.UserService', [
        method('Get', 'acme.v1.GetReq', 'acme.v1.User'),
        method('Create', 'acme.v1.CreateReq', 'acme.v1.User'),
      ]),
    ]);

    const res2 = diff(beforeUnknown, afterComplete);
    expect(res2.status).toBe('inconclusive');
    expect(res2.diagnostics).toEqual([
      { code: 'inventory-unknown', side: 'before', evidenceLevel: 'static_tool' },
    ]);
    expect(res2.additions).toEqual([]);
  });

  it('handles per-service incomplete flags without masking observed method changes', () => {
    const before = inventory([
      service(
        'acme.v1.OrderService',
        [
          method('Create', 'acme.v1.Req', 'acme.v1.Res'),
          method('Cancel', 'acme.v1.CancelReq', 'acme.v1.Empty'),
        ],
        { incomplete: false },
      ),
    ]);
    const after = inventory([
      service('acme.v1.OrderService', [method('Create', 'acme.v1.Req', 'acme.v2.Res')], {
        incomplete: true,
        source: { file: 'proto/order.proto', line: 3 },
      }),
    ]);

    const result = diff(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-service',
        fullName: 'acme.v1.OrderService',
        side: 'after',
        source: { file: 'proto/order.proto', line: 3 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-response-type',
        fullName: 'acme.v1.OrderService',
        methodName: 'Create',
        beforeType: 'acme.v1.Res',
        afterType: 'acme.v2.Res',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('produces identical output for reordered inventories and ignores untrusted fields', () => {
    const beforeA = {
      status: 'complete',
      evidenceLevel: 'runtime_verified',
      compatible: true,
      services: [
        {
          fullName: 'zeta.v1.Svc',
          extra: 'secret-value',
          methods: [
            method('Update', 'zeta.v1.UpReq', 'zeta.v1.UpRes'),
            method('Create', 'zeta.v1.CrReq', 'zeta.v1.CrRes'),
          ],
        },
        {
          fullName: 'alpha.v1.Svc',
          methods: [method('Ping', 'alpha.v1.Empty', 'alpha.v1.Empty')],
        },
      ],
    };
    const beforeB = inventory([
      service('alpha.v1.Svc', [method('Ping', 'alpha.v1.Empty', 'alpha.v1.Empty')]),
      service('zeta.v1.Svc', [
        method('Create', 'zeta.v1.CrReq', 'zeta.v1.CrRes'),
        method('Update', 'zeta.v1.UpReq', 'zeta.v1.UpRes'),
      ]),
    ]);
    const after = inventory([
      service('zeta.v1.Svc', [method('Create', 'zeta.v2.CrReq', 'zeta.v1.CrRes')]),
      service('alpha.v1.Svc', []),
    ]);

    const snapshot = structuredClone({ beforeA, after });
    const resA = diff(beforeA, after);
    const resB = diff(beforeB, after);
    expect(resA).toEqual(resB);
    expect({ beforeA, after }).toEqual(snapshot);
    expect(JSON.stringify(resA)).not.toContain('runtime_verified');
    expect(JSON.stringify(resA)).not.toContain('secret-value');
    expect(JSON.stringify(resA)).not.toContain('compatible');
  });

  it('rejects duplicate services, duplicate methods, malformed entries, and oversized inputs', () => {
    const badInputs: unknown[] = [
      null,
      {},
      { status: 'partial', services: [] },
      inventory([
        service('acme.v1.Dup', [
          method('Call', 'acme.v1.Req', 'acme.v1.Res'),
          method('Call', 'acme.v1.Req2', 'acme.v1.Res2'),
        ]),
      ]),
      inventory([
        service('acme.v1.Dup', [
          method('Call', 'acme.v1.Req', 'acme.v1.Res'),
          method('Call', 'acme.v1.Req', 'acme.v1.Res'),
        ]),
      ]),
      inventory([service('acme.v1.Dup', []), service('acme.v1.Dup', [])]),
      inventory([service('.acme.v1.LeadingDot', [])]),
      inventory([service('acme.v1.Bad', [method('bad name', 'acme.v1.Req', 'acme.v1.Res')])]),
      inventory([service('acme.v1.Bad', [method('Ok', '.acme.v1.Req', 'acme.v1.Res')])]),
      inventory([service('acme.v1.Bad', [method('Ok', 'acme.v1.Req', 'map<string, int32>')])]),
      inventory([
        service('acme.v1.Bad', [
          method('Ok', 'acme.v1.Req', 'acme.v1.Res', {
            clientStreaming: 'yes' as unknown as boolean,
          }),
        ]),
      ]),
      inventory([
        service('acme.v1.Bad', [
          method('Ok', 'acme.v1.Req', 'acme.v1.Res', {
            serverStreaming: 1 as unknown as boolean,
          }),
        ]),
      ]),
      inventory([
        service('acme.v1.Bad', [
          method('Ok', 'acme.v1.Req', 'acme.v1.Res', {
            source: { file: '../secret.proto', line: 1 },
          }),
        ]),
      ]),
      inventory([
        service('acme.v1.Bad', [
          method('Ok', 'acme.v1.Req', 'acme.v1.Res', {
            source: { file: '/abs/path.proto', line: 1 },
          }),
        ]),
      ]),
      inventory([
        service('acme.v1.Bad', [
          method('Ok', 'acme.v1.Req', 'acme.v1.Res', {
            source: { file: 'ok.proto', line: 0 },
          }),
        ]),
      ]),
      inventory(new Array(1) as ProtobufService[]),
      inventory(Array.from({ length: 1001 }, (_, i) => service(`acme.v1.S${i}`, []))),
      inventory([
        service(
          'acme.v1.TooManyMethods',
          Array.from({ length: 10001 }, (_, i) => method(`M${i}`, 'acme.v1.Req', 'acme.v1.Res')),
        ),
      ]),
    ];

    for (const bad of badInputs) {
      expect(() => diff(bad, inventory([]))).toThrow('invalid normalized input');
    }
    expect(() => diff(null, null)).toThrow('invalid normalized input');
  });
});
