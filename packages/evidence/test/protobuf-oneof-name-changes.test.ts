import { describe, expect, it } from 'vitest';
import { diffProtobufOneofNames } from '../src/protobuf-oneof-name-changes.js';
import type {
  ProtobufOneofField,
  ProtobufOneofInventory,
  ProtobufOneofMessage,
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
  fields: ProtobufOneofField[],
  extra: Partial<ProtobufOneofMessage> = {},
): ProtobufOneofMessage => ({
  fullName: 'acme.v1.Value',
  fields,
  ...extra,
});
const inventory = (
  messages: ProtobufOneofMessage[],
  status: ProtobufOneofInventory['status'] = 'complete',
): ProtobufOneofInventory => ({ status, messages });
const diff = (before: ProtobufOneofInventory, after: ProtobufOneofInventory) =>
  diffProtobufOneofNames({ before, after });

describe('protobuf oneof name changes', () => {
  it('reports a pure explicit group rename with stable membership and source references', () => {
    const result = diff(
      inventory([
        message([
          field(1, 'old_choice', { source: { file: 'value.proto', line: 4 } }),
          field(2, 'old_choice', { source: { file: 'value.proto', line: 5 } }),
        ]),
      ]),
      inventory([
        message([
          field(2, 'new_choice', { source: { file: 'value.proto', line: 8 } }),
          field(1, 'new_choice', { source: { file: 'value.proto', line: 7 } }),
        ]),
      ]),
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [],
      observations: [
        {
          code: 'renamed-oneof',
          fullName: 'acme.v1.Value',
          beforeName: 'old_choice',
          afterName: 'new_choice',
          fieldNumbers: [1, 2],
          beforeSources: [
            { file: 'value.proto', line: 4 },
            { file: 'value.proto', line: 5 },
          ],
          afterSources: [
            { file: 'value.proto', line: 7 },
            { file: 'value.proto', line: 8 },
          ],
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('ignores reorder and detects two groups whose names were swapped by membership', () => {
    const result = diff(
      inventory([
        message([field(1, 'left'), field(2, 'left'), field(3, 'right'), field(4, 'right')]),
      ]),
      inventory([
        message([field(4, 'left'), field(3, 'left'), field(2, 'right'), field(1, 'right')]),
      ]),
    );
    expect(
      result.observations.map(({ beforeName, afterName, fieldNumbers }) => ({
        beforeName,
        afterName,
        fieldNumbers,
      })),
    ).toEqual([
      { beforeName: 'left', afterName: 'right', fieldNumbers: [1, 2] },
      { beforeName: 'right', afterName: 'left', fieldNumbers: [3, 4] },
    ]);
  });

  it('does not match split or merged groups', () => {
    const split = diff(
      inventory([message([field(1, 'pair'), field(2, 'pair')])]),
      inventory([message([field(1, 'first'), field(2, 'second')])]),
    );
    const merged = diff(
      inventory([message([field(1, 'first'), field(2, 'second')])]),
      inventory([message([field(1, 'joined'), field(2, 'joined')])]),
    );
    expect(split.observations).toEqual([]);
    expect(merged.observations).toEqual([]);
  });

  it('requires retained field names and types to match before calling a group change a rename', () => {
    const result = diff(
      inventory([message([field(1, 'old'), field(2, 'old')])]),
      inventory([message([field(1, 'new'), field(2, 'new', { type: 'int32' })])]),
    );
    expect(result.observations).toEqual([]);
  });

  it('excludes synthetic optional wrappers', () => {
    const result = diff(
      inventory([message([field(1, 'optional_1', { syntheticOptionalOneof: true })])]),
      inventory([message([field(1, 'optional_renamed', { syntheticOptionalOneof: true })])]),
    );
    expect(result.observations).toEqual([]);
    expect(result.status).toBe('compared');
  });

  it('keeps unresolved membership and incomplete messages inconclusive', () => {
    const unresolved = diff(
      inventory([message([field(1, 'old'), field(2, 'old', { unresolved: true })])]),
      inventory([message([field(1, 'new'), field(2, 'new')])]),
    );
    const incomplete = diff(
      inventory([message([field(1, 'old'), field(2, 'old')], { incomplete: true })]),
      inventory([message([field(1, 'new'), field(2, 'new')])]),
    );
    expect(unresolved.status).toBe('inconclusive');
    expect(unresolved.observations).toEqual([]);
    expect(unresolved.diagnostics).toContainEqual({
      code: 'unresolved-membership',
      fullName: 'acme.v1.Value',
      side: 'before',
      evidenceLevel: 'static_tool',
    });
    expect(incomplete.status).toBe('inconclusive');
    expect(incomplete.observations).toEqual([]);
  });

  it('rejects duplicate field numbers through the membership inventory validator', () => {
    expect(() =>
      diff(
        inventory([message([field(1, 'old'), field(1, 'old')])]),
        inventory([message([field(1, 'new')])]),
      ),
    ).toThrow('invalid normalized input');
  });
});
