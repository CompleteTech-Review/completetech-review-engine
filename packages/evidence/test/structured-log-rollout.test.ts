import { describe, expect, it } from 'vitest';
import type { StructuredLogContract } from '../src/structured-log-contract.js';
import { assessStructuredLogRollout } from '../src/structured-log-rollout.js';

const before: StructuredLogContract = {
  version: '1.4.0',
  events: [
    {
      name: 'payment.recorded',
      fields: [
        { name: 'id', type: 'string', required: true, nullable: false },
        { name: 'note', type: 'string', required: true, nullable: false },
        { name: 'legacyRef', type: 'string', required: false, nullable: false },
        { name: 'maybe', type: 'string', required: false, nullable: true },
        { name: 'amount', type: 'number', required: true, nullable: false },
      ],
    },
    {
      name: 'job.finished',
      fields: [{ name: 'id', type: 'string', required: true, nullable: false }],
    },
  ],
};

const inventory = (contract: StructuredLogContract, complete = true) => ({ complete, contract });
const field = (
  name: string,
  type: 'string' | 'number' | 'boolean',
  required: boolean,
  nullable: boolean,
) => ({ name, type, required, nullable });

describe('structured log rollout report', () => {
  it('keeps reader and producer directions distinct across simultaneous changes', () => {
    const after: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'payment.recorded',
          fields: [
            field('id', 'string', true, false),
            field('note', 'string', false, true),
            field('legacyRef', 'string', true, false),
            field('maybe', 'string', false, false),
            field('amount', 'string', true, false),
            field('newFlag', 'boolean', true, false),
          ],
        },
      ],
    };

    const report = assessStructuredLogRollout({
      before: inventory(before),
      after: inventory(after),
    });
    expect(report).toMatchObject({
      validatorVersion: '1.0.0',
      beforeVersion: '1.4.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      readerCompatibility: {
        direction: 'earlier-reader-against-later-emissions',
        inventoryCoverage: 'complete',
        diagnostics: [
          {
            code: 'removed-event',
            event: 'job.finished',
            direction: 'earlier-reader-against-later-emissions',
            beforeVersion: '1.4.0',
            afterVersion: '2.0.0',
          },
          {
            code: 'changed-field-type',
            event: 'payment.recorded',
            field: 'amount',
            beforeType: 'number',
            afterType: 'string',
            direction: 'earlier-reader-against-later-emissions',
            beforeVersion: '1.4.0',
            afterVersion: '2.0.0',
          },
          {
            code: 'required-became-nullable',
            event: 'payment.recorded',
            field: 'note',
            direction: 'earlier-reader-against-later-emissions',
            beforeVersion: '1.4.0',
            afterVersion: '2.0.0',
          },
          {
            code: 'required-became-optional',
            event: 'payment.recorded',
            field: 'note',
            direction: 'earlier-reader-against-later-emissions',
            beforeVersion: '1.4.0',
            afterVersion: '2.0.0',
          },
        ],
      },
      producerCompatibility: {
        direction: 'earlier-producer-against-later-contract',
        inventoryCoverage: 'complete',
        diagnostics: [
          {
            code: 'optional-became-required',
            event: 'payment.recorded',
            field: 'legacyRef',
            direction: 'earlier-producer-against-later-contract',
            beforeVersion: '1.4.0',
            afterVersion: '2.0.0',
          },
          {
            code: 'nullable-became-invalid',
            event: 'payment.recorded',
            field: 'maybe',
            direction: 'earlier-producer-against-later-contract',
            beforeVersion: '1.4.0',
            afterVersion: '2.0.0',
          },
          {
            code: 'newly-required-field',
            event: 'payment.recorded',
            field: 'newFlag',
            direction: 'earlier-producer-against-later-contract',
            beforeVersion: '1.4.0',
            afterVersion: '2.0.0',
          },
        ],
      },
    });
  });

  it('marks each direction incomplete when inventory coverage is unknown', () => {
    const report = assessStructuredLogRollout({
      before: inventory(before, false),
      after: inventory({ version: '2.0.0', events: [] }),
    });
    expect(report.status).toBe('inconclusive');
    expect(report.readerCompatibility).toMatchObject({
      inventoryCoverage: 'incomplete',
      diagnostics: [
        {
          code: 'inconclusive',
          direction: 'earlier-reader-against-later-emissions',
          beforeVersion: '1.4.0',
          afterVersion: '2.0.0',
        },
      ],
    });
    expect(report.producerCompatibility).toMatchObject({
      inventoryCoverage: 'incomplete',
      diagnostics: [
        {
          code: 'inconclusive',
          direction: 'earlier-producer-against-later-contract',
          beforeVersion: '1.4.0',
          afterVersion: '2.0.0',
        },
      ],
    });
  });

  it('rejects malformed inventories even when coverage is incomplete', () => {
    const malformed = { version: 'bad/version', events: [] } as unknown as StructuredLogContract;
    expect(() =>
      assessStructuredLogRollout({ before: inventory(malformed, false), after: inventory(before) }),
    ).toThrow('invalid input');
  });
});
