import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_JSON_FIELD_NAMES_VERSION,
  diffProtobufJsonFieldNames,
  type ProtobufJsonInventory,
  type ProtobufJsonMessage,
} from '../src/protobuf-json-field-names.js';

const message = (fullName: string, fields: ProtobufJsonMessage['fields']): ProtobufJsonMessage => ({
  fullName,
  fields,
});
const inventory = (
  messages: ProtobufJsonMessage[],
  status: ProtobufJsonInventory['status'] = 'complete',
) => ({
  status,
  messages,
});
const field = (number: number, name: string, jsonName: string, file: string, line: number) => ({
  number,
  name,
  jsonName,
  source: { file, line },
});
const diff = (before: unknown, after: unknown) =>
  diffProtobufJsonFieldNames({ before, after } as never);

describe('protobuf JSON name changes', () => {
  it('does not report an explicit override that preserves the effective JSON name', () => {
    const result = diff(
      inventory([message('acme.v1.User', [field(1, 'user_id', 'userId', 'proto/user.proto', 3)])]),
      inventory([message('acme.v1.User', [field(1, 'id', 'userId', 'proto/user.proto', 4)])]),
    );
    expect(result).toEqual({
      validatorVersion: PROTOBUF_JSON_FIELD_NAMES_VERSION,
      status: 'compared',
      diagnostics: [],
    });
  });

  it('reports changed effective names with both protobuf and JSON names and locations', () => {
    const result = diff(
      inventory([message('acme.v1.User', [field(1, 'user_id', 'userId', 'proto/old.proto', 3)])]),
      inventory([
        message('acme.v1.User', [field(1, 'user_id', 'accountId', 'proto/new.proto', 8)]),
      ]),
    );
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-json-name',
        fullName: 'acme.v1.User',
        fieldNumber: 1,
        beforeFieldName: 'user_id',
        afterFieldName: 'user_id',
        beforeJsonName: 'userId',
        afterJsonName: 'accountId',
        beforeSource: { file: 'proto/old.proto', line: 3 },
        afterSource: { file: 'proto/new.proto', line: 8 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('scopes field numbers to fully qualified messages and sorts reordered inventories', () => {
    const before = inventory([
      message('zeta.Msg', [field(2, 'y', 'y', 'z.proto', 3), field(1, 'x', 'x', 'z.proto', 2)]),
      message('alpha.Msg', [field(2, 'y', 'y', 'a.proto', 3), field(1, 'x', 'oldX', 'a.proto', 2)]),
    ]);
    const after = inventory([
      message('alpha.Msg', [field(1, 'x', 'newX', 'a.proto', 4), field(2, 'y', 'y', 'a.proto', 3)]),
      message('zeta.Msg', [field(1, 'x', 'x', 'z.proto', 2), field(2, 'y', 'y', 'z.proto', 3)]),
    ]);
    const expected = diff(before, after);
    const reorderedBefore = [...before.messages]
      .reverse()
      .map((item) => ({ ...item, fields: [...item.fields].reverse() }));
    const reorderedAfter = [...after.messages]
      .reverse()
      .map((item) => ({ ...item, fields: [...item.fields].reverse() }));
    expect(diff(inventory(reorderedBefore), inventory(reorderedAfter))).toEqual(expected);
    expect(expected.diagnostics).toHaveLength(1);
    expect(expected.diagnostics[0]).toMatchObject({ fullName: 'alpha.Msg', fieldNumber: 1 });
  });

  it('makes duplicate field numbers inconclusive', () => {
    const result = diff(
      inventory([message('acme.Msg', [field(1, 'a', 'a', 'a.proto', 1)])]),
      inventory([
        message('acme.Msg', [field(1, 'a', 'a', 'b.proto', 1), field(1, 'b', 'b', 'b.proto', 2)]),
      ]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'duplicate-field-number',
        fullName: 'acme.Msg',
        side: 'after',
        fieldNumber: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('makes ambiguous effective JSON keys inconclusive', () => {
    const result = diff(
      inventory([message('acme.Msg', [field(1, 'a', 'a', 'old.proto', 1)])]),
      inventory([
        message('acme.Msg', [
          field(1, 'a', 'same', 'new.proto', 1),
          field(2, 'b', 'same', 'new.proto', 2),
        ]),
      ]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'ambiguous-json-name',
        fullName: 'acme.Msg',
        side: 'after',
        jsonName: 'same',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('makes missing effective JSON names and incomplete inventories inconclusive', () => {
    const missing = diff(
      inventory([message('acme.Msg', [field(1, 'a', 'a', 'old.proto', 1)])]),
      inventory([
        message('acme.Msg', [
          { number: 1, name: 'a', source: { file: 'new.proto', line: 1 } } as never,
        ]),
      ]),
    );
    expect(missing.status).toBe('inconclusive');
    expect(missing.diagnostics).toEqual([
      {
        code: 'missing-json-name',
        fullName: 'acme.Msg',
        side: 'after',
        fieldNumber: 1,
        evidenceLevel: 'static_tool',
      },
    ]);

    const incomplete = diff(
      inventory([message('acme.Msg', [field(1, 'a', 'a', 'old.proto', 1)])]),
      inventory([message('acme.Msg', [field(1, 'a', 'b', 'new.proto', 1)])], 'incomplete'),
    );
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.diagnostics[0]).toEqual({
      code: 'inventory-incomplete',
      side: 'after',
      evidenceLevel: 'static_tool',
    });
    expect(incomplete.diagnostics).toHaveLength(1);
  });

  it('does not report removed fields or compare partial messages', () => {
    const removed = diff(
      inventory([message('acme.Msg', [field(1, 'gone', 'gone', 'old.proto', 1)])]),
      inventory([message('acme.Msg', [])]),
    );
    expect(removed).toMatchObject({ status: 'compared', diagnostics: [] });

    const partial = diff(
      inventory([message('acme.Msg', [field(1, 'a', 'oldA', 'old.proto', 1)])]),
      inventory([
        { ...message('acme.Msg', [field(1, 'a', 'newA', 'new.proto', 1)]), incomplete: true },
      ]),
    );
    expect(partial.status).toBe('inconclusive');
    expect(partial.diagnostics).toEqual([
      {
        code: 'incomplete-message',
        fullName: 'acme.Msg',
        side: 'after',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects duplicate message identities and oversized inventories', () => {
    expect(() =>
      diff(inventory([message('acme.Msg', []), message('acme.Msg', [])]), inventory([])),
    ).toThrow('invalid normalized input');
    expect(() =>
      diff(
        inventory(Array.from({ length: 1001 }, (_, i) => message(`acme.M${i}`, []))),
        inventory([]),
      ),
    ).toThrow('invalid normalized input');
  });
});
