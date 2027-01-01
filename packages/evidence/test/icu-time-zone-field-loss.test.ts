import { describe, expect, it } from 'vitest';
import {
  compareIcuTimeZoneFieldLoss,
  type IcuTimeZoneFieldLossArgument,
  type IcuTimeZoneFieldLossObservation,
} from '../src/icu-time-zone-field-loss.js';

const loc = (line: number, file = 'messages.json') => ({ file, line, column: 2 });
const obs = (
  id: string,
  args: readonly IcuTimeZoneFieldLossArgument[],
  line = 1,
  file = 'messages.json',
): IcuTimeZoneFieldLossObservation => ({
  id,
  location: loc(line, file),
  status: 'parsed',
  arguments: args,
});
const run = (
  source: readonly IcuTimeZoneFieldLossObservation[],
  target: readonly IcuTimeZoneFieldLossObservation[],
  options: {
    requiredMessageIds?: readonly string[];
    sourceComplete?: boolean;
    targetComplete?: boolean;
    targetLocale?: string;
  } = {},
) =>
  compareIcuTimeZoneFieldLoss({
    targetLocale: options.targetLocale ?? 'fr-FR',
    source,
    target,
    requiredMessageIds: options.requiredMessageIds ?? ['meeting'],
    sourceComplete: options.sourceComplete ?? true,
    targetComplete: options.targetComplete ?? true,
  });

