import { describe, expect, it } from 'vitest';
import {
  validateStructuredLogContract,
  type StructuredLogContract,
} from '../src/structured-log-contract.js';
import {
  LOG_PRODUCER_COMPATIBILITY_VERSION,
  compareLogProducerCompatibility,
} from '../src/log-producer-compatibility.js';

const before: StructuredLogContract = {
  version: '1.0.0',
  events: [
    {
      name: 'request',
      fields: [
        { name: 'id', type: 'string', required: true, nullable: false },
        { name: 'note', type: 'string', required: false, nullable: true },
      ],
    },
    {
      name: 'job',
      fields: [{ name: 'id', type: 'number', required: false, nullable: false }],
    },
  ],
};

const inventory = (contract: StructuredLogContract, complete = true) => ({ complete, contract });
const field = (
  name: string,
  required: boolean,
  nullable = false,
  type: 'string' | 'number' | 'boolean' = 'string',
) => ({
  name,
  type,
  required,
  nullable,
});

describe('log producer compatibility', () => {
  it('finds old valid emissions rejected by newly required and tightened nullable declarations', () => {
    const after: StructuredLogContract = {
      version: '2.0.0',
      events: [
        { name: 'request', fields: [field('id', true), field('note', true, false)] },
        { name: 'job', fields: [field('id', false, false, 'number')] },
      ],
    };

    expect(
      compareLogProducerCompatibility({ before: inventory(before), after: inventory(after) }),
    ).toEqual({
      validatorVersion: LOG_PRODUCER_COMPATIBILITY_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [
        { code: 'nullable-became-invalid', event: 'request', field: 'note' },
        { code: 'optional-became-required', event: 'request', field: 'note' },
      ],
    });

    const omittedOptional = {
      type: 'request',
      location: { path: 'src/log.ts', line: 1 },
      fields: [{ name: 'id', value: { kind: 'known' as const, value: 'r1' } }],
    };
    const explicitNull = {
      ...omittedOptional,
      location: { path: 'src/log.ts', line: 2 },
      fields: [
        ...omittedOptional.fields,
        { name: 'note', value: { kind: 'known' as const, value: null } },
      ],
    };
    expect(
      validateStructuredLogContract(before, [omittedOptional, explicitNull]).diagnostics,
    ).toEqual([]);
    expect(
      validateStructuredLogContract(after, [omittedOptional, explicitNull]).diagnostics,
    ).toEqual([
      {
        code: 'missing-field',
        event: 'request',
        field: 'note',
        location: omittedOptional.location,
      },
      { code: 'type-mismatch', event: 'request', field: 'note', location: explicitNull.location },
    ]);
  });

  it('ignores harmless optional additions, event and field ordering, and type changes for nullability', () => {
    const after: StructuredLogContract = {
      version: '1.1.0',
      events: [
        { name: 'job', fields: [field('extra', false), field('id', false, false, 'number')] },
        { name: 'request', fields: [field('note', false, false, 'number'), field('id', true)] },
      ],
    };
    expect(
      compareLogProducerCompatibility({ before: inventory(before), after: inventory(after) })
        .diagnostics,
    ).toEqual([]);
  });

  it('scopes matching field identities to retained events and reports newly required fields', () => {
    const after: StructuredLogContract = {
      version: '1.1.0',
      events: [
        {
          name: 'request',
          fields: [field('id', true), field('note', false, true), field('newField', true)],
        },
        { name: 'job', fields: [field('id', true, false, 'number')] },
      ],
    };
    expect(
      compareLogProducerCompatibility({ before: inventory(before), after: inventory(after) })
        .diagnostics,
    ).toEqual([
      { code: 'optional-became-required', event: 'job', field: 'id' },
      { code: 'newly-required-field', event: 'request', field: 'newField' },
    ]);
  });

  it('reports nullable tightening even when the field remains optional', () => {
    const after: StructuredLogContract = {
      version: '1.1.0',
      events: [
        { name: 'request', fields: [field('id', true), field('note', false)] },
        { name: 'job', fields: [field('id', false, false, 'number')] },
      ],
    };
    expect(
      compareLogProducerCompatibility({ before: inventory(before), after: inventory(after) })
        .diagnostics,
    ).toEqual([{ code: 'nullable-became-invalid', event: 'request', field: 'note' }]);
  });

  it('returns inconclusive for incomplete inventories', () => {
    expect(
      compareLogProducerCompatibility({
        before: inventory(before, false),
        after: inventory(before),
      }),
    ).toMatchObject({
      beforeVersion: '1.0.0',
      afterVersion: '1.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('validates malformed declarations even when inventory completeness is false', () => {
    const invalid = { version: 'bad/version', events: [] } as unknown as StructuredLogContract;
    expect(() =>
      compareLogProducerCompatibility({
        before: inventory(invalid, false),
        after: inventory(before),
      }),
    ).toThrow('invalid input');
  });
});
