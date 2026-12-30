import { describe, expect, it } from 'vitest';
import type { StructuredLogContract } from '../src/structured-log-contract.js';
import {
  STRUCTURED_LOG_SCHEMA_DELTA_VERSION,
  compareStructuredLogContracts,
} from '../src/structured-log-schema-delta.js';

const baseContract: StructuredLogContract = {
  version: '1.0.0',
  events: [
    {
      name: 'http.request',
      fields: [
        { name: 'status', type: 'number', required: true, nullable: false },
        { name: 'requestId', type: 'string', required: true, nullable: false },
        { name: 'ok', type: 'boolean', required: true, nullable: false },
        { name: 'note', type: 'string', required: false, nullable: true },
      ],
    },
    {
      name: 'job.finish',
      fields: [
        { name: 'status', type: 'string', required: true, nullable: false },
        { name: 'durationMs', type: 'number', required: true, nullable: false },
      ],
    },
  ],
};

function inv(contract: StructuredLogContract, complete = true) {
  return { complete, contract };
}

describe('structured log schema delta', () => {
  it('returns no diagnostics for identical contracts, additive optional fields and reordering', () => {
    const after: StructuredLogContract = {
      version: '1.1.0',
      events: [
        {
          name: 'job.finish',
          fields: [
            { name: 'durationMs', type: 'number', required: true, nullable: false },
            { name: 'status', type: 'string', required: true, nullable: false },
            { name: 'worker', type: 'string', required: false, nullable: true },
          ],
        },
        {
          name: 'http.request',
          fields: [
            { name: 'traceId', type: 'string', required: false, nullable: false },
            { name: 'note', type: 'string', required: false, nullable: true },
            { name: 'ok', type: 'boolean', required: true, nullable: false },
            { name: 'requestId', type: 'string', required: true, nullable: false },
            { name: 'status', type: 'number', required: true, nullable: false },
          ],
        },
      ],
    };

    const result = compareStructuredLogContracts({
      before: inv(baseContract),
      after: inv(after),
    });

    expect(result).toEqual({
      validatorVersion: STRUCTURED_LOG_SCHEMA_DELTA_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '1.1.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [],
    });
  });

  it('reports removed whole event without per-field noise and preserves static_tool ceiling', () => {
    const after: StructuredLogContract = {
      version: '2.0.0',
      events: [baseContract.events[0]!],
    };

    const result = compareStructuredLogContracts({
      before: inv(baseContract),
      after: inv(after),
    });

    expect(result).toEqual({
      validatorVersion: '1.0.0',
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'removed-event', event: 'job.finish' }],
    });
  });

  it('tracks same field names independently across different events', () => {
    const after: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'status', type: 'string', required: true, nullable: false },
            { name: 'requestId', type: 'string', required: true, nullable: false },
            { name: 'ok', type: 'boolean', required: true, nullable: false },
            { name: 'note', type: 'string', required: false, nullable: true },
          ],
        },
        {
          name: 'job.finish',
          fields: [
            { name: 'status', type: 'string', required: true, nullable: false },
            { name: 'durationMs', type: 'number', required: true, nullable: false },
          ],
        },
      ],
    };

    const result = compareStructuredLogContracts({
      before: inv(baseContract),
      after: inv(after),
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'changed-field-type',
        event: 'http.request',
        field: 'status',
        beforeType: 'number',
        afterType: 'string',
      },
    ]);
  });

  it('reports multiple independent changes on the same event and field', () => {
    const after: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'status', type: 'string', required: false, nullable: true },
            { name: 'ok', type: 'boolean', required: true, nullable: false },
          ],
        },
        {
          name: 'job.finish',
          fields: [{ name: 'durationMs', type: 'number', required: true, nullable: false }],
        },
      ],
    };

    const result = compareStructuredLogContracts({
      before: inv(baseContract),
      after: inv(after),
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'removed-required-field',
        event: 'http.request',
        field: 'requestId',
      },
      {
        code: 'changed-field-type',
        event: 'http.request',
        field: 'status',
        beforeType: 'number',
        afterType: 'string',
      },
      {
        code: 'required-became-nullable',
        event: 'http.request',
        field: 'status',
      },
      {
        code: 'required-became-optional',
        event: 'http.request',
        field: 'status',
      },
      {
        code: 'removed-required-field',
        event: 'job.finish',
        field: 'status',
      },
    ]);
  });

  it('does not report removing an optional field', () => {
    const after: StructuredLogContract = {
      version: '1.1.0',
      events: [
        {
          name: 'http.request',
          fields: baseContract.events[0]!.fields.filter((f) => f.name !== 'note'),
        },
        baseContract.events[1]!,
      ],
    };

    expect(
      compareStructuredLogContracts({
        before: inv(baseContract),
        after: inv(after),
      }).diagnostics,
    ).toEqual([]);
  });

  it('returns inconclusive for incomplete inventories while preserving version pair and ceiling', () => {
    const after: StructuredLogContract = {
      version: '2.0.0',
      events: [],
    };

    expect(
      compareStructuredLogContracts({
        before: inv(baseContract, false),
        after: inv(after, true),
      }),
    ).toEqual({
      validatorVersion: '1.0.0',
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });

    expect(
      compareStructuredLogContracts({
        before: inv(baseContract, true),
        after: inv(after, false),
      }),
    ).toEqual({
      validatorVersion: '1.0.0',
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      diagnostics: [{ code: 'inconclusive' }],
    });
  });

  it('rejects malformed contracts, duplicates and excessive input even when incomplete', () => {
    // Duplicate event
    expect(() =>
      compareStructuredLogContracts({
        before: inv(
          { version: '1.0.0', events: [baseContract.events[0]!, baseContract.events[0]!] },
          false,
        ),
        after: inv(baseContract, true),
      }),
    ).toThrow('invalid input');

    // Duplicate field
    expect(() =>
      compareStructuredLogContracts({
        before: inv(baseContract, true),
        after: inv(
          {
            version: '1.0.1',
            events: [
              {
                name: 'http.request',
                fields: [
                  { name: 'status', type: 'number', required: true, nullable: false },
                  { name: 'status', type: 'number', required: true, nullable: false },
                ],
              },
            ],
          },
          false,
        ),
      }),
    ).toThrow('invalid input');

    // Invalid version
    expect(() =>
      compareStructuredLogContracts({
        before: inv({ version: '../bad', events: [] }),
        after: inv(baseContract),
      }),
    ).toThrow('invalid input');

    // Invalid primitive type
    expect(() =>
      compareStructuredLogContracts({
        before: inv(baseContract),
        after: inv({
          version: '2.0.0',
          events: [
            {
              name: 'http.request',
              fields: [
                {
                  name: 'status',
                  type: 'object' as 'string',
                  required: true,
                  nullable: false,
                },
              ],
            },
          ],
        }),
      }),
    ).toThrow('invalid input');

    // Too many events
    expect(() =>
      compareStructuredLogContracts({
        before: inv({
          version: '1.0.0',
          events: Array.from({ length: 1_001 }, (_, i) => ({
            name: `ev_${i}`,
            fields: [],
          })),
        }),
        after: inv({ version: '1.0.1', events: [] }),
      }),
    ).toThrow('invalid input');

    // Too many fields
    expect(() =>
      compareStructuredLogContracts({
        before: inv({
          version: '1.0.0',
          events: [
            {
              name: 'big',
              fields: Array.from({ length: 10_001 }, (_, i) => ({
                name: `f_${i}`,
                type: 'string',
                required: true,
                nullable: false,
              })),
            },
          ],
        }),
        after: inv({ version: '1.0.1', events: [] }),
      }),
    ).toThrow('invalid input');

    // Non-object input
    expect(() =>
      compareStructuredLogContracts(
        null as unknown as Parameters<typeof compareStructuredLogContracts>[0],
      ),
    ).toThrow('invalid input');
  });

  it('sorts diagnostics deterministically and does not mutate inputs', () => {
    const beforeSnapshot = structuredClone(baseContract);
    const reversedBefore: StructuredLogContract = {
      version: '1.0.0',
      events: [...baseContract.events]
        .reverse()
        .map((e) => ({ ...e, fields: [...e.fields].reverse() })),
    };
    const after: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'http.request',
          fields: [{ name: 'status', type: 'boolean', required: false, nullable: true }],
        },
      ],
    };

    const first = compareStructuredLogContracts({ before: inv(baseContract), after: inv(after) });
    const second = compareStructuredLogContracts({
      before: inv(reversedBefore),
      after: inv(after),
    });

    expect(first).toEqual(second);
    expect(baseContract).toEqual(beforeSnapshot);
  });
});
