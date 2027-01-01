import { describe, expect, it } from 'vitest';
import { diffProtobufEnumFieldDefaults } from '../src/protobuf-enum-field-default.js';

const src = { file: 'proto/config.proto', line: 12 };
const value = (name: string, number: number) => ({ name, number });
const en = (fullName: string, values: { name: string; number: number }[]) => ({ fullName, values });
const field = (fullName: string, number: number, enumName: string, repeated = false) => ({
  fullName,
  number,
  enumName,
  repeated,
  source: src,
});
const inventory = (fields: ReturnType<typeof field>[], enums: ReturnType<typeof en>[]) => ({
  status: 'complete' as const,
  fields,
  enums,
});
const diff = (before: unknown, after: unknown) =>
  diffProtobufEnumFieldDefaults({ before, after } as never);

describe('proto3 enum field implicit defaults', () => {
  it('attributes the first zero symbol change to every affected field', () => {
    const before = inventory(
      [field('acme.Config', 1, 'acme.State'), field('acme.Other', 2, 'acme.State')],
      [en('acme.State', [value('STATE_ZERO', 0), value('STATE_ALIAS', 0), value('STATE_ON', 1)])],
    );
    const after = inventory(before.fields, [
      en('acme.State', [value('STATE_ALIAS', 0), value('STATE_ZERO', 0), value('STATE_ON', 1)]),
    ]);
    expect(diff(before, after).diagnostics).toEqual([
      {
        code: 'implicit-enum-default-changed',
        fullName: 'acme.Config',
        fieldNumber: 1,
        enumName: 'acme.State',
        beforeValueName: 'STATE_ZERO',
        afterValueName: 'STATE_ALIAS',
        afterSource: src,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'implicit-enum-default-changed',
        fullName: 'acme.Other',
        fieldNumber: 2,
        enumName: 'acme.State',
        beforeValueName: 'STATE_ZERO',
        afterValueName: 'STATE_ALIAS',
        afterSource: src,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('uses qualified names, ignores unrelated enums, and skips repeated fields', () => {
    const before = inventory(
      [
        field('m.Config', 1, 'a.State'),
        field('m.Config', 2, 'b.State'),
        field('m.Config', 3, 'a.State', true),
      ],
      [
        en('a.State', [value('A_ZERO', 0)]),
        en('b.State', [value('B_ZERO', 0)]),
        en('unused.State', [value('U_ZERO', 0)]),
      ],
    );
    const after = inventory(before.fields, [
      en('a.State', [value('A_NEW_ZERO', 0)]),
      en('b.State', [value('B_ZERO', 0)]),
      en('unused.State', [value('U_NEW_ZERO', 0)]),
    ]);
    expect(diff(before, after).diagnostics).toEqual([
      {
        code: 'implicit-enum-default-changed',
        fullName: 'm.Config',
        fieldNumber: 1,
        enumName: 'a.State',
        beforeValueName: 'A_ZERO',
        afterValueName: 'A_NEW_ZERO',
        afterSource: src,
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('marks unresolved references and nonzero first declarations inconclusive', () => {
    const before = inventory(
      [field('m.Config', 1, 'missing.State'), field('m.Config', 2, 'bad.State')],
      [en('bad.State', [value('BAD_FIRST', 1)])],
    );
    const after = before;
    const result = diff(before, after);
    expect(result.status).toBe('inconclusive');
    expect(result.diagnostics.map((d) => d.code)).toEqual([
      'unresolved-enum',
      'unresolved-enum',
      'invalid-first-value',
      'invalid-first-value',
    ]);
  });

  it('does not compare a changed enum reference or changed enum identity', () => {
    const before = inventory(
      [field('m.Config', 1, 'a.State')],
      [en('a.State', [value('A_ZERO', 0)]), en('b.State', [value('B_ZERO', 0)])],
    );
    const after = inventory(
      [field('m.Config', 1, 'b.State')],
      [en('a.State', [value('A_NEW', 0)]), en('b.State', [value('B_ZERO', 0)])],
    );
    expect(diff(before, after).diagnostics).toEqual([]);
  });
});
