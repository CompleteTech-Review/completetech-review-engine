import { describe, expect, it } from 'vitest';
import type { StructuredLogContract } from '../src/structured-log-contract.js';
import {
  LOG_CONSUMER_FIELD_ALTERNATIVES_VERSION,
  compareLogConsumerFieldAlternatives,
  type LogConsumerFieldAlternativeConsumer,
} from '../src/log-consumer-field-alternatives.js';

const schema = (
  version: string,
  fields: StructuredLogContract['events'][number]['fields'],
): StructuredLogContract => ({
  version,
  events: [{ name: 'request', fields }],
});
const inventory = (contract: StructuredLogContract, complete = true) => ({ complete, contract });
const consumer = (
  groups: LogConsumerFieldAlternativeConsumer['groups'],
): LogConsumerFieldAlternativeConsumer => ({ id: 'reader', schemaVersion: 'reader-1', groups });
const group = (
  id: string,
  alternatives: LogConsumerFieldAlternativeConsumer['groups'][number]['alternatives'],
  event = 'request',
) => ({
  id,
  event,
  alternatives,
});
const alternative = (
  field: string,
  type: 'string' | 'number' | 'boolean' = 'string',
  requiresNonNull = true,
) => ({
  field,
  type,
  requiresNonNull,
});

describe('log consumer field alternatives', () => {
  it('accepts either required dual-written field and allows removal after its replacement is mandatory', () => {
    const before = schema('1.0.0', [
      { name: 'oldName', type: 'string', required: true, nullable: false },
      { name: 'newName', type: 'string', required: true, nullable: false },
    ]);
    const after = schema('2.0.0', [
      { name: 'newName', type: 'string', required: true, nullable: false },
    ]);
    expect(
      compareLogConsumerFieldAlternatives({
        before: inventory(before),
        after: inventory(after),
        consumers: [consumer([group('renamed', [alternative('oldName'), alternative('newName')])])],
      }),
    ).toMatchObject({ status: 'complete', diagnostics: [] });
  });

  it('does not treat two optional alternatives as collectively guaranteed', () => {
    const contract = schema('1.0.0', [
      { name: 'oldName', type: 'string', required: false, nullable: false },
      { name: 'newName', type: 'string', required: false, nullable: false },
    ]);
    expect(
      compareLogConsumerFieldAlternatives({
        before: inventory(contract),
        after: inventory(contract),
        consumers: [consumer([group('rename', [alternative('oldName'), alternative('newName')])])],
      }).diagnostics,
    ).toEqual([expect.objectContaining({ code: 'no-accepted-field', state: 'existing-mismatch' })]);
  });

  it('requires an alternative to match its declared type and nullability', () => {
    const before = schema('1.0.0', [
      { name: 'legacy', type: 'string', required: true, nullable: false },
      { name: 'candidate', type: 'number', required: true, nullable: true },
    ]);
    const after = schema('2.0.0', [
      { name: 'legacy', type: 'boolean', required: true, nullable: false },
      { name: 'candidate', type: 'number', required: true, nullable: true },
    ]);
    const result = compareLogConsumerFieldAlternatives({
      before: inventory(before),
      after: inventory(after),
      consumers: [consumer([group('typed', [alternative('legacy'), alternative('candidate')])])],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({ code: 'no-accepted-field', state: 'newly-incompatible' }),
    ]);
    expect(
      compareLogConsumerFieldAlternatives({
        before: inventory(before),
        after: inventory(after),
        consumers: [consumer([group('nullable-ok', [alternative('candidate', 'number', false)])])],
      }).diagnostics,
    ).toEqual([]);
  });

  it('keeps groups scoped to their event and reports missing events and repeated groups independently', () => {
    const before: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'request',
          fields: [{ name: 'id', type: 'string', required: true, nullable: false }],
        },
        { name: 'job', fields: [{ name: 'id', type: 'string', required: false, nullable: false }] },
      ],
    };
    const after: StructuredLogContract = { version: '2.0.0', events: [] };
    const result = compareLogConsumerFieldAlternatives({
      before: inventory(before),
      after: inventory(after),
      consumers: [
        consumer([
          group('gone', [alternative('id')]),
          group('already-bad', [alternative('id')], 'job'),
          group('again', [alternative('id')]),
        ]),
      ],
    });
    expect(result.diagnostics).toEqual([
      expect.objectContaining({
        groupId: 'already-bad',
        code: 'missing-event',
        state: 'existing-mismatch',
      }),
      expect.objectContaining({
        groupId: 'again',
        code: 'missing-event',
        state: 'newly-incompatible',
      }),
      expect.objectContaining({
        groupId: 'gone',
        code: 'missing-event',
        state: 'newly-incompatible',
      }),
    ]);
  });

  it('returns inconclusive for incomplete snapshots after validating inputs', () => {
    const contract = schema('1.0.0', [
      { name: 'id', type: 'string', required: true, nullable: false },
    ]);
    expect(
      compareLogConsumerFieldAlternatives({
        before: inventory(contract, false),
        after: inventory(contract),
        consumers: [consumer([group('id', [alternative('id')])])],
      }),
    ).toEqual({
      validatorVersion: LOG_CONSUMER_FIELD_ALTERNATIVES_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '1.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });
});
