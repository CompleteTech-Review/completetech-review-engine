import { describe, expect, it } from 'vitest';
import {
  diffProtobufRpcBodyFieldLoss,
  PROTOBUF_RPC_BODY_FIELD_LOSS_VERSION,
} from '../src/protobuf-rpc-body-field-loss.js';
import type {
  ProtobufField,
  ProtobufInventory,
  ProtobufMessage,
} from '../src/protobuf-field-delta.js';
import type {
  ProtobufRpcHttpBinding,
  ProtobufRpcHttpInventory,
  ProtobufRpcHttpMethod,
} from '../src/protobuf-rpc-http-binding-loss.js';

const source = (file: string, line: number) => ({ file, line });
const svcSrc = (line: number) => source('proto/service.proto', line);
const msgSrc = (line: number) => source('proto/messages.proto', line);

const binding = (
  verb: string,
  path: string,
  body: string,
  line?: number,
): ProtobufRpcHttpBinding => ({
  verb,
  path,
  body,
  ...(line !== undefined ? { source: svcSrc(line) } : {}),
});

const method = (
  name: string,
  requestType: string,
  primaryHttpBinding?: ProtobufRpcHttpBinding,
  additionalHttpBindings: ProtobufRpcHttpBinding[] = [],
  extra: Partial<ProtobufRpcHttpMethod> = {},
): ProtobufRpcHttpMethod => ({
  name,
  requestType,
  responseType: 'acme.v1.Item',
  ...(primaryHttpBinding ? { primaryHttpBinding } : {}),
  additionalHttpBindings,
  source: svcSrc(1),
  ...extra,
});

const rpcInventory = (
  services: ProtobufRpcHttpInventory['services'],
  status: ProtobufRpcHttpInventory['status'] = 'complete',
): ProtobufRpcHttpInventory => ({
  status,
  services,
});

const msgInventory = (
  messages: ProtobufMessage[],
  status: ProtobufInventory['status'] = 'complete',
): ProtobufInventory => ({
  status,
  messages,
});

const field = (number: number, name: string, type = 'string', line?: number): ProtobufField => ({
  number,
  name,
  type,
  ...(line !== undefined ? { source: msgSrc(line) } : {}),
});

const message = (
  fullName: string,
  fields: ProtobufField[],
  extra: Partial<ProtobufMessage> = {},
): ProtobufMessage => ({
  fullName,
  fields,
  ...extra,
});

