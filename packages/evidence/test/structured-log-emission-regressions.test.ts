import { describe, expect, it } from 'vitest';
import type { NormalizedLogEvent, StructuredLogContract } from '../src/structured-log-contract.js';
import {
  STRUCTURED_LOG_EMISSION_REGRESSIONS_VERSION,
  compareStructuredLogEmissionRegressions,
} from '../src/structured-log-emission-regressions.js';

const known = (value: string | number | boolean | null) => ({ kind: 'known' as const, value });
const unknown = { kind: 'unknown' as const };
const inv = (contract: StructuredLogContract, complete = true) => ({ complete, contract });

const baseContract: StructuredLogContract = {
  version: '1.0.0',
  events: [
    {
      name: 'http.request',
      fields: [
        { name: 'requestId', type: 'string', required: true, nullable: false },
        { name: 'status', type: 'number', required: true, nullable: false },
        { name: 'ok', type: 'boolean', required: true, nullable: false },
        { name: 'note', type: 'string', required: false, nullable: true },
        { name: 'userTag', type: 'string', required: false, nullable: false },
      ],
    },
    {
      name: 'job.finish',
      fields: [
        { name: 'jobId', type: 'string', required: true, nullable: false },
        { name: 'durationMs', type: 'number', required: true, nullable: false },
      ],
    },
  ],
};

