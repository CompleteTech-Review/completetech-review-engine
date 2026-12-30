import { describe, expect, it } from 'vitest';
import {
  PROTOBUF_RESERVED_NAMES_VERSION,
  diffProtobufReservedNames,
  type ProtobufNamedMessage,
  type ProtobufReservedNameInventory,
} from '../src/protobuf-reserved-names.js';

const message = (
  fullName: string,
  extra: Partial<ProtobufNamedMessage> = {},
): ProtobufNamedMessage => ({
  fullName,
  fields: [],
  reservedNames: [],
  ...extra,
});

const inventory = (
  messages: ProtobufNamedMessage[],
  status: ProtobufReservedNameInventory['status'] = 'complete',
): ProtobufReservedNameInventory => ({ status, messages });

const diff = (before: ProtobufReservedNameInventory, after: ProtobufReservedNameInventory) =>
  diffProtobufReservedNames({ before, after });

describe('protobuf reserved field names', () => {
  it('detects reuse of a formerly reserved name even when the field number changes', () => {
    const result = diff(
      inventory([
        message('acme.v1.Record', {
          reservedNames: [{ name: 'legacy_code', source: { file: 'record.proto', line: 4 } }],
        }),
      ]),
      inventory([
        message('acme.v1.Record', {
          fields: [{ number: 42, name: 'legacy_code', source: { file: 'record.proto', line: 12 } }],
        }),
      ]),
    );

    expect(result).toEqual({
      validatorVersion: PROTOBUF_RESERVED_NAMES_VERSION,
      status: 'compared',
      diagnostics: [
        {
          code: 'reused-reserved-field-name',
          fullName: 'acme.v1.Record',
          fieldName: 'legacy_code',
          fieldNumber: 42,
          reservationSource: { file: 'record.proto', line: 4 },
          fieldSource: { file: 'record.proto', line: 12 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('retains reservations across reordering of reserved names, fields, and messages', () => {
    const result = diff(
      inventory([
        message('acme.v1.Beta', {
          reservedNames: [
            { name: 'old_z', source: { file: 'beta.proto', line: 5 } },
            { name: 'old_a', source: { file: 'beta.proto', line: 4 } },
          ],
          fields: [
            { number: 2, name: 'second' },
            { number: 1, name: 'first' },
          ],
        }),
        message('acme.v1.Alpha', {
          reservedNames: [{ name: 'deprecated_tag' }],
          fields: [{ number: 3, name: 'status' }],
        }),
      ]),
      inventory([
        message('acme.v1.Alpha', {
          fields: [{ number: 3, name: 'status' }],
          reservedNames: [{ name: 'deprecated_tag' }],
        }),
        message('acme.v1.Beta', {
          fields: [
            { number: 1, name: 'first' },
            { number: 2, name: 'second' },
          ],
          reservedNames: [
            { name: 'old_a', source: { file: 'beta.proto', line: 14 } },
            { name: 'old_z', source: { file: 'beta.proto', line: 15 } },
          ],
        }),
      ]),
    );

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('allows a renamed field whose old name stays reserved and reports one whose old name is unreserved', () => {
    const result = diff(
      inventory([
        message('acme.v1.Account', {
          fields: [
            { number: 2, name: 'owner_email', source: { file: 'account.proto', line: 6 } },
            { number: 3, name: 'billing_zip', source: { file: 'account.proto', line: 7 } },
          ],
        }),
      ]),
      inventory([
        message('acme.v1.Account', {
          fields: [
            { number: 2, name: 'contact_email', source: { file: 'account.proto', line: 6 } },
            { number: 3, name: 'postal_code', source: { file: 'account.proto', line: 7 } },
          ],
          reservedNames: [{ name: 'owner_email', source: { file: 'account.proto', line: 4 } }],
        }),
      ]),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'removed-field-name-unreserved',
        fullName: 'acme.v1.Account',
        fieldName: 'billing_zip',
        fieldNumber: 3,
        beforeSource: { file: 'account.proto', line: 7 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('identifies dropped reserved names whose reservation has been lost', () => {
    const result = diff(
      inventory([
        message('acme.v1.Event', {
          reservedNames: [
            { name: 'zeta_old', source: { file: 'event.proto', line: 8 } },
            { name: 'alpha_old', source: { file: 'event.proto', line: 7 } },
            { name: 'kept_old', source: { file: 'event.proto', line: 6 } },
          ],
        }),
      ]),
      inventory([
        message('acme.v1.Event', {
          reservedNames: [{ name: 'kept_old', source: { file: 'event.proto', line: 6 } }],
        }),
      ]),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'lost-reserved-field-name',
        fullName: 'acme.v1.Event',
        fieldName: 'alpha_old',
        reservationSource: { file: 'event.proto', line: 7 },
        evidenceLevel: 'static_tool',
      },
      {
        code: 'lost-reserved-field-name',
        fullName: 'acme.v1.Event',
        fieldName: 'zeta_old',
        reservationSource: { file: 'event.proto', line: 8 },
        evidenceLevel: 'static_tool',
      },
    ]);
  });

  it('scopes nested messages sharing a short name by fully qualified name', () => {
    const result = diff(
      inventory([
        message('acme.v1.Order.Meta', {
          reservedNames: [{ name: 'source_id', source: { file: 'order.proto', line: 10 } }],
        }),
        message('acme.v1.Invoice.Meta', {
          reservedNames: [{ name: 'region', source: { file: 'invoice.proto', line: 10 } }],
        }),
      ]),
      inventory([
        message('acme.v1.Invoice.Meta', {
          reservedNames: [{ name: 'region' }],
          fields: [{ number: 5, name: 'source_id' }],
        }),
        message('acme.v1.Order.Meta', {
          reservedNames: [{ name: 'source_id' }],
          fields: [{ number: 6, name: 'region' }],
        }),
        message('acme.v1.Shipment.Meta', {
          fields: [{ number: 1, name: 'source_id' }],
        }),
      ]),
    );

    expect(result.status).toBe('compared');
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects conflicting inventories within a revision', () => {
    // Duplicate message fullName
    expect(() =>
      diff(inventory([message('acme.v1.Dup'), message('acme.v1.Dup')]), inventory([])),
    ).toThrow('invalid normalized input');

    // Duplicate reserved name in same message
    expect(() =>
      diff(
        inventory([
          message('acme.v1.Item', {
            reservedNames: [{ name: 'old_id' }, { name: 'old_id' }],
          }),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid normalized input');

    // Duplicate field name in same message
    expect(() =>
      diff(
        inventory([]),
        inventory([
          message('acme.v1.Item', {
            fields: [
              { number: 1, name: 'title' },
              { number: 2, name: 'title' },
            ],
          }),
        ]),
      ),
    ).toThrow('invalid normalized input');

    // Duplicate field number in same message
    expect(() =>
      diff(
        inventory([]),
        inventory([
          message('acme.v1.Item', {
            fields: [
              { number: 1, name: 'first' },
              { number: 1, name: 'second' },
            ],
          }),
        ]),
      ),
    ).toThrow('invalid normalized input');

    // Field name also reserved in the same message revision
    expect(() =>
      diff(
        inventory([
          message('acme.v1.Item', {
            reservedNames: [{ name: 'sku' }],
            fields: [{ number: 3, name: 'sku' }],
          }),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid normalized input');

    // Implementation-reserved field number and invalid source coordinate
    expect(() =>
      diff(
        inventory([]),
        inventory([
          message('acme.v1.Item', {
            fields: [{ number: 19000, name: 'bad' }],
          }),
        ]),
      ),
    ).toThrow('invalid normalized input');
    expect(() =>
      diff(
        inventory([
          message('acme.v1.Item', {
            reservedNames: [{ name: 'old', source: { file: '../escape.proto', line: 1 } }],
          }),
        ]),
        inventory([]),
      ),
    ).toThrow('invalid normalized input');
  });

  it('handles partial descriptors as inconclusive without false loss findings while keeping visible reuse findings', () => {
    const result = diff(
      inventory([
        message('acme.v1.Partial', {
          reservedNames: [
            { name: 'reused_name', source: { file: 'partial.proto', line: 3 } },
            { name: 'omitted_in_head', source: { file: 'partial.proto', line: 4 } },
          ],
          fields: [
            { number: 2, name: 'removed_in_head', source: { file: 'partial.proto', line: 5 } },
          ],
          source: { file: 'partial.proto', line: 1 },
        }),
      ]),
      inventory(
        [
          message('acme.v1.Partial', {
            fields: [
              { number: 9, name: 'reused_name', source: { file: 'partial.proto', line: 12 } },
            ],
            incomplete: true,
            source: { file: 'partial.proto', line: 1 },
          }),
        ],
        'incomplete',
      ),
    );

    expect(result).toEqual({
      validatorVersion: PROTOBUF_RESERVED_NAMES_VERSION,
      status: 'inconclusive',
      diagnostics: [
        {
          code: 'inventory-incomplete',
          side: 'after',
          evidenceLevel: 'static_tool',
        },
        {
          code: 'incomplete-message',
          fullName: 'acme.v1.Partial',
          side: 'after',
          source: { file: 'partial.proto', line: 1 },
          evidenceLevel: 'static_tool',
        },
        {
          code: 'reused-reserved-field-name',
          fullName: 'acme.v1.Partial',
          fieldName: 'reused_name',
          fieldNumber: 9,
          reservationSource: { file: 'partial.proto', line: 3 },
          fieldSource: { file: 'partial.proto', line: 12 },
          evidenceLevel: 'static_tool',
        },
      ],
    });
  });

  it('produces deterministic ordering independent of input order and treats exact field name casing separately', () => {
    const result = diff(
      inventory([
        message('acme.v1.Z', {
          reservedNames: [{ name: 'old_z' }],
        }),
        message('acme.v1.A', {
          reservedNames: [{ name: 'oldB' }, { name: 'old_a' }],
          fields: [{ number: 4, name: 'userName' }],
        }),
      ]),
      inventory([
        message('acme.v1.A', {
          fields: [
            { number: 10, name: 'old_a' },
            { number: 11, name: 'oldB' },
            { number: 4, name: 'user_name' },
          ],
        }),
        message('acme.v1.Z', {
          fields: [{ number: 1, name: 'old_z' }],
        }),
      ]),
    );

    expect(result.diagnostics).toEqual([
      {
        code: 'reused-reserved-field-name',
        fullName: 'acme.v1.A',
        fieldName: 'oldB',
        fieldNumber: 11,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'reused-reserved-field-name',
        fullName: 'acme.v1.A',
        fieldName: 'old_a',
        fieldNumber: 10,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'removed-field-name-unreserved',
        fullName: 'acme.v1.A',
        fieldName: 'userName',
        fieldNumber: 4,
        evidenceLevel: 'static_tool',
      },
      {
        code: 'reused-reserved-field-name',
        fullName: 'acme.v1.Z',
        fieldName: 'old_z',
        fieldNumber: 1,
        evidenceLevel: 'static_tool',
      },
    ]);
  });
});
