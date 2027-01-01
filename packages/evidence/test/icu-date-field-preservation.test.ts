import { describe, expect, it } from 'vitest';
import {
  ICU_DATE_FIELD_PRESERVATION_LIMITS,
  ICU_DATE_FIELD_PRESERVATION_VERSION,
  compareIcuDateFieldPreservation,
} from '../src/icu-date-field-preservation.js';
import type {
  IcuFormatStyleArgument,
  IcuFormatStyleObservation,
} from '../src/icu-format-style-parity.js';

const loc = (line: number) => ({ file: 'messages.json', line, column: 2 });

const obs = (
  id: string,
  args: readonly IcuFormatStyleArgument[],
  line = 1,
): IcuFormatStyleObservation => ({
  id,
  location: loc(line),
  status: 'parsed',
  arguments: args,
});

const run = (
  source: readonly IcuFormatStyleObservation[],
  target: readonly IcuFormatStyleObservation[],
  overrides: {
    readonly requiredMessageIds?: readonly string[];
    readonly sourceComplete?: boolean;
    readonly targetComplete?: boolean;
    readonly targetLocale?: string;
  } = {},
) =>
  compareIcuDateFieldPreservation({
    targetLocale: overrides.targetLocale ?? 'fr-FR',
    source,
    target,
    requiredMessageIds: overrides.requiredMessageIds ?? ['event'],
    sourceComplete: overrides.sourceComplete ?? true,
    targetComplete: overrides.targetComplete ?? true,
  });

const dateSkeleton = (name: string, skeleton: string): IcuFormatStyleArgument => ({
  name,
  kind: 'date',
  formatting: { status: 'available', skeleton },
});

const timeSkeleton = (name: string, skeleton: string): IcuFormatStyleArgument => ({
  name,
  kind: 'time',
  formatting: { status: 'available', skeleton },
});

