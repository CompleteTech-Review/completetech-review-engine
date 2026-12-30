import { describe, expect, it } from 'vitest';
import {
  diffProtobufOneofMembership,
  type ProtobufOneofField,
  type ProtobufOneofInventory,
  type ProtobufOneofMessage,
} from '../src/protobuf-oneof-membership.js';

const field = (
  number: number,
  oneof?: string,
  extra: Partial<ProtobufOneofField> = {},
): ProtobufOneofField => ({
  number,
  name: `field_${number}`,
  type: 'string',
  ...(oneof === undefined ? {} : { oneof }),
  ...extra,
});
const message = (
  fullName: string,
  fields: ProtobufOneofField[],
  extra: Partial<ProtobufOneofMessage> = {},
): ProtobufOneofMessage => ({ fullName, fields, ...extra });
const inventory = (
  messages: ProtobufOneofMessage[],
  status: ProtobufOneofInventory['status'] = 'complete',
): ProtobufOneofInventory => ({ status, messages });
const diff = (before: ProtobufOneofInventory, after: ProtobufOneofInventory) =>
  diffProtobufOneofMembership({ before, after });

describe('protobuf oneof membership delta', () => {
  it('reports fields joining a group with the affected peers and source references', () => {
    const result = diff(
      inventory([
        message('acme.v1.Value', [
          field(1, undefined, { source: { file: 'value.proto', line: 3 } }),
          field(2),
        ]),
      ]),
      inventory([
        message('acme.v1.Value', [
          field(1, 'choice', { source: { file: 'value.proto', line: 8 } }),
          field(2, 'choice', { source: { file: 'value.proto', line: 9 } }),
        ]),
      ]),
    );
    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-oneof-membership',
        fullName: 'acme.v1.Value',
        fieldNumber: 1,
        fieldName: 'field_1',
        beforePeers: [],
        afterPeers: [2],
        beforeSource: { file: 'value.proto', line: 3 },
        afterSource: { file: 'value.proto', line: 8 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'changed-oneof-membership',
        fullName: 'acme.v1.Value',
        fieldNumber: 2,
        fieldName: 'field_2',
        beforePeers: [],
        afterPeers: [1],
        afterSource: { file: 'value.proto', line: 9 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('reports splitting a group and compares fields by message and number', () => {
    const result = diff(
      inventory([
        message('z.Msg', [field(2, 'pair'), field(1, 'pair')]),
        message('a.Msg', [field(1, 'pair'), field(2, 'pair')]),
      ]),
      inventory([
        message('z.Msg', [field(2), field(1, 'pair')]),
        message('a.Msg', [field(1), field(2, 'pair')]),
      ]),
    );
    expect(result.diagnostics).toMatchObject([
      { fullName: 'a.Msg', fieldNumber: 1, beforePeers: [2], afterPeers: [] },
      { fullName: 'a.Msg', fieldNumber: 2, beforePeers: [1], afterPeers: [] },
      { fullName: 'z.Msg', fieldNumber: 1, beforePeers: [2], afterPeers: [] },
      { fullName: 'z.Msg', fieldNumber: 2, beforePeers: [1], afterPeers: [] },
    ]);
  });

  it('ignores reordering and pure group renames', () => {
    const before = inventory([message('acme.Msg', [field(2, 'old'), field(1, 'old')])]);
    const after = inventory([message('acme.Msg', [field(1, 'renamed'), field(2, 'renamed')])]);
    expect(diff(before, after).diagnostics).toEqual([]);
  });

  it('reports a proto3 optional field entering an explicit oneof', () => {
    const result = diff(
      inventory([
        message('acme.Msg', [
          field(1, 'optional_1', { syntheticOptionalOneof: true }),
          field(2, 'choice'),
        ]),
      ]),
      inventory([message('acme.Msg', [field(1, 'choice'), field(2, 'choice')])]),
    );

    expect(result.diagnostics).toMatchObject([
      { code: 'changed-oneof-membership', fieldNumber: 1, beforePeers: [], afterPeers: [2] },
      { code: 'changed-oneof-membership', fieldNumber: 2, beforePeers: [], afterPeers: [1] },
    ]);
  });

  it('reports a field leaving an explicit oneof for a proto3 optional synthetic oneof', () => {
    const result = diff(
      inventory([message('acme.Msg', [field(1, 'choice'), field(2, 'choice')])]),
      inventory([
        message('acme.Msg', [
          field(1, 'optional_1', { syntheticOptionalOneof: true }),
          field(2, 'choice'),
        ]),
      ]),
    );

    expect(result.diagnostics).toMatchObject([
      { code: 'changed-oneof-membership', fieldNumber: 1, beforePeers: [2], afterPeers: [] },
      { code: 'changed-oneof-membership', fieldNumber: 2, beforePeers: [1], afterPeers: [] },
    ]);
  });

  it('rejects duplicate field numbers and invalid oneof membership', () => {
    expect(() =>
      diff(inventory([message('acme.Msg', [field(1), field(1, 'choice')])]), inventory([])),
    ).toThrow('invalid normalized input');
    expect(() =>
      diff(
        inventory([
          message('acme.Msg', [
            field(1, 'choice', { syntheticOptionalOneof: true }),
            field(2, 'choice'),
          ]),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid normalized input');
  });

  it('suppresses synthetic optional groups and reports unresolved or incomplete data', () => {
    const syntheticBefore = inventory([
      message('acme.Msg', [field(1, 'optional_1', { syntheticOptionalOneof: true })]),
    ]);
    const syntheticAfter = inventory([
      message('acme.Msg', [field(1, 'optional_new', { syntheticOptionalOneof: true })]),
    ]);
    expect(diff(syntheticBefore, syntheticAfter).diagnostics).toEqual([]);

    const uncertain = diff(
      inventory(
        [
          message('acme.Msg', [field(1, 'choice'), field(2, undefined, { unresolved: true })], {
            incomplete: true,
          }),
        ],
        'incomplete',
      ),
      inventory([message('acme.Msg', [field(1, 'choice'), field(2, 'choice')])]),
    );
    expect(uncertain.status).toBe('inconclusive');
    expect(uncertain.diagnostics.map((item) => item.code)).toContain('inventory-incomplete');
    expect(uncertain.diagnostics.map((item) => item.code)).toContain('incomplete-message');
    expect(uncertain.diagnostics.map((item) => item.code)).toContain('unresolved-field');
  });

  it('suppresses peer comparisons when either message inventory is incomplete', () => {
    for (const incompleteSide of ['before', 'after'] as const) {
      const before = inventory([
        message(
          'acme.Msg',
          incompleteSide === 'before'
            ? [field(1, 'choice')]
            : [field(1, 'choice'), field(2, 'choice')],
          incompleteSide === 'before' ? { incomplete: true } : {},
        ),
      ]);
      const after = inventory([
        message(
          'acme.Msg',
          incompleteSide === 'after'
            ? [field(1, 'choice')]
            : [field(1, 'choice'), field(2, 'choice')],
          incompleteSide === 'after' ? { incomplete: true } : {},
        ),
      ]);

      const result = diff(before, after);

      expect(result.status).toBe('inconclusive');
      expect(result.diagnostics).toContainEqual({
        code: 'incomplete-message',
        fullName: 'acme.Msg',
        side: incompleteSide,
        evidenceLevel: 'static_tool',
      });
      expect(result.diagnostics.some((item) => item.code === 'changed-oneof-membership')).toBe(
        false,
      );
    }
  });
});
