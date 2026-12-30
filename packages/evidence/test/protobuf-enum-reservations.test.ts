import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_ENUM_RESERVATIONS_VERSION,
  diffProtobufEnumReservations,
  type ProtobufEnumDescriptor,
  type ProtobufEnumInventory,
} from '../src/protobuf-enum-reservations.js';

const enumDesc = (
  fullName: string,
  values: ProtobufEnumDescriptor['values'],
  extra: Partial<ProtobufEnumDescriptor> = {},
): ProtobufEnumDescriptor => ({ fullName, values, ...extra });
const inventory = (
  enums: ProtobufEnumDescriptor[],
  status: ProtobufEnumInventory['status'] = 'complete',
): ProtobufEnumInventory => ({ status, enums });
const value = (name: string, number: number, file?: string) => ({
  name,
  number,
  ...(file ? { source: { file, line: 7 } } : {}),
});
const diff = (before: unknown, after: unknown) =>
  diffProtobufEnumReservations({ before, after } as never);

describe('protobuf enum reservations', () => {
  it('reports values on both inclusive endpoints and retains stable source attribution', () => {
    const result = diff(
      inventory([
        enumDesc('acme.v1.State', [value('MOVED', 9)], {
          reservedNumbers: [{ start: -3, end: 2 }],
          source: { file: 'proto/state.proto', line: 4 },
        }),
      ]),
      inventory([
        enumDesc('acme.v1.State', [
          value('MOVED', -3, 'proto/state.proto'),
          value('NEGATIVE', -3, 'proto/state.proto'),
          value('UPPER', 2, 'proto/state.proto'),
        ]),
      ]),
    );
    expect(result.validatorVersion).toBe(PROTOBUF_ENUM_RESERVATIONS_VERSION);
    expect(result).toMatchObject({
      status: 'compared',
      diagnostics: [
        {
          code: 'reused-reserved-enum-number',
          fullName: 'acme.v1.State',
          valueName: 'MOVED',
          valueNumber: -3,
          beforeSource: { file: 'proto/state.proto', line: 4 },
          afterSource: { file: 'proto/state.proto', line: 7 },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'reused-reserved-enum-number',
          fullName: 'acme.v1.State',
          valueName: 'NEGATIVE',
          valueNumber: -3,
          beforeSource: { file: 'proto/state.proto', line: 4 },
          afterSource: { file: 'proto/state.proto', line: 7 },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'reused-reserved-enum-number',
          fullName: 'acme.v1.State',
          valueName: 'UPPER',
          valueNumber: 2,
        },
      ],
    });
  });

  it('reports name-only reuse and aliases while distinguishing enum names across packages', () => {
    const result = diff(
      inventory([
        enumDesc('acme.v1.State', [], { reservedNames: ['RETIRED'] }),
        enumDesc('beta.v1.State', [], { reservedNames: ['SHARED'] }),
        enumDesc('gamma.v1.State', [], { reservedNumbers: [{ start: 5, end: 5 }] }),
      ]),
      inventory([
        enumDesc('acme.v1.State', [value('RETIRED', 99)]),
        enumDesc('beta.v1.State', [value('SHARED', 1)]),
        enumDesc('gamma.v1.State', [value('ALIAS_A', 5), value('ALIAS_B', 5)]),
      ]),
    );
    expect(
      result.diagnostics
        .filter((d) => 'valueName' in d)
        .map((d) => [d.code, d.fullName, d.valueName]),
    ).toEqual([
      ['reused-reserved-enum-name', 'acme.v1.State', 'RETIRED'],
      ['reused-reserved-enum-name', 'beta.v1.State', 'SHARED'],
      ['reused-reserved-enum-number', 'gamma.v1.State', 'ALIAS_A'],
      ['reused-reserved-enum-number', 'gamma.v1.State', 'ALIAS_B'],
    ]);
  });

  it('ignores unchanged reservations and is independent of descriptor ordering', () => {
    const before = inventory([
      enumDesc('zeta.v1.Mode', [value('OLD', 1)], {
        reservedNumbers: [{ start: -8, end: -4 }],
        reservedNames: ['GONE'],
      }),
      enumDesc('alpha.v1.Mode', [value('READY', 0)]),
    ]);
    const after = inventory([
      enumDesc('alpha.v1.Mode', [value('READY', 0), value('NEW', 1)]),
      enumDesc('zeta.v1.Mode', [value('OLD', 1)], {
        reservedNumbers: [{ start: -8, end: -4 }],
        reservedNames: ['GONE'],
      }),
    ]);
    expect(diff(before, after)).toEqual(
      diff(inventory([...before.enums].reverse()), inventory([...after.enums].reverse())),
    );
    expect(diff(before, after).diagnostics).toEqual([]);
  });

  it('does not confuse messages with enums sharing a full name', () => {
    const result = diff(
      inventory([enumDesc('acme.v1.Shared', [], { reservedNumbers: [{ start: 7, end: 7 }] })]),
      inventory([enumDesc('acme.v1.Shared', [value('NEW', 7)])]),
    );
    expect(result.diagnostics).toHaveLength(1);
    expect(result.diagnostics[0]).toMatchObject({
      code: 'reused-reserved-enum-number',
      fullName: 'acme.v1.Shared',
    });
  });

  it('returns inconclusive without findings for incomplete inventories or enum descriptors', () => {
    const old = inventory([enumDesc('acme.v1.State', [], { reservedNames: ['OLD'] })]);
    const next = inventory([enumDesc('acme.v1.State', [value('OLD', 1)])]);
    expect(diff({ ...old, status: 'unknown' }, next)).toEqual({
      validatorVersion: PROTOBUF_ENUM_RESERVATIONS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'inventory-unknown', side: 'before', evidenceLevel: 'static_tool' }],
    });
    expect(diff(old, inventory([{ ...next.enums[0]!, incomplete: true }]))).toMatchObject({
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-enum', side: 'after' }],
    });
  });

  it('rejects malformed, ambiguous, duplicate and sparse descriptor data', () => {
    const bad: unknown[] = [
      null,
      inventory([enumDesc('acme.v1.Bad', [], { reservedNumbers: [{ start: 3, end: 2 }] })]),
      inventory([
        enumDesc('acme.v1.Bad', [], { reservedNumbers: [{ start: -2147483649, end: 0 }] }),
      ]),
      inventory([
        enumDesc('acme.v1.Bad', [], {
          reservedNumbers: [
            { start: 1, end: 3 },
            { start: 3, end: 5 },
          ],
        }),
      ]),
      inventory([enumDesc('acme.v1.Bad', [], { reservedNames: ['DUP', 'DUP'] })]),
      inventory([enumDesc('acme.v1.Bad', [value('DUP', 0), value('DUP', 1)])]),
      inventory([enumDesc('acme.v1.Bad', [value('TOO_HIGH', 2147483648)])]),
      inventory([enumDesc('acme.v1.Bad', [], { reservedNumbers: new Array(1) as never })]),
      inventory([enumDesc('acme.v1.Bad', []), enumDesc('acme.v1.Bad', [])]),
      { status: 'complete', enums: new Array(1) },
    ];
    for (const item of bad)
      expect(() => diff(item, inventory([]))).toThrow('invalid normalized input');
  });
});
