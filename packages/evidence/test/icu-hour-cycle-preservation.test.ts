import { describe, expect, it } from 'vitest';
import {
  ICU_HOUR_CYCLE_PRESERVATION_LIMITS,
  ICU_HOUR_CYCLE_PRESERVATION_VERSION,
  compareIcuHourCyclePreservation,
  type IcuHourCycleArgument,
  type IcuHourCycleObservation,
} from '../src/icu-hour-cycle-preservation.js';

const loc = (line: number) => ({ file: 'messages.json', line, column: 2 });
const obs = (
  id: string,
  args: readonly IcuHourCycleArgument[],
  line = 1,
): IcuHourCycleObservation => ({
  id,
  location: loc(line),
  status: 'parsed',
  arguments: args,
});
const timeArg = (name: string, skeleton: string): IcuHourCycleArgument => ({
  name,
  kind: 'time',
  formatting: { status: 'available', skeleton },
});
const run = (
  source: readonly IcuHourCycleObservation[],
  target: readonly IcuHourCycleObservation[],
  requiredMessageIds: readonly string[] = ['meeting'],
) =>
  compareIcuHourCyclePreservation({
    targetLocale: 'fr-FR',
    source,
    target,
    requiredMessageIds,
    sourceComplete: true,
    targetComplete: true,
  });