describe('structured log emission regressions', () => {
  it('separates newly required field, tightened nullability, changed type, removed event, and ignores unrelated optional additions', () => {
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'requestId', type: 'string', required: true, nullable: false },
            { name: 'status', type: 'string', required: true, nullable: false },
            { name: 'ok', type: 'boolean', required: true, nullable: false },
            { name: 'note', type: 'string', required: false, nullable: false },
            { name: 'userTag', type: 'string', required: true, nullable: false },
            { name: 'traceId', type: 'string', required: false, nullable: true },
          ],
        },
      ],
    };

    const events: readonly NormalizedLogEvent[] = [
      {
        type: 'http.request',
        location: { path: 'src/http.ts', line: 12 },
        fields: [
          { name: 'requestId', value: known('req-secret-1') },
          { name: 'status', value: known(200) },
          { name: 'ok', value: known(true) },
          { name: 'note', value: known(null) },
        ],
      },
      {
        type: 'job.finish',
        location: { path: 'src/job.ts', line: 44 },
        fields: [
          { name: 'jobId', value: known('job-secret-2') },
          { name: 'durationMs', value: known(15) },
        ],
      },
    ];

    const result = compareStructuredLogEmissionRegressions({
      before: inv(baseContract),
      after: inv(afterContract),
      events,
    });

    expect(result).toEqual({
      version: STRUCTURED_LOG_EMISSION_REGRESSIONS_VERSION,
      validatorVersion: '1.0.0',
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      newFailures: [
        {
          code: 'type-mismatch',
          event: 'http.request',
          field: 'note',
          location: { path: 'src/http.ts', line: 12 },
        },
        {
          code: 'type-mismatch',
          event: 'http.request',
          field: 'status',
          location: { path: 'src/http.ts', line: 12 },
        },
        {
          code: 'missing-field',
          event: 'http.request',
          field: 'userTag',
          location: { path: 'src/http.ts', line: 12 },
        },
        {
          code: 'unknown-event',
          event: 'job.finish',
          location: { path: 'src/job.ts', line: 44 },
        },
      ],
      persistentFailures: [],
      inconclusive: [],
    });

    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('req-secret-1');
    expect(serialized).not.toContain('job-secret-2');
    expect(serialized).not.toContain('traceId');
  });

  it('separates persistent failures from new ones and keeps unknown values inconclusive', () => {
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'requestId', type: 'string', required: true, nullable: false },
            { name: 'status', type: 'string', required: true, nullable: false },
            { name: 'ok', type: 'boolean', required: true, nullable: false },
            { name: 'note', type: 'string', required: false, nullable: true },
            { name: 'userTag', type: 'string', required: true, nullable: false },
          ],
        },
      ],
    };

    const events: readonly NormalizedLogEvent[] = [
      {
        type: 'http.request',
        location: { path: 'src/http.ts', line: 20 },
        fields: [
          { name: 'requestId', value: unknown },
          { name: 'status', value: known(500) },
          { name: 'extra', value: known('private-extra-value') },
        ],
      },
    ];

    const result = compareStructuredLogEmissionRegressions({
      before: inv(baseContract),
      after: inv(afterContract),
      events,
    });

    expect(result.status).toBe('complete');
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.newFailures).toEqual([
      {
        code: 'type-mismatch',
        event: 'http.request',
        field: 'status',
        location: { path: 'src/http.ts', line: 20 },
      },
      {
        code: 'missing-field',
        event: 'http.request',
        field: 'userTag',
        location: { path: 'src/http.ts', line: 20 },
      },
    ]);
    expect(result.persistentFailures).toEqual([
      {
        code: 'extra-field',
        event: 'http.request',
        field: 'extra',
        location: { path: 'src/http.ts', line: 20 },
      },
      {
        code: 'missing-field',
        event: 'http.request',
        field: 'ok',
        location: { path: 'src/http.ts', line: 20 },
      },
    ]);
    expect(result.inconclusive).toEqual([
      {
        code: 'unknown-value',
        event: 'http.request',
        field: 'requestId',
        location: { path: 'src/http.ts', line: 20 },
      },
    ]);
    expect(JSON.stringify(result)).not.toContain('private-extra-value');
  });

  it('tracks two distinct events sharing the same source location independently', () => {
    const sharedLocation = { path: 'src/shared.ts', line: 8 };
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [
        baseContract.events[0]!,
        {
          name: 'job.finish',
          fields: [
            { name: 'jobId', type: 'string', required: true, nullable: false },
            { name: 'durationMs', type: 'number', required: true, nullable: false },
            { name: 'region', type: 'string', required: true, nullable: false },
          ],
        },
      ],
    };

    const events: readonly NormalizedLogEvent[] = [
      {
        type: 'http.request',
        location: sharedLocation,
        fields: [
          { name: 'requestId', value: known('r1') },
          { name: 'status', value: known(200) },
          // ok intentionally missing in both before and after
        ],
      },
      {
        type: 'job.finish',
        location: sharedLocation,
        fields: [
          { name: 'jobId', value: known('j1') },
          { name: 'durationMs', value: known(5) },
        ],
      },
    ];

    const result = compareStructuredLogEmissionRegressions({
      before: inv(baseContract),
      after: inv(afterContract),
      events,
    });

    expect(result.newFailures).toEqual([
      {
        code: 'missing-field',
        event: 'job.finish',
        field: 'region',
        location: sharedLocation,
      },
    ]);
    expect(result.persistentFailures).toEqual([
      {
        code: 'missing-field',
        event: 'http.request',
        field: 'ok',
        location: sharedLocation,
      },
    ]);
    expect(result.inconclusive).toEqual([]);
  });

  it('keeps results inconclusive when either schema inventory is incomplete', () => {
    const events: readonly NormalizedLogEvent[] = [
      {
        type: 'job.finish',
        location: { path: 'src/job.ts', line: 10 },
        fields: [{ name: 'jobId', value: known('j-secret') }],
      },
    ];
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [baseContract.events[0]!],
    };

    const beforeIncomplete = compareStructuredLogEmissionRegressions({
      before: inv(baseContract, false),
      after: inv(afterContract, true),
      events,
    });
    expect(beforeIncomplete).toEqual({
      version: '1.0.0',
      validatorVersion: '1.0.0',
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'inconclusive',
      evidenceCeiling: 'static_tool',
      newFailures: [],
      persistentFailures: [],
      inconclusive: [
        {
          code: 'unknown-event',
          event: 'job.finish',
          location: { path: 'src/job.ts', line: 10 },
        },
      ],
    });
    expect(JSON.stringify(beforeIncomplete)).not.toContain('j-secret');

    const afterIncomplete = compareStructuredLogEmissionRegressions({
      before: inv(baseContract, true),
      after: inv(afterContract, false),
      events,
    });
    expect(afterIncomplete.status).toBe('inconclusive');
    expect(afterIncomplete.newFailures).toEqual([]);
    expect(afterIncomplete.persistentFailures).toEqual([]);
    expect(afterIncomplete.inconclusive).toHaveLength(1);
  });

  it('enforces input validation and bounds even when inventories are incomplete, without leaking values', () => {
    const validEvent: NormalizedLogEvent = {
      type: 'http.request',
      location: { path: 'src/http.ts', line: 1 },
      fields: [],
    };

    expect(() =>
      compareStructuredLogEmissionRegressions(
        null as unknown as Parameters<typeof compareStructuredLogEmissionRegressions>[0],
      ),
    ).toThrow('invalid input');

    expect(() =>
      compareStructuredLogEmissionRegressions({
        before: { complete: 'yes' as unknown as boolean, contract: baseContract },
        after: inv(baseContract),
        events: [],
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareStructuredLogEmissionRegressions({
        before: inv(
          { version: '1.0.0', events: [baseContract.events[0]!, baseContract.events[0]!] },
          false,
        ),
        after: inv(baseContract, true),
        events: [],
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareStructuredLogEmissionRegressions({
        before: inv(baseContract, false),
        after: inv(baseContract, true),
        events: [
          {
            type: 'http.request',
            location: { path: '../secret-path', line: 1 },
            fields: [{ name: 'requestId', value: known('top-secret') }],
          },
        ],
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareStructuredLogEmissionRegressions({
        before: inv(baseContract),
        after: inv(baseContract),
        events: Array(1_001).fill(validEvent),
      }),
    ).toThrow('invalid input');

    const manyFields: StructuredLogContract = {
      version: '1.0.0',
      events: [
        {
          name: 'big',
          fields: Array.from({ length: 100 }, (_, i) => ({
            name: `field${i}`,
            type: 'string',
            required: true,
            nullable: false,
          })),
        },
      ],
    };
    const repeatedEvents = Array.from({ length: 201 }, (_, i) => ({
      type: 'big',
      location: { path: 'src/big.ts', line: i + 1 },
      fields: [],
    }));
    expect(() =>
      compareStructuredLogEmissionRegressions({
        before: inv(manyFields),
        after: inv(manyFields),
        events: repeatedEvents,
      }),
    ).toThrow('invalid input');
  });

  it('produces deterministic output independent of declaration order and does not mutate inputs', () => {
    const events: readonly NormalizedLogEvent[] = [
      {
        type: 'job.finish',
        location: { path: 'src/b.ts', line: 2 },
        fields: [{ name: 'jobId', value: known('j1') }],
      },
      {
        type: 'http.request',
        location: { path: 'src/a.ts', line: 1 },
        fields: [{ name: 'status', value: unknown }],
      },
    ];
    const afterContract: StructuredLogContract = {
      version: '2.0.0',
      events: [
        {
          name: 'http.request',
          fields: [
            { name: 'status', type: 'string', required: true, nullable: false },
            { name: 'added', type: 'number', required: true, nullable: false },
          ],
        },
        {
          name: 'job.finish',
          fields: [{ name: 'jobId', type: 'boolean', required: true, nullable: false }],
        },
      ],
    };

    const reversedAfter: StructuredLogContract = {
      version: '2.0.0',
      events: [...afterContract.events]
        .reverse()
        .map((e) => ({ ...e, fields: [...e.fields].reverse() })),
    };

    const inputSnapshot = structuredClone({ before: baseContract, after: afterContract, events });
    const first = compareStructuredLogEmissionRegressions({
      before: inv(baseContract),
      after: inv(afterContract),
      events,
    });
    const second = compareStructuredLogEmissionRegressions({
      before: inv(baseContract),
      after: inv(reversedAfter),
      events: [...events].reverse(),
    });

    expect(first).toEqual(second);
    expect({ before: baseContract, after: afterContract, events }).toEqual(inputSnapshot);
  });
});
