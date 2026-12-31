import { describe, expect, it } from 'vitest';
import {
  diffProtobufEnumNameReservationLoss,
  type ProtobufEnumNameReservationDescriptor,
  type ProtobufEnumNameReservationInventory,
} from '../src/protobuf-enum-name-reservation-loss.js';

const desc = (
  fullName: string,
  values: ProtobufEnumNameReservationDescriptor['values'] = [],
  extra: Partial<ProtobufEnumNameReservationDescriptor> = {},
): ProtobufEnumNameReservationDescriptor => ({ fullName, values, ...extra });
const inv = (
  enums: ProtobufEnumNameReservationDescriptor[],
  status: ProtobufEnumNameReservationInventory['status'] = 'complete',
): ProtobufEnumNameReservationInventory => ({ status, enums });
const value = (name: string, number: number) => ({
  name,
  number,
  source: { file: 'proto/state.proto', line: 12 },
});
const diff = (before: unknown, after: unknown) =>
  diffProtobufEnumNameReservationLoss({ before, after } as never);

describe('protobuf enum name reservation loss', () => {
  it('reports only removed reservations that remain unused, with locations and static evidence', () => {
    const result = diff(
      inv([
        desc('acme.v1.State', [], {
          reservedNames: ['RETIRED', 'KEPT', 'REUSED'],
          source: { file: 'proto/old.proto', line: 4 },
        }),
      ]),
      inv([
        desc('acme.v1.State', [value('REUSED', 8)], {
          reservedNames: ['KEPT'],
          source: { file: 'proto/new.proto', line: 6 },
        }),
      ]),
    );
    expect(result).toMatchObject({
      status: 'compared',
      diagnostics: [
        {
          code: 'dropped-unused-reserved-enum-name',
          fullName: 'acme.v1.State',
          valueName: 'RETIRED',
          beforeSource: { file: 'proto/old.proto', line: 4 },
          afterSource: { file: 'proto/new.proto', line: 6 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
    expect(result.diagnostics).toHaveLength(1);
  });

  it('uses fully qualified identities when short enum names repeat across packages', () => {
    const result = diff(
      inv([
        desc('alpha.v1.State', [], { reservedNames: ['OLD'] }),
        desc('beta.v1.State', [], { reservedNames: ['OLD'] }),
      ]),
      inv([desc('alpha.v1.State'), desc('beta.v1.State', [value('OLD', 1)])]),
    );
    expect(result.diagnostics).toMatchObject([{ fullName: 'alpha.v1.State', valueName: 'OLD' }]);
  });

  it('treats aliases sharing a number as distinct names', () => {
    const result = diff(
      inv([desc('acme.v1.State', [value('CURRENT', 3)], { reservedNames: ['RETIRED'] })]),
      inv([desc('acme.v1.State', [value('CURRENT', 3), value('ALIAS', 3)])]),
    );
    expect(result.diagnostics).toMatchObject([
      { code: 'dropped-unused-reserved-enum-name', valueName: 'RETIRED' },
    ]);
  });

  it('compares names case sensitively and ignores reordered reservations and descriptors', () => {
    const before = inv([
      desc('acme.v1.State', [], { reservedNames: ['gone', 'GONE'] }),
      desc('acme.v1.Mode', [], { reservedNames: ['OLD'] }),
    ]);
    const after = inv([
      desc('acme.v1.Mode', [], { reservedNames: ['OLD'] }),
      desc('acme.v1.State', [], { reservedNames: ['gone'] }),
    ]);
    expect(diff(before, after).diagnostics).toMatchObject([
      { fullName: 'acme.v1.State', valueName: 'GONE' },
    ]);
  });

  it('does not report enums removed entirely', () => {
    expect(
      diff(inv([desc('acme.v1.State', [], { reservedNames: ['OLD'] })]), inv([])).diagnostics,
    ).toEqual([]);
  });

  it('makes duplicate identities inconclusive without a loss claim', () => {
    const result = diff(
      inv([desc('acme.v1.State', [], { reservedNames: ['OLD'] })]),
      inv([desc('acme.v1.State'), desc('acme.v1.State')]),
    );
    expect(result).toMatchObject({
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'duplicate-enum-identity',
          fullName: 'acme.v1.State',
          side: 'after',
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('makes incomplete coverage inconclusive and rejects contradictory declarations', () => {
    expect(
      diff(
        inv([desc('acme.v1.State', [], { reservedNames: ['OLD'] })], 'unknown'),
        inv([desc('acme.v1.State')]),
      ).status,
    ).toBe('inconclusive');
    expect(() =>
      diff(inv([desc('acme.v1.State', [value('OLD', 1)], { reservedNames: ['OLD'] })]), inv([])),
    ).toThrow('invalid normalized input');
  });
});