describe('ICU hour cycle preservation', () => {
  it('detects midnight-sensitive changes across all four explicit hour cycles', () => {
    const pairs = [
      ['HHmm', 'hhmm', 'h23', 'h12'],
      ['HHmm', 'KKmm', 'h23', 'h11'],
      ['HHmm', 'kkmm', 'h23', 'h24'],
      ['hhmm', 'KKmm', 'h12', 'h11'],
      ['hhmm', 'kkmm', 'h12', 'h24'],
      ['KKmm', 'kkmm', 'h11', 'h24'],
    ] as const;

    for (const [sourceSkeleton, targetSkeleton, sourceHourCycle, targetHourCycle] of pairs) {
      const result = run(
        [obs('meeting', [timeArg('at', sourceSkeleton)])],
        [obs('meeting', [timeArg('at', targetSkeleton)], 7)],
      );
      expect(result.validatorVersion).toBe(ICU_HOUR_CYCLE_PRESERVATION_VERSION);
      expect(result.evidenceLevel).toBe('static_tool');
      expect(result.diagnostics).toEqual([
        {
          code: 'hour-cycle-changed',
          messageId: 'meeting',
          sourceLocation: loc(1),
          targetLocation: loc(7),
          argument: 'at',
          path: [],
          sourceHourCycle,
          targetHourCycle,
          sourceSkeleton,
          targetSkeleton,
        },
      ]);
    }
  });

  it('ignores field width, field ordering, date fields, timezones, and leading ::', () => {
    const cases: ReadonlyArray<[string, string]> = [
      ['H:mm', 'HH:mm'],
      ['::HHmmss', 'ss mm H'],
      ['h:mm', 'mm hh'],
      ['K:mm', 'mm KK'],
      ['k:mm', 'mm kk'],
      ['yMdHHmmzz', 'MdH:mmv'],
      ['HHmm', 'HHmm a'],
    ];

    for (const [sourceSkeleton, targetSkeleton] of cases) {
      const result = run(
        [obs('meeting', [timeArg('at', sourceSkeleton)])],
        [obs('meeting', [timeArg('at', targetSkeleton)])],
      );
      expect(result.diagnostics).toEqual([]);
    }
  });

  it('ignores non-time arguments and unmatched arguments outside corresponding branches', () => {
    const source = obs('meeting', [
      { name: 'day', kind: 'date', formatting: { status: 'available', skeleton: 'yMd' } },
      { name: 'count', kind: 'number', formatting: { status: 'available', style: 'decimal' } },
      timeArg('onlySource', 'HHmm'),
      {
        name: 'mode',
        kind: 'select',
        branches: [
          { selector: 'summary', arguments: [timeArg('at', 'HHmm')] },
          { selector: 'sourceOnly', arguments: [timeArg('at', 'hhmm')] },
        ],
      },
    ]);
    const target = obs('meeting', [
      { name: 'day', kind: 'date', formatting: { status: 'available', skeleton: 'yMMMd' } },
      { name: 'count', kind: 'number', formatting: { status: 'available', style: 'percent' } },
      timeArg('onlyTarget', 'hhmm'),
      {
        name: 'mode',
        kind: 'select',
        branches: [
          { selector: 'summary', arguments: [timeArg('at', 'H:mm')] },
          { selector: 'targetOnly', arguments: [timeArg('at', 'KKmm')] },
        ],
      },
    ]);

    expect(run([source], [target]).diagnostics).toEqual([]);
  });

  it('reports cycle swaps between sibling selectors at their exact branch paths', () => {
    const source = obs('meeting', [
      {
        name: 'slot',
        kind: 'select',
        branches: [
          { selector: 'morning', arguments: [timeArg('at', 'HHmm')] },
          { selector: 'evening', arguments: [timeArg('at', 'hhmm')] },
        ],
      },
    ]);
    const target = obs('meeting', [
      {
        name: 'slot',
        kind: 'select',
        branches: [
          { selector: 'evening', arguments: [timeArg('at', 'HHmm')] },
          { selector: 'morning', arguments: [timeArg('at', 'hhmm')] },
        ],
      },
    ]);

    expect(run([source], [target]).diagnostics).toEqual([
      {
        code: 'hour-cycle-changed',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'at',
        path: ['slot', 'evening'],
        sourceHourCycle: 'h12',
        targetHourCycle: 'h23',
        sourceSkeleton: 'hhmm',
        targetSkeleton: 'HHmm',
      },
      {
        code: 'hour-cycle-changed',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'at',
        path: ['slot', 'morning'],
        sourceHourCycle: 'h23',
        targetHourCycle: 'h12',
        sourceSkeleton: 'HHmm',
        targetSkeleton: 'hhmm',
      },
    ]);
  });

  it('matches repeated arguments by cycle ignoring order and flags unmatched cycle changes', () => {
    const reordered = run(
      [obs('meeting', [timeArg('at', 'HHmm'), timeArg('at', 'hhmm')])],
      [obs('meeting', [timeArg('at', 'h:mm'), timeArg('at', 'H:mm')])],
    );
    expect(reordered.diagnostics).toEqual([]);

    const changed = run(
      [obs('meeting', [timeArg('at', 'HHmm'), timeArg('at', 'hhmm')])],
      [obs('meeting', [timeArg('at', 'h:mm'), timeArg('at', 'h:mm')])],
    );
    expect(changed.diagnostics).toEqual([
      {
        code: 'hour-cycle-changed',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'at',
        path: [],
        sourceHourCycle: 'h23',
        targetHourCycle: 'h12',
        sourceSkeleton: 'HHmm',
        targetSkeleton: 'h:mm',
      },
    ]);
  });

  it('treats locale-preferred symbols, contradictory symbols, and unavailable metadata as unresolved', () => {
    const cases: ReadonlyArray<[IcuHourCycleArgument, IcuHourCycleArgument, string]> = [
      [timeArg('at', 'jmm'), timeArg('at', 'HHmm'), 'source-locale-preferred-hour-symbol'],
      [timeArg('at', 'HHmm'), timeArg('at', 'Jmm'), 'target-locale-preferred-hour-symbol'],
      [timeArg('at', 'HHmm'), timeArg('at', 'Cmm'), 'target-locale-preferred-hour-symbol'],
      [timeArg('at', 'Hhmm'), timeArg('at', 'HHmm'), 'source-contradictory-hour-symbols'],
      [timeArg('at', 'HHmm'), timeArg('at', 'Hjmm'), 'target-contradictory-hour-symbols'],
      [timeArg('at', 'HHmm'), timeArg('at', 'kKmm'), 'target-contradictory-hour-symbols'],
      [
        {
          name: 'at',
          kind: 'time',
          formatting: { status: 'unavailable', reason: 'parser-omitted-skeleton' },
        },
        timeArg('at', 'HHmm'),
        'source-format-metadata-unavailable',
      ],
      [
        timeArg('at', 'HHmm'),
        { name: 'at', kind: 'time', formatting: { status: 'available', style: 'short' } },
        'target-style-only-formatting',
      ],
      [timeArg('at', 'HHmm'), { name: 'at', kind: 'time' }, 'target-default-formatting'],
      [timeArg('at', 'HHmm'), timeArg('at', 'mmss'), 'target-missing-hour-symbol'],
    ];

    for (const [sourceArg, targetArg, expectedReason] of cases) {
      const result = run([obs('meeting', [sourceArg])], [obs('meeting', [targetArg])]);
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0]?.code).toBe('hour-cycle-unresolved');
      expect(result.diagnostics[0]?.reason).toBe(expectedReason);
      expect(result.diagnostics[0]?.argument).toBe('at');
    }
  });

  it('treats malformed skeletons as unresolved and skips quoted literal letters', () => {
    const malformed = ["'H mm", 'H{mm}', '::', '   ', 'H;mm'];
    for (const skeleton of malformed) {
      const result = run(
        [obs('meeting', [timeArg('at', 'HHmm')])],
        [obs('meeting', [timeArg('at', skeleton)])],
      );
      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0]?.code).toBe('hour-cycle-unresolved');
      expect(result.diagnostics[0]?.reason).toBe('target-malformed-skeleton');
    }

    const quotedLiteralOnly = run(
      [obs('meeting', [timeArg('at', "mm 'H'")])],
      [obs('meeting', [timeArg('at', "mm 'h'")])],
    );
    expect(quotedLiteralOnly.diagnostics).toEqual([]);
  });

  it('reports syntax-unavailable, unsupported-syntax, and missing messages', () => {
    const unavailable = run(
      [obs('meeting', [timeArg('at', 'HHmm')])],
      [{ id: 'meeting', location: loc(2), status: 'unavailable', reason: 'parse-error' }],
    );
    expect(unavailable.diagnostics).toEqual([
      {
        code: 'syntax-unavailable',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        reason: 'parse-error',
      },
    ]);

    const unsupported = run(
      [obs('meeting', [timeArg('at', 'HHmm')])],
      [{ id: 'meeting', location: loc(3), status: 'unsupported', reason: 'custom-icu' }],
    );
    expect(unsupported.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(3),
        reason: 'custom-icu',
      },
    ]);

    const missing = run([obs('meeting', [timeArg('at', 'HHmm')])], []);
    expect(missing.diagnostics).toEqual([
      {
        code: 'missing-message',
        messageId: 'meeting',
        sourceLocation: loc(1),
      },
    ]);
  });

  it('rejects duplicate ids, malformed input, and nesting beyond bounds', () => {
    expect(() => run([obs('meeting', []), obs('meeting', [])], [obs('meeting', [])])).toThrow(
      'duplicate message id',
    );

    let nested: IcuHourCycleArgument[] = [timeArg('at', 'HHmm')];
    for (let i = 0; i <= ICU_HOUR_CYCLE_PRESERVATION_LIMITS.maxNestingDepth; i++) {
      nested = [
        { name: `b${i}`, kind: 'select', branches: [{ selector: 'a', arguments: nested }] },
      ];
    }
    expect(() => run([obs('meeting', nested)], [obs('meeting', nested)])).toThrow('resource limit');

    expect(() =>
      compareIcuHourCyclePreservation({
        targetLocale: ' ',
        source: [],
        target: [],
        requiredMessageIds: [],
        sourceComplete: true,
        targetComplete: true,
      }),
    ).toThrow('invalid input');
  });
});
