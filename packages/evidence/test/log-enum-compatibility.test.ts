import { describe, expect, it } from 'vitest';
import {
  compareLogEnumCompatibility,
  LOG_ENUM_COMPATIBILITY_VERSION,
  type LogEnumProducerInventory,
} from '../src/log-enum-compatibility.js';

const ref = (line: number) => ({ path: 'src/events.ts', line });
const declaration = (value: string, line: number) => ({ value, reference: ref(line) });
const producer = (
  version: string,
  values: readonly ReturnType<typeof declaration>[],
  complete = true,
): LogEnumProducerInventory => ({
  complete,
  version,
  events: [{ name: 'request', fields: [{ name: 'state', values }] }],
});
const consumer = (
  name: string,
  values: readonly ReturnType<typeof declaration>[],
  closed = true,
) => ({
  name,
  closed,
  expectations: [{ event: 'request', field: 'state', values }],
});

describe('log enum compatibility', () => {
  it('compares unique overlapping finite domains and identifies newly producible outside values without exposing them', () => {
    const result = compareLogEnumCompatibility({
      before: producer('1.0.0', [
        declaration('open', 1),
        declaration('open', 2),
        declaration('done', 3),
      ]),
      after: producer('2.0.0', [
        declaration('open', 4),
        declaration('new-secret-enum', 5),
        declaration('new-secret-enum', 6),
      ]),
      consumers: [consumer('billing', [declaration('open', 10), declaration('done', 11)])],
    });
    expect(result).toEqual({
      version: LOG_ENUM_COMPATIBILITY_VERSION,
      beforeVersion: '1.0.0',
      afterVersion: '2.0.0',
      status: 'complete',
      evidenceCeiling: 'static_tool',
      findings: [
        {
          code: 'regression',
          event: 'request',
          field: 'state',
          consumer: 'billing',
          beforeOutsideCount: 0,
          afterOutsideCount: 1,
          newlyOutsideCount: 1,
          references: [
            { path: 'src/events.ts', line: 5 },
            { path: 'src/events.ts', line: 6 },
          ],
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('new-secret-enum');
  });

  it('separates an existing mismatch from a regression and reports one result per consumer', () => {
    const result = compareLogEnumCompatibility({
      before: producer('1', [declaration('legacy', 1), declaration('shared', 2)]),
      after: producer('2', [
        declaration('legacy', 3),
        declaration('shared', 4),
        declaration('added', 5),
      ]),
      consumers: [
        consumer('a', [declaration('shared', 10)]),
        consumer('b', [declaration('legacy', 11), declaration('shared', 12)]),
      ],
    });
    expect(result.findings).toEqual([
      {
        code: 'regression',
        event: 'request',
        field: 'state',
        consumer: 'a',
        beforeOutsideCount: 1,
        afterOutsideCount: 2,
        newlyOutsideCount: 1,
        references: [
          { path: 'src/events.ts', line: 3 },
          { path: 'src/events.ts', line: 5 },
        ],
      },
      {
        code: 'regression',
        event: 'request',
        field: 'state',
        consumer: 'b',
        beforeOutsideCount: 0,
        afterOutsideCount: 1,
        newlyOutsideCount: 1,
        references: [{ path: 'src/events.ts', line: 5 }],
      },
    ]);
  });

  it('reports a removed producer value as no longer outside and keeps a persistent mismatch existing', () => {
    const result = compareLogEnumCompatibility({
      before: producer('1', [declaration('bad', 1), declaration('stays-bad', 2)]),
      after: producer('2', [declaration('stays-bad', 3)]),
      consumers: [consumer('worker', [declaration('ok', 10)])],
    });
    expect(result.findings).toEqual([
      {
        code: 'existing-mismatch',
        event: 'request',
        field: 'state',
        consumer: 'worker',
        beforeOutsideCount: 2,
        afterOutsideCount: 1,
        newlyOutsideCount: 0,
        references: [{ path: 'src/events.ts', line: 3 }],
      },
    ]);
  });

  it('marks open consumer contracts and unknown producer fields inconclusive', () => {
    const result = compareLogEnumCompatibility({
      before: producer('1', [declaration('ok', 1)]),
      after: producer('2', [declaration('ok', 2)]),
      consumers: [
        {
          name: 'open',
          closed: false,
          expectations: [{ event: 'request', field: 'state', values: [] }],
        },
        {
          name: 'missing',
          closed: true,
          expectations: [{ event: 'request', field: 'absent', values: [] }],
        },
      ],
    });
    expect(result.status).toBe('inconclusive');
    expect(result.findings).toEqual([
      {
        code: 'inconclusive',
        reason: 'unknown-field',
        event: 'request',
        field: 'absent',
        consumer: 'missing',
      },
      {
        code: 'inconclusive',
        reason: 'open-consumer',
        event: 'request',
        field: 'state',
        consumer: 'open',
      },
    ]);
  });

  it('requires complete producer snapshots and validates malformed snapshots before returning', () => {
    expect(
      compareLogEnumCompatibility({
        before: producer('1', [], false),
        after: producer('2', []),
        consumers: [],
      }),
    ).toMatchObject({ status: 'inconclusive', findings: [{ reason: 'incomplete-producer' }] });
    expect(() =>
      compareLogEnumCompatibility({
        before: { ...producer('1', []), events: [{ name: 'bad/name', fields: [] }] },
        after: producer('2', []),
        consumers: [],
      }),
    ).toThrow('invalid input');
  });

  it('rejects duplicate identities and inputs over comparison limits', () => {
    expect(() =>
      compareLogEnumCompatibility({
        before: producer('1', []),
        after: producer('2', []),
        consumers: [consumer('same', []), consumer('same', [])],
      }),
    ).toThrow('invalid input');
    const tooManyEvents = Array.from({ length: 1_001 }, (_, index) => ({
      name: `e${index}`,
      fields: [],
    }));
    expect(() =>
      compareLogEnumCompatibility({
        before: { complete: true, version: '1', events: tooManyEvents },
        after: producer('2', []),
        consumers: [],
      }),
    ).toThrow('invalid input');
  });
});