describe('ICU time-zone field loss', () => {
  it('detects loss of all explicit time-zone fields and preserves source/target locations', () => {
    const result = run(
      [
        obs(
          'meeting',
          [
            {
              name: 'startsAt',
              kind: 'time',
              formatting: { status: 'available', skeleton: '::h:mm a z' },
            },
          ],
          10,
          'en/messages.json',
        ),
      ],
      [
        obs(
          'meeting',
          [
            {
              name: 'startsAt',
              kind: 'time',
              formatting: { status: 'available', skeleton: 'HH:mm' },
            },
          ],
          24,
          'fr/messages.json',
        ),
      ],
    );

    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.validatorVersion).toBe('1.0.0');
    expect(result.diagnostics).toEqual([
      {
        code: 'time-zone-field-lost',
        messageId: 'meeting',
        sourceLocation: loc(10, 'en/messages.json'),
        targetLocation: loc(24, 'fr/messages.json'),
        argument: 'startsAt',
        path: [],
        sourceZoneFamily: 'named',
        targetZoneFamily: 'none',
        sourceZoneFields: ['z'],
        targetZoneFields: [],
        sourceSkeleton: 'h:mm a z',
        targetSkeleton: 'HH:mm',
        sourceDefault: false,
        targetDefault: false,
      },
    ]);
  });

  it('separately describes switches between named zones and numeric offsets', () => {
    const namedToOffset = run(
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'h:mm a z' },
          },
        ]),
      ],
      [
        obs(
          'meeting',
          [
            {
              name: 'startsAt',
              kind: 'time',
              formatting: { status: 'available', skeleton: 'HH:mm OOOO' },
            },
          ],
          5,
        ),
      ],
    );
    expect(namedToOffset.diagnostics).toEqual([
      {
        code: 'time-zone-field-family-changed',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(5),
        argument: 'startsAt',
        path: [],
        sourceZoneFamily: 'named',
        targetZoneFamily: 'offset',
        sourceZoneFields: ['z'],
        targetZoneFields: ['OOOO'],
        sourceSkeleton: 'h:mm a z',
        targetSkeleton: 'HH:mm OOOO',
        sourceDefault: false,
        targetDefault: false,
      },
    ]);

    const offsetToNamed = run(
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'HH:mm XXX' },
          },
        ]),
      ],
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'HH:mm vvvv' },
          },
        ]),
      ],
    );
    expect(offsetToNamed.diagnostics).toEqual([
      {
        code: 'time-zone-field-family-changed',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'startsAt',
        path: [],
        sourceZoneFamily: 'offset',
        targetZoneFamily: 'named',
        sourceZoneFields: ['XXX'],
        targetZoneFields: ['vvvv'],
        sourceSkeleton: 'HH:mm XXX',
        targetSkeleton: 'HH:mm vvvv',
        sourceDefault: false,
        targetDefault: false,
      },
    ]);
  });

  it('ignores locale-specific field ordering, repeated field widths, and unchanged zone families', () => {
    const result = run(
      [
        obs('meeting', [
          {
            name: 'named',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'h:mm a z' },
          },
          {
            name: 'namedFamily',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'HH:mm v' },
          },
          {
            name: 'offset',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'HH:mm O' },
          },
          {
            name: 'offsetFamily',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'HH:mm x' },
          },
        ]),
      ],
      [
        obs('meeting', [
          {
            name: 'offsetFamily',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'XXXX HH:mm' },
          },
          {
            name: 'offset',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'OOOO HH:mm' },
          },
          {
            name: 'namedFamily',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'VVVV HH:mm' },
          },
          {
            name: 'named',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'zzzz HH:mm' },
          },
        ]),
      ],
    );
    expect(result.diagnostics).toEqual([]);
  });

  it('treats quoted literals as text rather than time-zone fields', () => {
    const sourceLost = run(
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'HH:mm z' },
          },
        ]),
      ],
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: "HH:mm 'z' 'UTC'" },
          },
        ]),
      ],
    );
    expect(sourceLost.diagnostics).toEqual([
      {
        code: 'time-zone-field-lost',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'startsAt',
        path: [],
        sourceZoneFamily: 'named',
        targetZoneFamily: 'none',
        sourceZoneFields: ['z'],
        targetZoneFields: [],
        sourceSkeleton: 'HH:mm z',
        targetSkeleton: "HH:mm 'z' 'UTC'",
        sourceDefault: false,
        targetDefault: false,
      },
    ]);

    const literalOnlySource = run(
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: "HH:mm 'z'" },
          },
        ]),
      ],
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'HH:mm' },
          },
        ]),
      ],
    );
    expect(literalOnlySource.diagnostics).toEqual([]);

    const escapedQuoteBeforeZone = run(
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: "HH 'h' '' mm z" },
          },
        ]),
      ],
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: "HH 'h' '' mm z" },
          },
        ]),
      ],
    );
    expect(escapedQuoteBeforeZone.diagnostics).toEqual([]);
  });

  it('compares nested branches independently and keeps exact branch paths', () => {
    const source = obs('meeting', [
      {
        name: 'mode',
        kind: 'select',
        branches: [
          {
            selector: 'live',
            arguments: [
              {
                name: 'count',
                kind: 'plural',
                branches: [
                  {
                    selector: 'one',
                    arguments: [
                      {
                        name: 'startsAt',
                        kind: 'time',
                        formatting: { status: 'available', skeleton: 'h:mm a z' },
                      },
                    ],
                  },
                  {
                    selector: 'other',
                    arguments: [
                      {
                        name: 'startsAt',
                        kind: 'time',
                        formatting: { status: 'available', skeleton: 'h:mm a O' },
                      },
                    ],
                  },
                ],
              },
            ],
          },
          {
            selector: 'recorded',
            arguments: [
              {
                name: 'startsAt',
                kind: 'time',
                formatting: { status: 'available', skeleton: 'h:mm a' },
              },
            ],
          },
        ],
      },
    ]);

    const target = obs(
      'meeting',
      [
        {
          name: 'mode',
          kind: 'select',
          branches: [
            {
              selector: 'recorded',
              arguments: [
                {
                  name: 'startsAt',
                  kind: 'time',
                  formatting: { status: 'available', skeleton: 'HH:mm' },
                },
              ],
            },
            {
              selector: 'live',
              arguments: [
                {
                  name: 'count',
                  kind: 'plural',
                  branches: [
                    {
                      selector: 'other',
                      arguments: [
                        {
                          name: 'startsAt',
                          kind: 'time',
                          formatting: { status: 'available', skeleton: 'HH:mm z' },
                        },
                      ],
                    },
                    {
                      selector: 'one',
                      arguments: [
                        {
                          name: 'startsAt',
                          kind: 'time',
                          formatting: { status: 'available', skeleton: 'HH:mm' },
                        },
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      9,
    );

    expect(run([source], [target]).diagnostics).toEqual([
      {
        code: 'time-zone-field-lost',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(9),
        argument: 'startsAt',
        path: ['mode', 'live', 'count', 'one'],
        sourceZoneFamily: 'named',
        targetZoneFamily: 'none',
        sourceZoneFields: ['z'],
        targetZoneFields: [],
        sourceSkeleton: 'h:mm a z',
        targetSkeleton: 'HH:mm',
        sourceDefault: false,
        targetDefault: false,
      },
      {
        code: 'time-zone-field-family-changed',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(9),
        argument: 'startsAt',
        path: ['mode', 'live', 'count', 'other'],
        sourceZoneFamily: 'offset',
        targetZoneFamily: 'named',
        sourceZoneFields: ['O'],
        targetZoneFields: ['z'],
        sourceSkeleton: 'h:mm a O',
        targetSkeleton: 'HH:mm z',
        sourceDefault: false,
        targetDefault: false,
      },
    ]);
  });

  it('handles default styles and style-only metadata without inferring locale zone expansion', () => {
    const defaultToDefault = run(
      [obs('meeting', [{ name: 'startsAt', kind: 'time' }])],
      [obs('meeting', [{ name: 'startsAt', kind: 'time' }])],
    );
    expect(defaultToDefault.diagnostics).toEqual([]);

    const skeletonToDefault = run(
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'h:mm a z' },
          },
        ]),
      ],
      [obs('meeting', [{ name: 'startsAt', kind: 'time' }])],
    );
    expect(skeletonToDefault.diagnostics).toEqual([
      {
        code: 'time-zone-field-lost',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'startsAt',
        path: [],
        sourceZoneFamily: 'named',
        targetZoneFamily: 'none',
        sourceZoneFields: ['z'],
        sourceSkeleton: 'h:mm a z',
        sourceDefault: false,
        targetDefault: true,
      },
    ]);

    const skeletonToNamedStyle = run(
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'h:mm a z' },
          },
        ]),
      ],
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', style: 'long' },
          },
        ]),
      ],
    );
    expect(skeletonToNamedStyle.diagnostics).toEqual([
      {
        code: 'format-metadata-unavailable',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'startsAt',
        path: [],
        sourceZoneFamily: 'named',
        sourceZoneFields: ['z'],
        sourceSkeleton: 'h:mm a z',
        targetStyle: 'long',
        sourceDefault: false,
        targetDefault: false,
        reason: 'target-skeleton-unavailable',
      },
    ]);
  });

  it('reports unavailable parser metadata, unsupported syntax, unterminated quotes, and incomplete inventories as inconclusive', () => {
    const unavailable = run(
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'unavailable', reason: 'parser-omitted-skeleton' },
          },
        ]),
      ],
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'HH:mm' },
          },
        ]),
      ],
    );
    expect(unavailable.diagnostics).toEqual([
      {
        code: 'format-metadata-unavailable',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'startsAt',
        path: [],
        reason: 'source-format-metadata-unavailable',
      },
    ]);

    const unterminated = run(
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: "HH:mm 'z" },
          },
        ]),
      ],
      [
        obs('meeting', [
          {
            name: 'startsAt',
            kind: 'time',
            formatting: { status: 'available', skeleton: 'HH:mm z' },
          },
        ]),
      ],
    );
    expect(unterminated.diagnostics).toEqual([
      {
        code: 'format-metadata-unavailable',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        argument: 'startsAt',
        path: [],
        reason: 'source-skeleton-unterminated-quote',
      },
    ]);

    const unsupported = run(
      [obs('meeting', [{ name: 'startsAt', kind: 'time' }])],
      [{ id: 'meeting', location: loc(3), status: 'unsupported', reason: 'custom-icu-syntax' }],
    );
    expect(unsupported.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        messageId: 'meeting',
        sourceLocation: loc(1),
        targetLocation: loc(3),
        reason: 'custom-icu-syntax',
      },
    ]);

    const incomplete = run([obs('meeting', [{ name: 'startsAt', kind: 'time' }])], [], {
      targetComplete: false,
    });
    expect(incomplete.diagnostics).toEqual([
      {
        code: 'unknown-message',
        messageId: 'meeting',
        sourceLocation: loc(1),
      },
    ]);
  });

  it('rejects duplicate message IDs and enforces resource limits', () => {
    expect(() => run([obs('meeting', []), obs('meeting', [])], [obs('meeting', [])])).toThrow(
      'duplicate message id',
    );

    expect(() =>
      compareIcuTimeZoneFieldLoss({
        targetLocale: 'fr-FR',
        source: [obs('meeting', [{ name: 'startsAt', kind: 'time' }])],
        target: [obs('meeting', [{ name: 'startsAt', kind: 'time' }])],
        requiredMessageIds: Array.from({ length: 5001 }, (_, index) => `m-${index}`),
        sourceComplete: true,
        targetComplete: true,
      }),
    ).toThrow('resource limit');
  });

  it('produces deterministic diagnostics regardless of input ordering', () => {
    const a = obs('alpha', [
      {
        name: 't',
        kind: 'time',
        formatting: { status: 'available', skeleton: 'HH:mm z' },
      },
    ]);
    const b = obs('beta', [
      {
        name: 't',
        kind: 'time',
        formatting: { status: 'available', skeleton: 'HH:mm O' },
      },
    ]);
    const ta = obs('alpha', [
      {
        name: 't',
        kind: 'time',
        formatting: { status: 'available', skeleton: 'HH:mm' },
      },
    ]);
    const tb = obs('beta', [
      {
        name: 't',
        kind: 'time',
        formatting: { status: 'available', skeleton: 'HH:mm z' },
      },
    ]);

    const first = run([b, a], [tb, ta], { requiredMessageIds: ['beta', 'alpha'] });
    const second = run([a, b], [ta, tb], { requiredMessageIds: ['alpha', 'beta'] });
    expect(first).toEqual(second);
    expect(first.diagnostics.map((d) => d.messageId)).toEqual(['alpha', 'beta']);
  });
});
