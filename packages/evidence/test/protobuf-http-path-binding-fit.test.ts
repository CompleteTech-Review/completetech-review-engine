import { describe, expect, it } from 'vitest';
import {
  diffProtobufHttpPathBindingFit,
  PROTOBUF_HTTP_PATH_BINDING_FIT_VERSION,
  type ProtobufHttpPathBinding,
  type ProtobufHttpPathField,
  type ProtobufHttpPathMessage,
  type ProtobufHttpPathMessageInventory,
  type ProtobufHttpPathRpcMethod,
  type ProtobufHttpPathService,
  type ProtobufHttpPathServiceInventory,
} from '../src/protobuf-http-path-binding-fit.js';

const binding = (
  verb: string,
  path: string,
  vars: (string[] | { fieldPath: string[]; file: string; line: number })[],
): ProtobufHttpPathBinding => ({
  verb,
  path,
  pathVariables: vars.map((entry) =>
    Array.isArray(entry)
      ? { fieldPath: entry }
      : { fieldPath: entry.fieldPath, source: { file: entry.file, line: entry.line } },
  ),
});

const method = (
  name: string,
  requestType: string,
  options: {
    responseType?: string;
    primary?: ProtobufHttpPathBinding;
    additional?: ProtobufHttpPathBinding[];
  } = {},
): ProtobufHttpPathRpcMethod => ({
  name,
  requestType,
  responseType: options.responseType ?? 'acme.v1.Empty',
  ...(options.primary ? { primaryHttpBinding: options.primary } : {}),
  ...(options.additional ? { additionalHttpBindings: options.additional } : {}),
});

const service = (
  fullName: string,
  methods: ProtobufHttpPathRpcMethod[],
  incomplete = false,
): ProtobufHttpPathService => ({
  fullName,
  methods,
  ...(incomplete ? { incomplete: true, source: { file: 'proto/service.proto', line: 3 } } : {}),
});

const rpcInv = (
  services: ProtobufHttpPathService[],
  status: ProtobufHttpPathServiceInventory['status'] = 'complete',
): ProtobufHttpPathServiceInventory => ({ status, services });

const msg = (
  fullName: string,
  fields: ProtobufHttpPathField[],
  incomplete = false,
): ProtobufHttpPathMessage => ({
  fullName,
  fields,
  ...(incomplete ? { incomplete: true, source: { file: 'proto/msg.proto', line: 2 } } : {}),
});

const msgInv = (
  messages: ProtobufHttpPathMessage[],
  status: ProtobufHttpPathMessageInventory['status'] = 'complete',
): ProtobufHttpPathMessageInventory => ({ status, messages });

const scalar = (
  name: string,
  typeName = 'string',
  options: { repeated?: boolean; file?: string; line?: number } = {},
): ProtobufHttpPathField => ({
  name,
  kind: 'scalar',
  repeated: options.repeated ?? false,
  typeName,
  ...(options.file && options.line ? { source: { file: options.file, line: options.line } } : {}),
});

const nested = (
  name: string,
  typeName: string,
  options: { repeated?: boolean; file?: string; line?: number } = {},
): ProtobufHttpPathField => ({
  name,
  kind: 'message',
  repeated: options.repeated ?? false,
  typeName,
  ...(options.file && options.line ? { source: { file: options.file, line: options.line } } : {}),
});

