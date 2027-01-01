import { describe, expect, it } from 'vitest';
import {
  diffProtobufJsonEnumAliases,
  type ProtobufJsonEnum,
  type ProtobufJsonEnumInventory,
} from '../src/protobuf-json-enum-aliases.js';

const e = (
  fullName: string,
  values: Array<ProtobufJsonEnum['values'][number]>,
  allowAlias = true,
): ProtobufJsonEnum => ({
  fullName,
  values,
  allowAlias,
});
const inv = (
  enums: ProtobufJsonEnum[],
  status: ProtobufJsonEnumInventory['status'] = 'complete',
): ProtobufJsonEnumInventory => ({ status, enums });
const diff = (before: unknown, after: unknown) =>
  diffProtobufJsonEnumAliases({ before, after } as never);

describe('protobuf JSON enum aliases', () => {
  it('reports a changed first-declared name when retained aliases are reordered', () => {
    const result = diff(
      inv([
        e('acme.v1.State', [
          { name: 'STATE_READY', number: 7, source: { file: 'state.proto', line: 3 } },
          { name: 'STATE_PREPARED', number: 7, source: { file: 'state.proto', line: 4 } },
        ]),
      ]),
      inv([
        e('acme.v1.State', [
          { name: 'STATE_PREPARED', number: 7, source: { file: 'state.proto', line: 4 } },
          { name: 'STATE_READY', number: 7, source: { file: 'state.proto', line: 3 } },
        ]),
      ]),
    );
    expect(result).toEqual({
      validatorVersion: '1.0.0',
      status: 'compared',
      diagnostics: [
        {
          code: 'changed-enum-canonical-name',
          fullName: 'acme.v1.State',
          number: 7,
          beforeName: 'STATE_READY',
          afterName: 'STATE_PREPARED',
          beforeSource: { file: 'state.proto', line: 3 },
          afterSource: { file: 'state.proto', line: 4 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('does not report an appended alias or conflate package names', () => {
    const before = inv([
      e('acme.v1.State', [
        { name: 'STATE_READY', number: 7 },
        { name: 'STATE_PREPARED', number: 7 },
      ]),
      e('beta.v1.State', [
        { name: 'STATE_READY', number: 7 },
        { name: 'STATE_PREPARED', number: 7 },
      ]),
    ]);
    const after = inv([
      e('acme.v1.State', [
        { name: 'STATE_READY', number: 7 },
        { name: 'STATE_PREPARED', number: 7 },
        { name: 'STATE_OK', number: 7 },
      ]),
      e('beta.v1.State', [
        { name: 'STATE_PREPARED', number: 7 },
        { name: 'STATE_READY', number: 7 },
      ]),
    ]);
    const result = diff(before, after);
    expect(result.diagnostics).toEqual([
      {
        code: 'changed-enum-canonical-name',
        fullName: 'beta.v1.State',
        number: 7,
        beforeName: 'STATE_READY',
        afterName: 'STATE_PREPARED',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('does not infer a reorder when the old canonical name was removed or changed number', () => {
    const before = inv([
      e('acme.v1.State', [
        { name: 'STATE_READY', number: 7 },
        { name: 'STATE_PREPARED', number: 7 },
      ]),
    ]);
    const removed = diff(
      before,
      inv([e('acme.v1.State', [{ name: 'STATE_PREPARED', number: 7 }])]),
    );
    const renumbered = diff(
      before,
      inv([
        e('acme.v1.State', [
          { name: 'STATE_READY', number: 8 },
          { name: 'STATE_PREPARED', number: 7 },
        ]),
      ]),
    );
    expect(removed.diagnostics).toEqual([]);
    expect(renumbered.diagnostics).toEqual([]);
  });

  it('keeps source references and reports incomplete order as inconclusive', () => {
    const result = diff(
      inv([
        {
          fullName: 'acme.v1.State',
          allowAlias: true,
          incomplete: true,
          values: [
            { name: 'STATE_READY', number: 7, source: { file: 'state.proto', line: 4 } },
            { name: 'STATE_PREPARED', number: 7 },
          ],
        },
      ]),
      inv([
        e('acme.v1.State', [
          { name: 'STATE_PREPARED', number: 7 },
          { name: 'STATE_READY', number: 7 },
        ]),
      ]),
    );
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics).toEqual([
      {
        code: 'incomplete-enum',
        fullName: 'acme.v1.State',
        side: 'before',
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('rejects duplicate value names and missing alias metadata', () => {
    expect(() =>
      diff(
        inv([
          e('acme.v1.State', [
            { name: 'STATE_A', number: 7 },
            { name: 'STATE_A', number: 7 },
          ]),
        ]),
        inv([]),
      ),
    ).toThrow('invalid normalized input');
    const noMetadata = {
      status: 'complete',
      enums: [{ fullName: 'acme.v1.State', values: [{ name: 'STATE_A', number: 7 }] }],
    };
    expect(() => diff(noMetadata, inv([]))).toThrow('invalid normalized input');
    expect(() =>
      diff(
        inv([
          e(
            'acme.v1.State',
            [
              { name: 'STATE_A', number: 7 },
              { name: 'STATE_B', number: 7 },
            ],
            false,
          ),
        ]),
        inv([]),
      ),
    ).toThrow('invalid normalized input');
  });
});
