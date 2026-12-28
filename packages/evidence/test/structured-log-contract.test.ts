import { describe, expect, it } from 'vitest';
import { validateStructuredLogContract } from '../src/structured-log-contract.js';

const contract = {
  version: '1.0.0',
  events: [
    {
      name: 'request',
      fields: [
        { name: 'ok', type: 'boolean', required: true, nullable: false },
        { name: 'count', type: 'number', required: true, nullable: false },
        { name: 'note', type: 'string', required: false, nullable: true },
      ],
    },
  ],
} as const;
const location = { path: 'src/log.ts', line: 10 };
const known = (value: string | number | boolean | null) => ({ kind: 'known' as const, value });
const event = {
  type: 'request',
  location,
  fields: [
    { name: 'ok', value: known(false) },
    { name: 'count', value: known(0) },
    { name: 'note', value: known(null) },
  ],
};

describe('structured log contract', () => {
  it('accepts false, zero, nullable null and optional absence', () => {
    expect(validateStructuredLogContract(contract, [event]).diagnostics).toEqual([]);
    expect(
      validateStructuredLogContract(contract, [{ ...event, fields: event.fields.slice(0, 2) }])
        .diagnostics,
    ).toEqual([]);
  });
  it('distinguishes missing, extra, unknown and proven mismatches without exposing values', () => {
    const result = validateStructuredLogContract(contract, [
      {
        ...event,
        fields: [
          { name: 'ok', value: { kind: 'unknown' } },
          { name: 'note', value: known('secret-value') },
          { name: 'extra', value: known('secret-value') },
        ],
      },
      {
        ...event,
        location: { path: 'src/log.ts', line: 11 },
        fields: [
          { name: 'ok', value: known(null) },
          { name: 'count', value: known('secret-value') },
        ],
      },
    ]);
    expect(result.diagnostics).toEqual([
      { code: 'missing-field', event: 'request', field: 'count', location },
      { code: 'extra-field', event: 'request', field: 'extra', location },
      { code: 'unknown-value', event: 'request', field: 'ok', location },
      {
        code: 'type-mismatch',
        event: 'request',
        field: 'count',
        location: { path: 'src/log.ts', line: 11 },
      },
      {
        code: 'type-mismatch',
        event: 'request',
        field: 'ok',
        location: { path: 'src/log.ts', line: 11 },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('secret-value');
    expect(result).toMatchObject({
      validatorVersion: '1.0.0',
      contractVersion: '1.0.0',
      evidenceCeiling: 'static_tool',
    });
  });
  it('reports an unknown event without guessing field gaps', () => {
    expect(
      validateStructuredLogContract(contract, [{ ...event, type: 'other' }]).diagnostics,
    ).toEqual([{ code: 'unknown-event', event: 'other', location }]);
  });
  it('bounds diagnostics across repeated events without returning a partial report', () => {
    const manyFields = {
      version: '1',
      events: [
        {
          name: 'request',
          fields: Array.from({ length: 100 }, (_, i) => ({
            name: `field${i}`,
            type: 'string' as const,
            required: true,
            nullable: false,
          })),
        },
      ],
    };
    const repeated = Array.from({ length: 201 }, (_, i) => ({
      type: 'request',
      location: { path: 'src/log.ts', line: i + 1 },
      fields: [],
    }));
    expect(
      validateStructuredLogContract(manyFields, repeated.slice(0, 199)).diagnostics,
    ).toHaveLength(19900);
    expect(
      validateStructuredLogContract(manyFields, repeated.slice(0, 200)).diagnostics,
    ).toHaveLength(20000);
    expect(() => validateStructuredLogContract(manyFields, repeated)).toThrow('invalid input');
  });
  it('rejects duplicate declarations, invalid input and excessive input without including values', () => {
    expect(() =>
      validateStructuredLogContract(
        { ...contract, events: [...contract.events, contract.events[0]] },
        [],
      ),
    ).toThrow('invalid input');
    expect(() =>
      validateStructuredLogContract(
        {
          ...contract,
          events: [
            {
              ...contract.events[0],
              fields: [...contract.events[0].fields, contract.events[0].fields[0]],
            },
          ],
        },
        [],
      ),
    ).toThrow('invalid input');
    expect(() =>
      validateStructuredLogContract(contract, [
        { ...event, fields: [...event.fields, event.fields[0]!] },
      ]),
    ).toThrow('invalid input');
    expect(() =>
      validateStructuredLogContract(contract, [
        { ...event, fields: [{ name: 'ok', value: known(Number.NaN) }] },
      ]),
    ).toThrow('invalid input');
    expect(() => validateStructuredLogContract(contract, Array(1001).fill(event))).toThrow(
      'invalid input',
    );
    expect(() =>
      validateStructuredLogContract(contract, [
        { ...event, location: { path: '../secret', line: 1 } },
      ]),
    ).toThrow('invalid input');
  });
  it('sorts diagnostics independently of declaration order and does not mutate inputs', () => {
    const input = [{ ...event, fields: [{ name: 'z', value: known('private') }] }];
    const snapshot = structuredClone(input);
    const reversed = {
      ...contract,
      events: [{ ...contract.events[0], fields: [...contract.events[0].fields].reverse() }],
    };
    expect(validateStructuredLogContract(contract, input)).toEqual(
      validateStructuredLogContract(reversed, input),
    );
    expect(input).toEqual(snapshot);
  });
});