describe('protobuf HTTP path binding fit', () => {
  it('passes when nested singular message fields terminate at a supported scalar', () => {
    const rpcs = rpcInv([
      service('acme.v1.BookService', [
        method('GetBook', 'acme.v1.GetBookRequest', {
          primary: binding('GET', '/v1/{scope.tenant_id}/books/{book_id}', [
            ['scope', 'tenant_id'],
            ['book_id'],
          ]),
        }),
      ]),
    ]);
    const messages = msgInv([
      msg('acme.v1.GetBookRequest', [nested('scope', 'acme.v1.Scope'), scalar('book_id', 'int64')]),
      msg('acme.v1.Scope', [scalar('tenant_id', 'string')]),
    ]);

    const result = diffProtobufHttpPathBindingFit({
      beforeRpcs: rpcs,
      afterRpcs: rpcs,
      beforeMessages: messages,
      afterMessages: messages,
    });
    expect(result).toEqual({
      validatorVersion: PROTOBUF_HTTP_PATH_BINDING_FIT_VERSION,
      status: 'compared',
      diagnostics: [],
    });
  });

  it('detects removal, repeated intermediates, and scalar-to-message changes across primary and additional bindings', () => {
    const rpcs = rpcInv([
      service('acme.v1.OrderService', [
        method('GetOrder', 'acme.v1.GetOrderRequest', {
          primary: binding('GET', '/v1/orders/{order_id}', [
            { fieldPath: ['order_id'], file: 'proto/orders.proto', line: 12 },
          ]),
          additional: [
            binding('GET', '/v1/{parent.id}/orders', [
              { fieldPath: ['parent', 'id'], file: 'proto/orders.proto', line: 15 },
            ]),
            binding('GET', '/v1/legacy/{legacy_code}', [
              { fieldPath: ['legacy_code'], file: 'proto/orders.proto', line: 18 },
            ]),
          ],
        }),
      ]),
    ]);
    const beforeMessages = msgInv([
      msg('acme.v1.GetOrderRequest', [
        scalar('order_id', 'string', { file: 'proto/before.proto', line: 20 }),
        nested('parent', 'acme.v1.Parent', { file: 'proto/before.proto', line: 21 }),
        scalar('legacy_code', 'string', { file: 'proto/before.proto', line: 22 }),
      ]),
      msg('acme.v1.Parent', [scalar('id', 'string', { file: 'proto/before.proto', line: 30 })]),
    ]);
    const afterMessages = msgInv([
      msg('acme.v1.GetOrderRequest', [
        nested('order_id', 'acme.v1.OrderId', { file: 'proto/after.proto', line: 25 }),
        nested('parent', 'acme.v1.Parent', {
          repeated: true,
          file: 'proto/after.proto',
          line: 26,
        }),
      ]),
      msg('acme.v1.Parent', [scalar('id', 'string', { file: 'proto/after.proto', line: 30 })]),
      msg('acme.v1.OrderId', [scalar('value', 'string')]),
    ]);

    const result = diffProtobufHttpPathBindingFit({
      beforeRpcs: rpcs,
      afterRpcs: rpcs,
      beforeMessages,
      afterMessages,
    });
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'broken-http-path-binding',
        fullName: 'acme.v1.OrderService',
        methodName: 'GetOrder',
        bindingRole: 'primary',
        verb: 'GET',
        path: '/v1/orders/{order_id}',
        requestType: 'acme.v1.GetOrderRequest',
        variablePath: 'order_id',
        segment: 'order_id',
        segmentIndex: 0,
        parentMessage: 'acme.v1.GetOrderRequest',
        reason: 'non-scalar-terminal',
        variableSource: { file: 'proto/orders.proto', line: 12 },
        beforeSource: { file: 'proto/before.proto', line: 20 },
        afterSource: { file: 'proto/after.proto', line: 25 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'broken-http-path-binding',
        fullName: 'acme.v1.OrderService',
        methodName: 'GetOrder',
        bindingRole: 'additional',
        verb: 'GET',
        path: '/v1/{parent.id}/orders',
        requestType: 'acme.v1.GetOrderRequest',
        variablePath: 'parent.id',
        segment: 'parent',
        segmentIndex: 0,
        parentMessage: 'acme.v1.GetOrderRequest',
        reason: 'repeated-intermediate',
        variableSource: { file: 'proto/orders.proto', line: 15 },
        beforeSource: { file: 'proto/before.proto', line: 21 },
        afterSource: { file: 'proto/after.proto', line: 26 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'broken-http-path-binding',
        fullName: 'acme.v1.OrderService',
        methodName: 'GetOrder',
        bindingRole: 'additional',
        verb: 'GET',
        path: '/v1/legacy/{legacy_code}',
        requestType: 'acme.v1.GetOrderRequest',
        variablePath: 'legacy_code',
        segment: 'legacy_code',
        segmentIndex: 0,
        parentMessage: 'acme.v1.GetOrderRequest',
        reason: 'removed-field',
        variableSource: { file: 'proto/orders.proto', line: 18 },
        beforeSource: { file: 'proto/before.proto', line: 22 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('fans out a shared request message across two services and handles custom verb templates', () => {
    const rpcs = rpcInv([
      service('acme.v1.AdminService', [
        method('Archive', 'acme.v1.SharedRequest', {
          primary: binding('POST', '/v1/{resource.id}:archive', [['resource', 'id']]),
        }),
      ]),
      service('acme.v1.PublicService', [
        method('Trigger', 'acme.v1.SharedRequest', {
          additional: [binding('POST', '/v1/{resource.id}:trigger', [['resource', 'id']])],
        }),
      ]),
    ]);
    const beforeMessages = msgInv([
      msg('acme.v1.SharedRequest', [nested('resource', 'acme.v1.Resource')]),
      msg('acme.v1.Resource', [scalar('id', 'string')]),
    ]);
    const afterMessages = msgInv([
      msg('acme.v1.SharedRequest', [nested('resource', 'acme.v1.Resource')]),
      msg('acme.v1.Resource', [scalar('id', 'bytes')]),
    ]);

    const result = diffProtobufHttpPathBindingFit({
      beforeRpcs: rpcs,
      afterRpcs: rpcs,
      beforeMessages,
      afterMessages,
    });
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toMatchObject([
      {
        code: 'broken-http-path-binding',
        fullName: 'acme.v1.AdminService',
        methodName: 'Archive',
        bindingRole: 'primary',
        path: '/v1/{resource.id}:archive',
        reason: 'unsupported-scalar-terminal',
        evidenceLevel: 'static_tool',
      },
      {
        code: 'broken-http-path-binding',
        fullName: 'acme.v1.PublicService',
        methodName: 'Trigger',
        bindingRole: 'additional',
        path: '/v1/{resource.id}:trigger',
        reason: 'unsupported-scalar-terminal',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('bounds path traversal on cyclic descriptor graphs while allowing short self-referential paths', () => {
    const cyclicMessages = msgInv([
      msg('acme.v1.Node', [nested('next', 'acme.v1.Node'), scalar('id', 'string')]),
    ]);
    const shortRpcs = rpcInv([
      service('acme.v1.GraphService', [
        method('GetNode', 'acme.v1.Node', {
          primary: binding('GET', '/v1/nodes/{next.id}', [['next', 'id']]),
        }),
      ]),
    ]);
    expect(
      diffProtobufHttpPathBindingFit({
        beforeRpcs: shortRpcs,
        afterRpcs: shortRpcs,
        beforeMessages: cyclicMessages,
        afterMessages: cyclicMessages,
      }),
    ).toMatchObject({ status: 'compared', diagnostics: [] });

    const deepRpcs = rpcInv([
      service('acme.v1.GraphService', [
        method('GetDeep', 'acme.v1.Node', {
          primary: binding('GET', '/v1/nodes/{next.next.next.id}', [
            {
              fieldPath: ['next', 'next', 'next', 'id'],
              file: 'proto/graph.proto',
              line: 9,
            },
          ]),
        }),
      ]),
    ]);
    const bounded = diffProtobufHttpPathBindingFit({
      beforeRpcs: deepRpcs,
      afterRpcs: deepRpcs,
      beforeMessages: cyclicMessages,
      afterMessages: cyclicMessages,
      maxDepth: 2,
    });
    expect(bounded.status).toBe('inconclusive');
    expect(bounded.diagnostics).toMatchObject([
      {
        code: 'path-depth-exceeded',
        side: 'before',
        segmentIndex: 2,
        segment: 'next',
        messageType: 'acme.v1.Node',
        cycleDetected: true,
        variableSource: { file: 'proto/graph.proto', line: 9 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'path-depth-exceeded',
        side: 'after',
        segmentIndex: 2,
        segment: 'next',
        messageType: 'acme.v1.Node',
        cycleDetected: true,
        variableSource: { file: 'proto/graph.proto', line: 9 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports incomplete inventories, services, and messages without fabricating breaks', () => {
    const rpcs = rpcInv(
      [
        service(
          'acme.v1.ItemService',
          [
            method('GetItem', 'acme.v1.GetItemRequest', {
              primary: binding('GET', '/v1/items/{id}', [['id']]),
            }),
          ],
          true,
        ),
      ],
      'incomplete',
    );
    const beforeMessages = msgInv([msg('acme.v1.GetItemRequest', [scalar('id', 'string')])]);
    const afterMessages = msgInv([msg('acme.v1.GetItemRequest', [], true)], 'incomplete');

    const result = diffProtobufHttpPathBindingFit({
      beforeRpcs: rpcs,
      afterRpcs: rpcs,
      beforeMessages,
      afterMessages,
    });
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.every((d) => d.evidenceLevel === 'static_tool')).toBe(true);
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'inventory-incomplete',
      'inventory-incomplete',
      'inventory-incomplete',
      'incomplete-service',
      'incomplete-service',
      'incomplete-message',
    ]);
  });

  it('rejects duplicate routes, invalid field paths, and invalid source references', () => {
    const messages = msgInv([msg('acme.v1.Req', [scalar('id', 'string')])]);
    const duplicateRoute = rpcInv([
      service('acme.v1.S', [
        method('Get', 'acme.v1.Req', {
          primary: binding('GET', '/v1/{id}', [['id']]),
          additional: [binding('GET', '/v1/{id}', [['id']])],
        }),
      ]),
    ]);
    expect(() =>
      diffProtobufHttpPathBindingFit({
        beforeRpcs: duplicateRoute,
        afterRpcs: duplicateRoute,
        beforeMessages: messages,
        afterMessages: messages,
      }),
    ).toThrow('invalid normalized input');

    const badSource = rpcInv([
      service('acme.v1.S', [
        method('Get', 'acme.v1.Req', {
          primary: {
            verb: 'GET',
            path: '/v1/{id}',
            pathVariables: [{ fieldPath: ['id'], source: { file: '../escape.proto', line: 1 } }],
          },
        }),
      ]),
    ]);
    expect(() =>
      diffProtobufHttpPathBindingFit({
        beforeRpcs: badSource,
        afterRpcs: badSource,
        beforeMessages: messages,
        afterMessages: messages,
      }),
    ).toThrow('invalid normalized input');
  });
});
