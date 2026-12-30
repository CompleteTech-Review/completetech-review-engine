import { describe, expect, it } from 'vitest';
import {
  diffProtobufFieldNames,
  type ProtobufNameField,
  type ProtobufNameInventory,
  type ProtobufNameMessage,
} from '../src/protobuf-field-name-delta.js';

const field = (
  number: number,
  name: string,
  jsonName: string,
  wireType = 'string',
  source?: { file: string; line: number },
): ProtobufNameField => ({ number, name, jsonName, wireType, ...(source ? { source } : {}) });
const message = (
  fullName: string,
  fields: ProtobufNameField[],
  extra: Partial<ProtobufNameMessage> = {},
): ProtobufNameMessage => ({ fullName, fields, ...extra });
const inventory = (
  messages: ProtobufNameMessage[],
  status: ProtobufNameInventory['status'] = 'complete',
): ProtobufNameInventory => ({ status, messages });
const diff = (before: unknown, after: unknown) =>
  diffProtobufFieldNames({ before, after } as never);

describe('protobuf field source-name delta', () => {
  it('reports a source rename independently when an explicit JSON alias is stable', () => {
    const result = diff(
      inventory([
        message('acme.v1.User', [
          field(1, 'user_id', 'id', 'string', { file: 'user.proto', line: 4 }),
        ]),
      ]),
      inventory([
        message('acme.v1.User', [
          field(1, 'account_id', 'id', 'string', { file: 'user.proto', line: 9 }),
        ]),
      ]),
    );
    expect(result.status).toBe('compared');
    expect(result.changes).toEqual([
      {
        code: 'source-field-rename',
        fullName: 'acme.v1.User',
        fieldNumber: 1,
        beforeName: 'user_id',
        afterName: 'account_id',
        beforeJsonName: 'id',
        afterJsonName: 'id',
        wireType: 'string',
        beforeSource: { file: 'user.proto', line: 4 },
        afterSource: { file: 'user.proto', line: 9 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('scopes equal numbers to fully qualified messages', () => {
    const result = diff(
      inventory([
        message('a.v1.Item', [field(1, 'old_a', 'oldA')]),
        message('b.v1.Item', [field(1, 'same', 'same')]),
      ]),
      inventory([
        message('a.v1.Item', [field(1, 'new_a', 'newA')]),
        message('b.v1.Item', [field(1, 'same', 'same')]),
      ]),
    );
    expect(result.changes.map((change) => [change.fullName, change.code])).toEqual([
      ['a.v1.Item', 'source-field-rename'],
      ['a.v1.Item', 'changed-json-name'],
    ]);
  });

  it('reports type edits separately from source-name edits', () => {
    const result = diff(
      inventory([message('acme.v1.Event', [field(4, 'payload', 'payload')])]),
      inventory([message('acme.v1.Event', [field(4, 'payload', 'payload', 'bytes')])]),
    );
    expect(result.changes).toEqual([
      {
        code: 'changed-wire-type',
        fullName: 'acme.v1.Event',
        fieldNumber: 4,
        beforeName: 'payload',
        afterName: 'payload',
        beforeJsonName: 'payload',
        afterJsonName: 'payload',
        beforeWireType: 'string',
        afterWireType: 'bytes',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not pair fields across a number change', () => {
    const result = diff(
      inventory([message('acme.v1.Event', [field(1, 'old_name', 'oldName')])]),
      inventory([message('acme.v1.Event', [field(2, 'new_name', 'newName')])]),
    );
    expect(result.changes).toEqual([]);
  });

  it('withholds comparisons for a message with duplicate field numbers', () => {
    const result = diff(
      inventory([
        message('acme.v1.Event', [field(1, 'old', 'old'), field(1, 'duplicate', 'duplicate')]),
      ]),
      inventory([message('acme.v1.Event', [field(1, 'new', 'new')])]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-message',
        fullName: 'acme.v1.Event',
        side: 'before',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('withholds changes when either inventory or retained message is incomplete', () => {
    const before = inventory([message('acme.v1.Event', [field(1, 'old', 'old')])]);
    const after = inventory(
      [message('acme.v1.Event', [field(1, 'new', 'new')], { incomplete: true })],
      'incomplete',
    );
    const result = diff(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.changes).toEqual([]);
    expect(result.diagnostics).toEqual([
      { code: 'inventory-incomplete', side: 'after', evidenceLevel: 'static_tool' },
      {
        code: 'incomplete-message',
        fullName: 'acme.v1.Event',
        side: 'after',
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});