describe('protobuf RPC body field loss', () => {
  it('reports a removed top-level body field with binding, field, and message locations', () => {
    const before = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('Update', 'acme.v1.UpdateRequest', binding('PATCH', '/v1/items/{id}', 'item', 10)),
        ],
      },
    ]);
    const after = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('Update', 'acme.v1.UpdateRequest', binding('PATCH', '/v1/items/{id}', 'item', 20)),
        ],
      },
    ]);
    const beforeMessages = msgInventory([
      message(
        'acme.v1.UpdateRequest',
        [field(1, 'id', 'string', 5), field(2, 'item', 'acme.v1.Item', 6)],
        { source: msgSrc(4) },
      ),
    ]);
    const afterMessages = msgInventory([
      message('acme.v1.UpdateRequest', [field(1, 'id', 'string', 15)], { source: msgSrc(14) }),
    ]);

    expect(diffProtobufRpcBodyFieldLoss({ before, after, beforeMessages, afterMessages })).toEqual({
      validatorVersion: PROTOBUF_RPC_BODY_FIELD_LOSS_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'lost-body-field',
          fullName: 'acme.v1.Items',
          methodName: 'Update',
          requestType: 'acme.v1.UpdateRequest',
          verb: 'PATCH',
          path: '/v1/items/{id}',
          body: 'item',
          beforeFieldNumber: 2,
          beforeFieldType: 'acme.v1.Item',
          beforeBindingSource: svcSrc(10),
          afterBindingSource: svcSrc(20),
          beforeFieldSource: msgSrc(6),
          beforeMessageSource: msgSrc(4),
          afterMessageSource: msgSrc(14),
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('checks additional bindings and matches across primary and additional positions', () => {
    const primary = binding('PATCH', '/v1/items/{id}', 'item', 10);
    const additional = binding('POST', '/v1/items/{id}:apply', 'payload', 11);
    const before = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [method('Update', 'acme.v1.UpdateRequest', primary, [additional])],
      },
    ]);
    const after = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method(
            'Update',
            'acme.v1.UpdateRequest',
            binding('POST', '/v1/items/{id}:apply', 'payload', 21),
            [binding('PATCH', '/v1/items/{id}', 'item', 20)],
          ),
        ],
      },
    ]);
    const beforeMessages = msgInventory([
      message('acme.v1.UpdateRequest', [field(1, 'item'), field(2, 'payload')]),
    ]);
    const afterMessages = msgInventory([message('acme.v1.UpdateRequest', [field(1, 'item')])]);

    expect(diffProtobufRpcBodyFieldLoss({ before, after, beforeMessages, afterMessages })).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [
        {
          code: 'lost-body-field',
          fullName: 'acme.v1.Items',
          methodName: 'Update',
          requestType: 'acme.v1.UpdateRequest',
          verb: 'POST',
          path: '/v1/items/{id}:apply',
          body: 'payload',
          beforeFieldNumber: 2,
          beforeFieldType: 'string',
          beforeBindingSource: svcSrc(11),
          afterBindingSource: svcSrc(21),
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports a renamed field retaining its number because body selectors resolve by name', () => {
    const before = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('Update', 'acme.v1.UpdateRequest', binding('PUT', '/v1/items/{id}', 'item', 10)),
        ],
      },
    ]);
    const after = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('Update', 'acme.v1.UpdateRequest', binding('PUT', '/v1/items/{id}', 'item', 20)),
        ],
      },
    ]);
    const beforeMessages = msgInventory([
      message('acme.v1.UpdateRequest', [field(1, 'item', 'acme.v1.Item', 5)]),
    ]);
    const afterMessages = msgInventory([
      message('acme.v1.UpdateRequest', [field(1, 'entry', 'acme.v1.Item', 15)]),
    ]);

    expect(diffProtobufRpcBodyFieldLoss({ before, after, beforeMessages, afterMessages })).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [
        {
          code: 'lost-body-field',
          fullName: 'acme.v1.Items',
          methodName: 'Update',
          requestType: 'acme.v1.UpdateRequest',
          verb: 'PUT',
          path: '/v1/items/{id}',
          body: 'item',
          beforeFieldNumber: 1,
          beforeFieldType: 'acme.v1.Item',
          renamedTo: 'entry',
          beforeBindingSource: svcSrc(10),
          afterBindingSource: svcSrc(20),
          beforeFieldSource: msgSrc(5),
          afterFieldSource: msgSrc(15),
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores unrelated fields with the same name in another package', () => {
    const before = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('Update', 'acme.v1.UpdateRequest', binding('PATCH', '/v1/items/{id}', 'item', 10)),
        ],
      },
    ]);
    const after = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('Update', 'acme.v1.UpdateRequest', binding('PATCH', '/v1/items/{id}', 'item', 20)),
        ],
      },
    ]);
    const beforeMessages = msgInventory([
      message('acme.v1.UpdateRequest', [field(1, 'item')]),
      message('other.v1.UpdateRequest', [field(1, 'item')]),
    ]);
    const afterMessages = msgInventory([
      message('acme.v1.UpdateRequest', [field(2, 'other')]),
      message('other.v1.UpdateRequest', [field(1, 'item')]),
    ]);

    const result = diffProtobufRpcBodyFieldLoss({ before, after, beforeMessages, afterMessages });
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toMatchObject([
      {
        code: 'lost-body-field',
        fullName: 'acme.v1.Items',
        requestType: 'acme.v1.UpdateRequest',
        body: 'item',
      },
    ]);
  });

  it('ignores empty, wildcard, and nested dotted body selectors', () => {
    const before = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('Call', 'acme.v1.Request', binding('GET', '/v1/items', '', 10), [
            binding('POST', '/v1/items', '*', 11),
            binding('PUT', '/v1/items', 'wrapper.item', 12),
          ]),
        ],
      },
    ]);
    const after = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('Call', 'acme.v1.Request', binding('GET', '/v1/items', '', 20), [
            binding('POST', '/v1/items', '*', 21),
            binding('PUT', '/v1/items', 'wrapper.item', 22),
          ]),
        ],
      },
    ]);
    const beforeMessages = msgInventory([]);
    const afterMessages = msgInventory([]);

    // Empty, wildcard, and dotted selectors are not explicit top-level body fields,
    // so missing message descriptors do not trigger diagnostics for them.
    expect(diffProtobufRpcBodyFieldLoss({ before, after, beforeMessages, afterMessages })).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [],
    });
  });

  it('ignores removed bindings and changed body selectors', () => {
    const before = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method(
            'Update',
            'acme.v1.UpdateRequest',
            binding('PATCH', '/v1/items/{id}', 'item', 10),
            [binding('POST', '/v1/items/{id}:replace', 'item', 11)],
          ),
        ],
      },
    ]);
    const after = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method(
            'Update',
            'acme.v1.UpdateRequest',
            binding('PATCH', '/v1/items/{id}', 'entry', 20),
          ),
        ],
      },
    ]);
    const beforeMessages = msgInventory([message('acme.v1.UpdateRequest', [field(1, 'item')])]);
    const afterMessages = msgInventory([message('acme.v1.UpdateRequest', [field(2, 'entry')])]);

    expect(diffProtobufRpcBodyFieldLoss({ before, after, beforeMessages, afterMessages })).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [],
    });
  });

  it('requires an unchanged RPC input type and a previously resolved top-level field', () => {
    const before = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('ChangedInput', 'acme.v1.OldRequest', binding('POST', '/v1/old', 'item', 10)),
          method(
            'NeverResolved',
            'acme.v1.NoFieldRequest',
            binding('POST', '/v1/none', 'ghost', 11),
          ),
          method(
            'ChangedOutput',
            'acme.v1.SameRequest',
            binding('POST', '/v1/same', 'item', 12),
            [],
            {
              responseType: 'acme.v1.OldResponse',
            },
          ),
        ],
      },
    ]);
    const after = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('ChangedInput', 'acme.v1.NewRequest', binding('POST', '/v1/old', 'item', 20)),
          method(
            'NeverResolved',
            'acme.v1.NoFieldRequest',
            binding('POST', '/v1/none', 'ghost', 21),
          ),
          method(
            'ChangedOutput',
            'acme.v1.SameRequest',
            binding('POST', '/v1/same', 'item', 22),
            [],
            {
              responseType: 'acme.v1.NewResponse',
            },
          ),
        ],
      },
    ]);
    const beforeMessages = msgInventory([
      message('acme.v1.OldRequest', [field(1, 'item')]),
      message('acme.v1.NoFieldRequest', [field(1, 'other')]),
      message('acme.v1.SameRequest', [field(1, 'item')]),
    ]);
    const afterMessages = msgInventory([
      message('acme.v1.NewRequest', []),
      message('acme.v1.NoFieldRequest', [field(1, 'other')]),
      message('acme.v1.SameRequest', []),
    ]);

    const result = diffProtobufRpcBodyFieldLoss({ before, after, beforeMessages, afterMessages });
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toMatchObject([
      {
        code: 'lost-body-field',
        methodName: 'ChangedOutput',
        requestType: 'acme.v1.SameRequest',
        body: 'item',
      },
    ]);
  });

  it('distinguishes a removed field from missing messages and incomplete message inventories', () => {
    const before = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('Update', 'acme.v1.UpdateRequest', binding('PATCH', '/v1/items/{id}', 'item', 10)),
        ],
      },
    ]);
    const after = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('Update', 'acme.v1.UpdateRequest', binding('PATCH', '/v1/items/{id}', 'item', 20)),
        ],
      },
    ]);
    const beforeMessages = msgInventory([message('acme.v1.UpdateRequest', [field(1, 'item')])]);

    // Missing after message descriptor -> inconclusive + missing-message, not lost-body-field.
    expect(
      diffProtobufRpcBodyFieldLoss({
        before,
        after,
        beforeMessages,
        afterMessages: msgInventory([]),
      }),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'missing-message',
          fullName: 'acme.v1.Items',
          methodName: 'Update',
          requestType: 'acme.v1.UpdateRequest',
          side: 'after',
          verb: 'PATCH',
          path: '/v1/items/{id}',
          body: 'item',
          evidenceLevel: 'static_tool',
        },
      ],
    });

    // Incomplete after message inventory -> suppresses lost-body-field.
    expect(
      diffProtobufRpcBodyFieldLoss({
        before,
        after,
        beforeMessages,
        afterMessages: msgInventory([message('acme.v1.UpdateRequest', [])], 'incomplete'),
      }),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'message-inventory-incomplete',
          side: 'after',
          evidenceLevel: 'static_tool',
        },
      ],
    });

    // Unknown before message inventory -> inconclusive, no false lost-body-field.
    expect(
      diffProtobufRpcBodyFieldLoss({
        before,
        after,
        beforeMessages: msgInventory(
          [message('acme.v1.UpdateRequest', [field(1, 'item')])],
          'unknown',
        ),
        afterMessages: msgInventory([message('acme.v1.UpdateRequest', [])]),
      }),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'message-inventory-unknown',
          side: 'before',
          evidenceLevel: 'static_tool',
        },
      ],
    });

    // Incomplete after message descriptor -> inconclusive + incomplete-message, no lost-body-field.
    expect(
      diffProtobufRpcBodyFieldLoss({
        before,
        after,
        beforeMessages,
        afterMessages: msgInventory([
          message('acme.v1.UpdateRequest', [], { incomplete: true, source: msgSrc(9) }),
        ]),
      }),
    ).toEqual({
      validatorVersion: '1.0.0',
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'incomplete-message',
          fullName: 'acme.v1.Items',
          methodName: 'Update',
          requestType: 'acme.v1.UpdateRequest',
          side: 'after',
          source: msgSrc(9),
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('produces identical diagnostics regardless of service, binding, or message order', () => {
    const svcA = {
      fullName: 'alpha.v1.A',
      methods: [method('Update', 'alpha.v1.AReq', binding('PATCH', '/a', 'body_a', 1))],
    };
    const svcB = {
      fullName: 'beta.v1.B',
      methods: [method('Update', 'beta.v1.BReq', binding('PATCH', '/b', 'body_b', 2))],
    };
    const msgA = message('alpha.v1.AReq', [field(1, 'body_a')]);
    const msgB = message('beta.v1.BReq', [field(1, 'body_b')]);

    const first = diffProtobufRpcBodyFieldLoss({
      before: rpcInventory([svcA, svcB]),
      after: rpcInventory([svcA, svcB]),
      beforeMessages: msgInventory([msgA, msgB]),
      afterMessages: msgInventory([message('alpha.v1.AReq', []), message('beta.v1.BReq', [])]),
    });
    const second = diffProtobufRpcBodyFieldLoss({
      before: rpcInventory([svcB, svcA]),
      after: rpcInventory([svcB, svcA]),
      beforeMessages: msgInventory([msgB, msgA]),
      afterMessages: msgInventory([message('beta.v1.BReq', []), message('alpha.v1.AReq', [])]),
    });

    expect(second).toEqual(first);
    expect(first.diagnostics.map((d) => ('fullName' in d ? d.fullName : ''))).toEqual([
      'alpha.v1.A',
      'beta.v1.B',
    ]);
  });

  it('rejects duplicate descriptors, duplicate field names, and invalid inputs', () => {
    const validRpc = rpcInventory([
      {
        fullName: 'acme.v1.Items',
        methods: [
          method('Update', 'acme.v1.UpdateRequest', binding('PATCH', '/v1/items/{id}', 'item', 10)),
        ],
      },
    ]);
    const validMsg = msgInventory([message('acme.v1.UpdateRequest', [field(1, 'item')])]);

    // Duplicate service descriptors.
    expect(() =>
      diffProtobufRpcBodyFieldLoss({
        before: rpcInventory([validRpc.services[0]!, validRpc.services[0]!]),
        after: validRpc,
        beforeMessages: validMsg,
        afterMessages: validMsg,
      }),
    ).toThrow('invalid normalized input');

    // Duplicate message descriptors.
    expect(() =>
      diffProtobufRpcBodyFieldLoss({
        before: validRpc,
        after: validRpc,
        beforeMessages: msgInventory([
          message('acme.v1.UpdateRequest', [field(1, 'item')]),
          message('acme.v1.UpdateRequest', [field(1, 'item')]),
        ]),
        afterMessages: validMsg,
      }),
    ).toThrow('invalid normalized input');

    // Duplicate field numbers within a message.
    expect(() =>
      diffProtobufRpcBodyFieldLoss({
        before: validRpc,
        after: validRpc,
        beforeMessages: msgInventory([
          message('acme.v1.UpdateRequest', [field(1, 'item'), field(1, 'other')]),
        ]),
        afterMessages: validMsg,
      }),
    ).toThrow('invalid normalized input');

    // Duplicate field names within a message.
    expect(() =>
      diffProtobufRpcBodyFieldLoss({
        before: validRpc,
        after: validRpc,
        beforeMessages: msgInventory([
          message('acme.v1.UpdateRequest', [field(1, 'item'), field(2, 'item')]),
        ]),
        afterMessages: validMsg,
      }),
    ).toThrow('invalid normalized input');

    // Invalid top-level input.
    expect(() => diffProtobufRpcBodyFieldLoss(null as never)).toThrow('invalid normalized input');
  });
});
