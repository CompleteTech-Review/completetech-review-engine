import { describe, expect, it } from 'vitest';
import { diffProtobufRpcJsonRenameImpact as diff } from '../src/protobuf-rpc-json-rename-impact.js';
import type { ProtobufServiceInventory } from '../src/protobuf-rpc-delta.js';
import type { ProtobufRpcJsonMessageInventory } from '../src/protobuf-rpc-json-rename-impact.js';

const services = (
  methods: { name: string; requestType: string; responseType: string }[] = [],
): ProtobufServiceInventory => ({
  status: 'complete',
  services: [{ fullName: 'acme.v1.Api', methods }],
});
const field = (
  number: number,
  jsonName: string,
  messageType?: string,
  extra: Record<string, unknown> = {},
) => ({
  number,
  name: `field_${number}`,
  jsonName,
  ...(messageType ? { messageType } : {}),
  ...extra,
});
const messages = (
  items: ProtobufRpcJsonMessageInventory['messages'],
): ProtobufRpcJsonMessageInventory => ({ status: 'complete', messages: items });
const run = (
  before: ProtobufRpcJsonMessageInventory,
  after: ProtobufRpcJsonMessageInventory,
  methods = [{ name: 'Call', requestType: 'acme.v1.Root', responseType: 'acme.v1.Root' }],
) =>
  diff({
    beforeServices: services(methods),
    afterServices: services(methods),
    beforeMessages: before,
    afterMessages: after,
  });

describe('protobuf RPC JSON rename impact', () => {
  it('traces nested shared messages independently through request and response using the shortest deterministic path', () => {
    const old = messages([
      {
        fullName: 'acme.v1.Root',
        fields: [field(9, 'z', 'acme.v1.Shared'), field(2, 'a', 'acme.v1.Shared')],
      },
      { fullName: 'acme.v1.Shared', fields: [field(7, 'old_key')] },
    ]);
    const now = messages([
      {
        fullName: 'acme.v1.Root',
        fields: [field(9, 'z', 'acme.v1.Shared'), field(2, 'a', 'acme.v1.Shared')],
      },
      { fullName: 'acme.v1.Shared', fields: [field(7, 'newKey')] },
    ]);
    const result = run(old, now);
    expect(result.status).toBe('compared');
    expect(result.impacts.map((x) => [x.direction, x.fieldPath])).toEqual([
      ['request', [2, 7]],
      ['response', [2, 7]],
    ]);
  });

  it('ignores an explicit JSON name that preserves the effective name and scopes equal short names by package', () => {
    const old = messages([
      { fullName: 'one.Root', fields: [field(1, 'id', 'one.Shared')] },
      { fullName: 'one.Shared', fields: [field(1, 'same')] },
      { fullName: 'two.Shared', fields: [field(1, 'same')] },
    ]);
    const now = messages([
      { fullName: 'one.Root', fields: [field(1, 'id', 'one.Shared')] },
      { fullName: 'one.Shared', fields: [field(1, 'same', undefined, { name: 'renamed' })] },
      { fullName: 'two.Shared', fields: [field(1, 'changed')] },
    ]);
    const result = run(old, now, [
      { name: 'Call', requestType: 'one.Root', responseType: 'two.Shared' },
    ]);
    expect(result.impacts.map((x) => [x.messageName, x.direction])).toEqual([
      ['two.Shared', 'response'],
    ]);
  });

  it('handles cycles and excludes methods removed in the same change', () => {
    const old = messages([
      { fullName: 'acme.v1.Root', fields: [field(1, 'next', 'acme.v1.Loop')] },
      { fullName: 'acme.v1.Loop', fields: [field(1, 'back', 'acme.v1.Root'), field(2, 'old')] },
    ]);
    const now = messages([
      { fullName: 'acme.v1.Root', fields: [field(1, 'next', 'acme.v1.Loop')] },
      { fullName: 'acme.v1.Loop', fields: [field(1, 'back', 'acme.v1.Root'), field(2, 'new')] },
    ]);
    const result = diff({
      beforeServices: services([
        { name: 'Gone', requestType: 'acme.v1.Root', responseType: 'acme.v1.Root' },
      ]),
      afterServices: services(),
      beforeMessages: old,
      afterMessages: now,
    });
    expect(result.impacts).toEqual([]);
  });

  it('keeps incomplete descriptors inconclusive and distinguishes unresolved references', () => {
    const old = messages([
      { fullName: 'acme.v1.Root', fields: [field(1, 'child', undefined, { unresolved: true })] },
      { fullName: 'acme.v1.Child', fields: [field(2, 'old')] },
    ]);
    const now = messages([
      {
        fullName: 'acme.v1.Root',
        incomplete: true,
        fields: [field(1, 'child', undefined, { unresolved: true })],
      },
      { fullName: 'acme.v1.Child', fields: [field(2, 'new')] },
    ]);
    const result = run(old, now);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((x) => x.code)).toContain('unresolved-message-reference');
    expect(result.diagnostics.map((x) => x.code)).toContain('incomplete-message');
    const dangling = run(
      messages([{ fullName: 'acme.v1.Root', fields: [field(1, 'child', 'external.v1.Child')] }]),
      messages([{ fullName: 'acme.v1.Root', fields: [field(1, 'child', 'external.v1.Child')] }]),
    );
    expect(dangling.status).toBe('inconclusive');
    expect(dangling.diagnostics).toContainEqual({
      code: 'unresolved-message-reference',
      side: 'after',
      fullName: 'acme.v1.Root',
      evidenceLevel: 'static_tool',
    });
  });
});
