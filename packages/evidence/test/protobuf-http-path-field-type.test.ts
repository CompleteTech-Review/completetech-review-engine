import { describe, expect, it } from 'vitest';
import { diffProtobufHttpPathFieldType } from '../src/protobuf-http-path-field-type.js';

const field = (name: string, kind: 'scalar' | 'message' = 'scalar', extra: object = {}) => ({
  name,
  kind,
  ...extra,
});
const message = (fullName: string, fields: object[]) => ({ fullName, fields });
const binding = (path: string, variables: { name: string; fieldPath: string }[]) => ({
  verb: 'GET',
  path,
  body: '',
  pathVariables: variables,
});
const method = (requestType: string, bindings: object[]) => ({
  name: 'Get',
  requestType,
  responseType: 'acme.v1.Response',
  primaryHttpBinding: bindings[0],
  additionalHttpBindings: bindings.slice(1),
});
const inventory = (methods: object[], messages: object[]) => ({
  rpc: { status: 'complete', services: [{ fullName: 'acme.v1.Service', methods }] },
  messages: { status: 'complete', messages },
});
const run = (before: unknown, after: unknown) =>
  diffProtobufHttpPathFieldType({ before, after } as never);
const route = '/v1/{customer.id}';
const variable = [{ name: 'customer.id', fieldPath: 'customer.id' }];
const oldMessage = message('acme.v1.Request', [
  field('customer', 'message', { messageType: 'acme.v1.Customer' }),
]);

describe('protobuf HTTP path field type', () => {
  it('reports the first missing nested field on a retained route', () => {
    const before = inventory(
      [method('acme.v1.Request', [binding(route, variable)])],
      [oldMessage, message('acme.v1.Customer', [field('id')])],
    );
    const after = inventory(
      [method('acme.v1.Request', [binding(route, variable)])],
      [oldMessage, message('acme.v1.Customer', [field('label')])],
    );
    expect(run(before, after).diagnostics).toMatchObject([
      {
        code: 'missing-field',
        fieldPath: 'customer.id',
        segment: 'id',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('checks multiple bindings and distinguishes same field names by message type', () => {
    const paths = [
      { name: 'customer.id', fieldPath: 'customer.id' },
      { name: 'order.id', fieldPath: 'order.id' },
    ];
    const bindings = [
      binding('/v1/{customer.id}', [paths[0]!]),
      binding('/v1/{order.id}', [paths[1]!]),
    ];
    const before = inventory(
      [method('acme.v1.Request', bindings)],
      [
        message('acme.v1.Request', [
          field('customer', 'message', { messageType: 'acme.v1.Customer' }),
          field('order', 'message', { messageType: 'acme.v1.Order' }),
        ]),
        message('acme.v1.Customer', [field('id')]),
        message('acme.v1.Order', [field('id')]),
      ],
    );
    const after = inventory(
      [method('acme.v1.Request', bindings)],
      [
        message('acme.v1.Request', [
          field('customer', 'message', { messageType: 'acme.v1.Customer' }),
          field('order', 'message', { messageType: 'acme.v1.Order' }),
        ]),
        message('acme.v1.Customer', [field('id', 'message', { messageType: 'acme.v1.Nested' })]),
        message('acme.v1.Order', [field('id')]),
        message('acme.v1.Nested', []),
      ],
    );
    expect(run(before, after).diagnostics).toMatchObject([
      { code: 'incompatible-field', fieldPath: 'customer.id', segment: 'id' },
    ]);
  });

  it('reports repeated intermediate fields and accepts an unchanged scalar path', () => {
    const unchanged = inventory(
      [method('acme.v1.Request', [binding(route, variable)])],
      [oldMessage, message('acme.v1.Customer', [field('id')])],
    );
    const repeated = inventory(
      [method('acme.v1.Request', [binding(route, variable)])],
      [
        message('acme.v1.Request', [
          field('customer', 'message', { messageType: 'acme.v1.Customer', repeated: true }),
        ]),
        message('acme.v1.Customer', [field('id')]),
      ],
    );
    expect(run(unchanged, unchanged).diagnostics).toEqual([]);
    expect(run(unchanged, repeated).diagnostics).toMatchObject([
      { code: 'repeated-field', segment: 'customer' },
    ]);
  });

  it('skips removed routes and leaves unresolved external descriptors inconclusive', () => {
    const before = inventory(
      [method('acme.v1.Request', [binding(route, variable)])],
      [oldMessage, message('acme.v1.Customer', [field('id')])],
    );
    const removed = inventory([method('acme.v1.Request', [])], []);
    expect(run(before, removed).diagnostics).toEqual([]);
    const unresolved = inventory([method('acme.v1.Request', [binding(route, variable)])], []);
    expect(run(before, unresolved).diagnostics).toMatchObject([
      { code: 'descriptor-unresolved', evidenceLevel: 'static_tool' },
    ]);
  });

  it('bounds path depth and validates descriptors and explicit paths', () => {
    const tooDeep = Array.from({ length: 17 }, (_, index) => `f${index}`).join('.');
    const invalid = inventory(
      [method('acme.v1.Request', [binding('/v1/{x}', [{ name: 'x', fieldPath: tooDeep }])])],
      [],
    );
    expect(() => run(invalid, invalid)).toThrow('invalid normalized input');
  });
});
