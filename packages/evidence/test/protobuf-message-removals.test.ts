import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_MESSAGE_REMOVALS_VERSION,
  diffProtobufMessageRemovals,
} from '../src/protobuf-message-removals.js';
import type { ProtobufInventory, ProtobufMessage } from '../src/protobuf-field-delta.js';

const message = (
  fullName: string,
  fields: ProtobufMessage['fields'] = [],
  source?: ProtobufMessage['source'],
): ProtobufMessage => ({ fullName, fields, ...(source ? { source } : {}) });
const inventory = (
  messages: ProtobufMessage[],
  status: ProtobufInventory['status'] = 'complete',
): ProtobufInventory => ({ status, messages });
const diff = (before: unknown, after: unknown) =>
  diffProtobufMessageRemovals({ before, after } as never);

describe('protobuf message removals', () => {
  it('reports a removed empty message once with its source location', () => {
    const result = diff(
      inventory([message('acme.v1.Empty', [], { file: 'proto/empty.proto', line: 8 })]),
      inventory([]),
    );
    expect(result).toEqual({
      validatorVersion: PROTOBUF_MESSAGE_REMOVALS_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'removed-message',
          fullName: 'acme.v1.Empty',
          beforeSource: { file: 'proto/empty.proto', line: 8 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('keeps repeated short names in different packages distinct', () => {
    const result = diff(
      inventory([message('acme.v1.Record'), message('beta.v1.Record')]),
      inventory([message('beta.v1.Record')]),
    );
    expect(
      result.diagnostics
        .filter((entry) => entry.code === 'removed-message')
        .map((entry) => entry.fullName),
    ).toEqual(['acme.v1.Record']);
  });

  it('does not report a retained message that only lost fields', () => {
    const result = diff(
      inventory([
        message('acme.v1.Record', [
          { number: 1, name: 'id', type: 'string' },
          { number: 2, name: 'label', type: 'string' },
        ]),
      ]),
      inventory([message('acme.v1.Record', [{ number: 1, name: 'id', type: 'string' }])]),
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('is deterministic across inventory order and rejects duplicate full names', () => {
    const before = inventory([message('zeta.v1.Item'), message('alpha.v1.Item')]);
    const after = inventory([]);
    expect(diff(before, after)).toEqual(diff(inventory([...before.messages].reverse()), after));
    expect(
      diff(before, after)
        .diagnostics.filter((entry) => entry.code === 'removed-message')
        .map((entry) => entry.fullName),
    ).toEqual(['alpha.v1.Item', 'zeta.v1.Item']);
    expect(() => diff(inventory([message('acme.v1.Dup'), message('acme.v1.Dup')]), after)).toThrow(
      'invalid normalized input',
    );
  });

  it('suppresses absence claims for incomplete or unknown head inventories', () => {
    for (const status of ['incomplete', 'unknown'] as const) {
      const result = diff(inventory([message('acme.v1.Gone')]), inventory([], status));
      expect(result.status).toBe('inconclusive');
      expect(result.diagnostics).toEqual([
        {
          code: status === 'unknown' ? 'inventory-unknown' : 'inventory-incomplete',
          side: 'after',
          evidenceLevel: 'static_tool',
        },
      ]);
    }
  });
});
