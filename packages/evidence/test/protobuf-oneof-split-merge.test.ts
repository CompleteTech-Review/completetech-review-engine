import { describe, expect, it } from 'vitest';
import type {
  ProtobufOneofField,
  ProtobufOneofInventory,
  ProtobufOneofMessage,
} from '../src/protobuf-oneof-membership.js';
import {
  diffProtobufOneofSplitMerge,
  PROTOBUF_ONEOF_MAX_COMPARED_PAIRS,
} from '../src/protobuf-oneof-split-merge.js';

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
): ProtobufOneofMessage => ({
  fullName,
  fields,
  ...extra,
});
const inventory = (
  messages: ProtobufOneofMessage[],
  status: ProtobufOneofInventory['status'] = 'complete',
): ProtobufOneofInventory => ({ status, messages });
const diff = (before: ProtobufOneofInventory, after: ProtobufOneofInventory) =>
  diffProtobufOneofSplitMerge({ before, after });

describe('protobuf oneof split and merge', () => {
  it('reports newly mutually exclusive pairs when two disjoint groups merge', () => {
    const result = diff(
      inventory([
        message('acme.v1.Choice', [
          field(1, 'left', { source: { file: 'choice.proto', line: 4 } }),
          field(2, 'left', { source: { file: 'choice.proto', line: 5 } }),
          field(3, 'right', { source: { file: 'choice.proto', line: 8 } }),
          field(4, 'right', { source: { file: 'choice.proto', line: 9 } }),
        ]),
      ]),
      inventory([
        message('acme.v1.Choice', [
          field(4, 'combined', { source: { file: 'choice.proto', line: 17 } }),
          field(2, 'combined', { source: { file: 'choice.proto', line: 15 } }),
          field(3, 'combined', { source: { file: 'choice.proto', line: 16 } }),
          field(1, 'combined', { source: { file: 'choice.proto', line: 14 } }),
        ]),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      scope: 'message-structure-only',
      diagnostics: [],
      changes: [
        {
          code: 'gained-mutual-exclusion',
          fullName: 'acme.v1.Choice',
          fieldNumbers: [1, 3],
          beforeSources: [
            { file: 'choice.proto', line: 4 },
            { file: 'choice.proto', line: 8 },
          ],
          afterSources: [
            { file: 'choice.proto', line: 14 },
            { file: 'choice.proto', line: 16 },
          ],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'gained-mutual-exclusion',
          fullName: 'acme.v1.Choice',
          fieldNumbers: [1, 4],
          beforeSources: [
            { file: 'choice.proto', line: 4 },
            { file: 'choice.proto', line: 9 },
          ],
          afterSources: [
            { file: 'choice.proto', line: 14 },
            { file: 'choice.proto', line: 17 },
          ],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'gained-mutual-exclusion',
          fullName: 'acme.v1.Choice',
          fieldNumbers: [2, 3],
          beforeSources: [
            { file: 'choice.proto', line: 5 },
            { file: 'choice.proto', line: 8 },
          ],
          afterSources: [
            { file: 'choice.proto', line: 15 },
            { file: 'choice.proto', line: 16 },
          ],
          evidenceLevel: 'static_tool',
        },
        {
          code: 'gained-mutual-exclusion',
          fullName: 'acme.v1.Choice',
          fieldNumbers: [2, 4],
          beforeSources: [
            { file: 'choice.proto', line: 5 },
            { file: 'choice.proto', line: 9 },
          ],
          afterSources: [
            { file: 'choice.proto', line: 15 },
            { file: 'choice.proto', line: 17 },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('reports lost mutual exclusion when one member leaves several peers', () => {
    const result = diff(
      inventory([
        message('acme.v1.Choice', [
          field(1, 'group'),
          field(2, 'group'),
          field(3, 'group'),
          field(4, 'group'),
        ]),
      ]),
      inventory([
        message('acme.v1.Choice', [
          field(1, 'group'),
          field(2, 'group'),
          field(3, 'group'),
          field(4),
        ]),
      ]),
    );

    expect(result.status).toBe('compared');
    expect(result.scope).toBe('message-structure-only');
    expect(result.changes.map(({ code, fieldNumbers }) => ({ code, fieldNumbers }))).toEqual([
      { code: 'lost-mutual-exclusion', fieldNumbers: [1, 4] },
      { code: 'lost-mutual-exclusion', fieldNumbers: [2, 4] },
      { code: 'lost-mutual-exclusion', fieldNumbers: [3, 4] },
    ]);
  });

  it('ignores removed and added field numbers when comparing retained pairs', () => {
    const result = diff(
      inventory([
        message('acme.v1.Choice', [field(1, 'group'), field(2, 'group'), field(3, 'group')]),
      ]),
      inventory([
        message('acme.v1.Choice', [field(1, 'group'), field(2, 'group'), field(4, 'group')]),
      ]),
    );

    expect(result.status).toBe('compared');
    expect(result.changes).toEqual([]);
  });

  it('distinguishes pure group renames and intact group movement from splits or merges', () => {
    const renamed = diff(
      inventory([message('acme.v1.Choice', [field(1, 'old'), field(2, 'old')])]),
      inventory([message('acme.v1.Choice', [field(2, 'new'), field(1, 'new')])]),
    );
    expect(renamed.changes).toEqual([]);

    const intactMove = diff(
      inventory([message('acme.v1.Choice', [field(1, 'group'), field(2, 'group'), field(3)])]),
      inventory([
        message('acme.v1.Choice', [field(3), field(1, 'renamed_group'), field(2, 'renamed_group')]),
      ]),
    );
    expect(intactMove.changes).toEqual([]);
  });

  it('excludes synthetic proto3 optional wrappers as mutual-exclusion groups', () => {
    const syntheticOnly = diff(
      inventory([
        message('acme.v1.Choice', [
          field(1, 'opt_1', { syntheticOptionalOneof: true }),
          field(2, 'opt_2', { syntheticOptionalOneof: true }),
        ]),
      ]),
      inventory([
        message('acme.v1.Choice', [
          field(1, 'opt_1_renamed', { syntheticOptionalOneof: true }),
          field(2, 'opt_2_renamed', { syntheticOptionalOneof: true }),
        ]),
      ]),
    );
    expect(syntheticOnly.changes).toEqual([]);

    const enteringReal = diff(
      inventory([
        message('acme.v1.Choice', [
          field(1, 'opt_1', { syntheticOptionalOneof: true }),
          field(2, 'choice'),
        ]),
      ]),
      inventory([message('acme.v1.Choice', [field(1, 'choice'), field(2, 'choice')])]),
    );
    expect(enteringReal.changes).toMatchObject([
      {
        code: 'gained-mutual-exclusion',
        fieldNumbers: [1, 2],
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('produces deterministic ordering across reordered messages and fields', () => {
    const result = diff(
      inventory([
        message('z.Msg', [field(2, 'a'), field(1, 'a')]),
        message('a.Msg', [field(2), field(1)]),
      ]),
      inventory([
        message('a.Msg', [field(1, 'g'), field(2, 'g')]),
        message('z.Msg', [field(1, 'x'), field(2, 'y')]),
      ]),
    );

    expect(
      result.changes.map(({ fullName, code, fieldNumbers }) => ({ fullName, code, fieldNumbers })),
    ).toEqual([
      { fullName: 'a.Msg', code: 'gained-mutual-exclusion', fieldNumbers: [1, 2] },
      { fullName: 'z.Msg', code: 'lost-mutual-exclusion', fieldNumbers: [1, 2] },
    ]);
  });

  it('bounds compared pairs before expanding results', () => {
    // 142 members in one real oneof produce 142 * 141 / 2 = 10,011 candidate pairs (> 10,000).
    expect(PROTOBUF_ONEOF_MAX_COMPARED_PAIRS).toBe(10000);
    const fields = Array.from({ length: 142 }, (_, idx) => field(idx + 1, 'huge'));
    expect(() =>
      diff(
        inventory([message('acme.v1.Huge', fields)]),
        inventory([message('acme.v1.Huge', fields)]),
      ),
    ).toThrow('compared pair limit exceeded');

    // Non-oneof fields do not generate mutual-exclusion candidate pairs.
    const plainFields = Array.from({ length: 200 }, (_, idx) => field(idx + 1));
    const plainResult = diff(
      inventory([message('acme.v1.Plain', plainFields)]),
      inventory([message('acme.v1.Plain', plainFields)]),
    );
    expect(plainResult.status).toBe('compared');
    expect(plainResult.changes).toEqual([]);
  });

  it('returns inconclusive and suppresses pair changes for incomplete or unresolved inventories', () => {
    const incompleteInventory = diff(
      inventory([message('acme.v1.Choice', [field(1, 'a'), field(2, 'a')])], 'incomplete'),
      inventory([message('acme.v1.Choice', [field(1, 'a'), field(2)])]),
    );
    expect(incompleteInventory.status).toBe('inconclusive');
    expect(incompleteInventory.changes).toEqual([]);
    expect(incompleteInventory.diagnostics).toContainEqual({
      code: 'inventory-incomplete',
      side: 'before',
      evidenceLevel: 'static_tool',
    });

    const unknownInventory = diff(
      inventory([message('acme.v1.Choice', [field(1, 'a'), field(2, 'a')])]),
      inventory([message('acme.v1.Choice', [field(1, 'a'), field(2)])], 'unknown'),
    );
    expect(unknownInventory.status).toBe('inconclusive');
    expect(unknownInventory.changes).toEqual([]);
    expect(unknownInventory.diagnostics).toContainEqual({
      code: 'inventory-unknown',
      side: 'after',
      evidenceLevel: 'static_tool',
    });

    const incompleteMessage = diff(
      inventory([message('acme.v1.Choice', [field(1, 'a'), field(2, 'a')], { incomplete: true })]),
      inventory([message('acme.v1.Choice', [field(1, 'a'), field(2)])]),
    );
    expect(incompleteMessage.status).toBe('inconclusive');
    expect(incompleteMessage.changes).toEqual([]);
    expect(incompleteMessage.diagnostics).toContainEqual({
      code: 'incomplete-message',
      fullName: 'acme.v1.Choice',
      side: 'before',
      evidenceLevel: 'static_tool',
    });

    const unresolvedField = diff(
      inventory([
        message('acme.v1.Choice', [field(1, 'a'), field(2, undefined, { unresolved: true })]),
      ]),
      inventory([message('acme.v1.Choice', [field(1, 'a'), field(2, 'a')])]),
    );
    expect(unresolvedField.status).toBe('inconclusive');
    expect(unresolvedField.changes).toEqual([]);
    expect(unresolvedField.diagnostics).toContainEqual({
      code: 'unresolved-field',
      fullName: 'acme.v1.Choice',
      fieldNumber: 2,
      side: 'before',
      evidenceLevel: 'static_tool',
    });
  });

  it('rejects malformed inputs, duplicate field numbers, and mixed synthetic groups', () => {
    expect(() =>
      diffProtobufOneofSplitMerge(
        null as unknown as Parameters<typeof diffProtobufOneofSplitMerge>[0],
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      diff(
        inventory([message('acme.v1.Choice', [field(1, 'a'), field(1, 'a')])]),
        inventory([message('acme.v1.Choice', [field(1, 'a')])]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      diff(
        inventory([
          message('acme.v1.Choice', [
            field(1, 'a', { syntheticOptionalOneof: true }),
            field(2, 'a'),
          ]),
        ]),
        inventory([message('acme.v1.Choice', [field(1, 'a'), field(2, 'a')])]),
      ),
    ).toThrow('invalid normalized input');
  });
});