describe('ICU date field preservation', () => {
  it('ignores reordered fields and equivalent field widths within the supported subset', () => {
    const result = run(
      [obs('event', [dateSkeleton('when', '::yyyyMMMdHHmmss')])],
      [obs('event', [dateSkeleton('when', 'd LLLL y ss mm H')], 4)],
    );

    expect(result.validatorVersion).toBe(ICU_DATE_FIELD_PRESERVATION_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('normalizes weekday, quarter, era, day period, fractional second, and time zone aliases', () => {
    const result = run(
      [obs('event', [dateSkeleton('when', 'G y Q M d E a h m s S z')])],
      [obs('event', [dateSkeleton('when', 'GGGGG yyyy qqqq LLL dd cccccc aaaaa HH mm ss SSS X')])],
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('detects missing year, day, and time components with normalized field sets', () => {
    const result = run(
      [obs('event', [dateSkeleton('createdAt', 'yyyyMMMd'), timeSkeleton('startsAt', 'HHmmss')])],
      [obs('event', [dateSkeleton('createdAt', 'MMM'), timeSkeleton('startsAt', 'HHmm')], 5)],
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'date-field-lost',
        messageId: 'event',
        sourceLocation: loc(1),
        targetLocation: loc(5),
        argument: 'createdAt',
        argumentKind: 'date',
        path: [],
        sourceSkeleton: 'yyyyMMMd',
        targetSkeleton: 'MMM',
        sourceFields: ['year', 'month', 'day'],
        targetFields: ['month'],
        missingFields: ['year', 'day'],
      },
      {
        code: 'date-field-lost',
        messageId: 'event',
        sourceLocation: loc(1),
        targetLocation: loc(5),
        argument: 'startsAt',
        argumentKind: 'time',
        path: [],
        sourceSkeleton: 'HHmmss',
        targetSkeleton: 'HHmm',
        sourceFields: ['hour', 'minute', 'second'],
        targetFields: ['hour', 'minute'],
        missingFields: ['second'],
      },
    ]);
  });

  it('does not flag presentation additions that retain all source semantic fields', () => {
    const result = run(
      [obs('event', [dateSkeleton('when', 'yMMMd')])],
      [obs('event', [dateSkeleton('when', 'EEE d MMMM yyyy HHmm')])],
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([]);
  });

  it('compares repeated arguments at the same branch path without order sensitivity', () => {
    const reordered = run(
      [obs('event', [dateSkeleton('when', 'yMMMd'), dateSkeleton('when', 'HHmm')])],
      [obs('event', [dateSkeleton('when', 'H m'), dateSkeleton('when', 'd LLL yyyy')])],
    );
    expect(reordered.status).toBe('checked');
    expect(reordered.diagnostics).toEqual([]);

    const lost = run(
      [obs('event', [dateSkeleton('when', 'yMMMd'), dateSkeleton('when', 'yMMMd')])],
      [obs('event', [dateSkeleton('when', 'd MMM yyyy'), dateSkeleton('when', 'MMM d')])],
    );
    expect(lost.status).toBe('checked');
    expect(lost.diagnostics).toEqual([
      {
        code: 'date-field-lost',
        messageId: 'event',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'when',
        argumentKind: 'date',
        path: [],
        sourceSkeleton: 'yMMMd',
        targetSkeleton: 'MMM d',
        sourceFields: ['year', 'month', 'day'],
        targetFields: ['month', 'day'],
        missingFields: ['year'],
      },
    ]);
  });

  it('reports a missing field in only one branch at the exact branch path', () => {
    const result = run(
      [
        obs('event', [
          {
            name: 'mode',
            kind: 'select',
            branches: [
              { selector: 'full', arguments: [dateSkeleton('when', 'yMMMd')] },
              { selector: 'compact', arguments: [dateSkeleton('when', 'yMMMd')] },
            ],
          },
        ]),
      ],
      [
        obs('event', [
          {
            name: 'mode',
            kind: 'select',
            branches: [
              { selector: 'compact', arguments: [dateSkeleton('when', 'MMMd')] },
              { selector: 'full', arguments: [dateSkeleton('when', 'd MMM yyyy')] },
            ],
          },
        ]),
      ],
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'date-field-lost',
        messageId: 'event',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'when',
        argumentKind: 'date',
        path: ['mode', 'compact'],
        sourceSkeleton: 'yMMMd',
        targetSkeleton: 'MMMd',
        sourceFields: ['year', 'month', 'day'],
        targetFields: ['month', 'day'],
        missingFields: ['year'],
      },
    ]);
  });

  it('does not allow a different argument gaining the missing field to mask the loss', () => {
    const result = run(
      [obs('event', [dateSkeleton('start', 'yMMMd'), dateSkeleton('end', 'MMMd')])],
      [obs('event', [dateSkeleton('start', 'MMMd'), dateSkeleton('end', 'yMMMd')])],
    );

    expect(result.status).toBe('checked');
    expect(result.diagnostics).toEqual([
      {
        code: 'date-field-lost',
        messageId: 'event',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'start',
        argumentKind: 'date',
        path: [],
        sourceSkeleton: 'yMMMd',
        targetSkeleton: 'MMMd',
        sourceFields: ['year', 'month', 'day'],
        targetFields: ['month', 'day'],
        missingFields: ['year'],
      },
    ]);
  });

  it('treats named styles and omitted default formatting as uncertain without assuming locale defaults', () => {
    const namedStyle = run(
      [
        obs('event', [
          {
            name: 'when',
            kind: 'date',
            formatting: { status: 'available', style: 'short' },
          },
        ]),
      ],
      [
        obs('event', [
          {
            name: 'when',
            kind: 'date',
            formatting: { status: 'available', style: 'short' },
          },
        ]),
      ],
    );
    expect(namedStyle.status).toBe('inconclusive');
    expect(namedStyle.diagnostics).toEqual([
      {
        code: 'date-style-uncertain',
        messageId: 'event',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'when',
        argumentKind: 'date',
        path: [],
        sourceStyle: 'short',
        reason: 'source-named-style-uncertain',
      },
      {
        code: 'date-style-uncertain',
        messageId: 'event',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'when',
        argumentKind: 'date',
        path: [],
        targetStyle: 'short',
        reason: 'target-named-style-uncertain',
      },
    ]);

    const defaultFormatting = run(
      [obs('event', [{ name: 'when', kind: 'date' }])],
      [obs('event', [dateSkeleton('when', 'yMMMd')])],
    );
    expect(defaultFormatting.status).toBe('inconclusive');
    expect(defaultFormatting.diagnostics).toEqual([
      {
        code: 'date-style-uncertain',
        messageId: 'event',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'when',
        argumentKind: 'date',
        path: [],
        reason: 'source-default-format-uncertain',
      },
    ]);
  });

  it('treats unsupported skeleton fields, duplicate fields, and punctuation as uncertain', () => {
    const unsupportedLetter = run(
      [obs('event', [dateSkeleton('when', 'yMMMd')])],
      [obs('event', [dateSkeleton('when', 'yMMMd j')])],
    );
    expect(unsupportedLetter.status).toBe('inconclusive');
    expect(unsupportedLetter.diagnostics).toEqual([
      {
        code: 'unsupported-skeleton-field',
        messageId: 'event',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'when',
        argumentKind: 'date',
        path: [],
        targetSkeleton: 'yMMMd j',
        reason: 'target-unsupported-skeleton-field:j',
      },
    ]);

    const invalidWidth = run(
      [obs('event', [dateSkeleton('when', 'yyyyy')])],
      [obs('event', [dateSkeleton('when', 'y')])],
    );
    expect(invalidWidth.status).toBe('inconclusive');
    expect(invalidWidth.diagnostics[0]?.code).toBe('unsupported-skeleton-field');
    expect(invalidWidth.diagnostics[0]?.reason).toBe('source-unsupported-skeleton-width:y');

    const duplicateField = run(
      [obs('event', [dateSkeleton('when', 'yMMy')])],
      [obs('event', [dateSkeleton('when', 'yMM')])],
    );
    expect(duplicateField.status).toBe('inconclusive');
    expect(duplicateField.diagnostics[0]?.reason).toBe('source-duplicate-skeleton-field:year');
  });

  it('reports unavailable parser metadata and whole-message inconclusive statuses', () => {
    const metadataUnavailable = run(
      [
        obs('event', [
          {
            name: 'when',
            kind: 'date',
            formatting: { status: 'unavailable', reason: 'parser-omitted-skeleton' },
          },
        ]),
      ],
      [obs('event', [dateSkeleton('when', 'yMMMd')])],
    );
    expect(metadataUnavailable.status).toBe('inconclusive');
    expect(metadataUnavailable.diagnostics).toEqual([
      {
        code: 'format-metadata-unavailable',
        messageId: 'event',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'when',
        argumentKind: 'date',
        path: [],
        reason: 'source-format-metadata-unavailable',
      },
    ]);

    const syntaxUnavailable = run(
      [obs('event', [dateSkeleton('when', 'yMMMd')])],
      [{ id: 'event', location: loc(2), status: 'unavailable', reason: 'parse-error' }],
    );
    expect(syntaxUnavailable.status).toBe('inconclusive');
    expect(syntaxUnavailable.diagnostics).toEqual([
      {
        code: 'syntax-unavailable',
        messageId: 'event',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        reason: 'parse-error',
      },
    ]);
  });

  it('rejects duplicate IDs, malformed shapes, and inputs exceeding limits', () => {
    expect(() => run([obs('event', []), obs('event', [])], [obs('event', [])])).toThrow(
      'duplicate message id',
    );

    expect(() =>
      run(
        [
          obs('event', [
            dateSkeleton(
              'when',
              'a'.repeat(ICU_DATE_FIELD_PRESERVATION_LIMITS.maxSelectorLength + 1),
            ),
          ]),
        ],
        [obs('event', [dateSkeleton('when', 'yMMMd')])],
      ),
    ).toThrow('resource limit');
  });

  it('ignores non-date/time arguments and produces deterministic ordering', () => {
    const source = [
      obs('event', [
        {
          name: 'amount',
          kind: 'number',
          formatting: { status: 'available', style: 'currency' },
        },
        dateSkeleton('zDate', 'yMMMd'),
        dateSkeleton('aDate', 'yMMMd'),
      ]),
    ];
    const target = [
      obs('event', [
        dateSkeleton('aDate', 'MMMd'),
        dateSkeleton('zDate', 'MMMd'),
        {
          name: 'amount',
          kind: 'number',
          formatting: { status: 'available', style: 'decimal' },
        },
      ]),
    ];
    const result = run(source, target);
    expect(result.status).toBe('checked');
    expect(result.diagnostics.map((d) => d.argument)).toEqual(['aDate', 'zDate']);
  });
});
