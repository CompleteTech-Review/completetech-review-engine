import { describe, expect, it } from 'vitest';
import {
  ICU_MEASURE_UNIT_PARITY_LIMITS,
  ICU_MEASURE_UNIT_PARITY_VERSION,
  compareIcuMeasureUnitParity,
  type IcuMeasureUnitArgument,
  type IcuMeasureUnitObservation,
} from '../src/icu-measure-unit-parity.js';

const loc = (line: number, file = 'messages.json') => ({ file, line, column: 1 });

const obs = (
  id: string,
  args: readonly IcuMeasureUnitArgument[],
  line = 1,
  file = 'messages.json',
): IcuMeasureUnitObservation => ({
  id,
  location: loc(line, file),
  status: 'parsed',
  arguments: args,
});

const num = (name: string, skeleton?: string): IcuMeasureUnitArgument => ({
  name,
  kind: 'number',
  ...(skeleton !== undefined ? { formatting: { status: 'available', skeleton } } : {}),
});

const run = (
  source: readonly IcuMeasureUnitObservation[],
  target: readonly IcuMeasureUnitObservation[],
  overrides?: Partial<{
    targetLocale: string;
    requiredMessageIds: readonly string[];
    sourceComplete: boolean;
    targetComplete: boolean;
  }>,
) =>
  compareIcuMeasureUnitParity({
    targetLocale: overrides?.targetLocale ?? 'fr-FR',
    source,
    target,
    requiredMessageIds: overrides?.requiredMessageIds ?? source.map((item) => item.id),
    sourceComplete: overrides?.sourceComplete ?? true,
    targetComplete: overrides?.targetComplete ?? true,
  });

describe('ICU measure unit parity', () => {
  it('returns static_tool evidence metadata and ignores width, precision, and reordered tokens', () => {
    const result = run(
      [
        obs('speed', [
          num(
            'rate',
            ':: measure-unit/length-kilometer per-measure-unit/duration-hour unit-width-short .00 group-off',
          ),
        ]),
      ],
      [
        obs(
          'speed',
          [
            num(
              'rate',
              '.0# unit-width-full-name per-measure-unit/duration-hour measure-unit/length-kilometer rounding-mode-half-up sign-auto',
            ),
          ],
          5,
        ),
      ],
    );

    expect(result).toEqual({
      targetLocale: 'fr-FR',
      validatorVersion: ICU_MEASURE_UNIT_PARITY_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [],
    });
  });

  it('distinguishes denominator changes, removed units, added units, dimension changes, and same-dimension changes', () => {
    const source = [
      obs('denom', [num('v', 'measure-unit/length-kilometer per-measure-unit/duration-hour')]),
      obs('denom_drop', [num('v', 'measure-unit/length-kilometer per-measure-unit/duration-hour')]),
      obs('removed', [num('v', 'measure-unit/mass-kilogram')]),
      obs('added', [num('v', '.00')]),
      obs('dimension', [num('v', 'measure-unit/length-kilometer')]),
      obs('same_dim', [num('v', 'measure-unit/length-kilometer')]),
    ];
    const target = [
      obs('denom', [num('v', 'measure-unit/length-kilometer per-measure-unit/duration-second')], 2),
      obs('denom_drop', [num('v', 'measure-unit/length-kilometer')], 2),
      obs('removed', [num('v', '.00 unit-width-short')], 2),
      obs('added', [num('v', 'measure-unit/mass-kilogram')], 2),
      obs('dimension', [num('v', 'measure-unit/mass-kilogram')], 2),
      obs('same_dim', [num('v', 'measure-unit/length-mile')], 2),
    ];

    const result = run(source, target);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.diagnostics).toEqual([
      {
        code: 'unit-added',
        messageId: 'added',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        argument: 'v',
        path: [],
        targetUnit: 'mass-kilogram',
      },
      {
        code: 'denominator-unit-changed',
        messageId: 'denom',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        argument: 'v',
        path: [],
        sourceUnit: 'length-kilometer',
        targetUnit: 'length-kilometer',
        sourcePerUnit: 'duration-hour',
        targetPerUnit: 'duration-second',
      },
      {
        code: 'denominator-unit-changed',
        messageId: 'denom_drop',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        argument: 'v',
        path: [],
        sourceUnit: 'length-kilometer',
        targetUnit: 'length-kilometer',
        sourcePerUnit: 'duration-hour',
      },
      {
        code: 'unit-dimension-changed',
        messageId: 'dimension',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        argument: 'v',
        path: [],
        sourceUnit: 'length-kilometer',
        targetUnit: 'mass-kilogram',
      },
      {
        code: 'unit-removed',
        messageId: 'removed',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        argument: 'v',
        path: [],
        sourceUnit: 'mass-kilogram',
      },
      {
        code: 'measure-unit-changed',
        messageId: 'same_dim',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        argument: 'v',
        path: [],
        sourceUnit: 'length-kilometer',
        targetUnit: 'length-mile',
      },
    ]);
  });

  it('ignores quoted literals and never leaks translation text in diagnostics', () => {
    const secretPhrase = 'secret translated sentence should never appear';
    const result = run(
      [obs('distance', [num('d', `measure-unit/length-kilometer '${secretPhrase}'`)])],
      [
        obs(
          'distance',
          [
            num(
              'd',
              `measure-unit/length-kilometer 'measure-unit/mass-kilogram' '${secretPhrase}'`,
            ),
          ],
          3,
        ),
      ],
    );
    expect(result.diagnostics).toEqual([]);
    expect(JSON.stringify(result)).not.toContain(secretPhrase);

    const bad = run(
      [obs('distance', [num('d', `measure-unit/length-kilometer '${secretPhrase}'`)])],
      [
        obs(
          'distance',
          [num('d', `measure-unit/length-mile measure-unit/mass-gram '${secretPhrase}'`)],
          3,
        ),
      ],
    );
    expect(bad.diagnostics).toHaveLength(1);
    expect(bad.diagnostics[0]).toMatchObject({
      code: 'unsupported-compound-skeleton',
      messageId: 'distance',
      argument: 'd',
      path: [],
      reason: 'target-duplicate-measure-unit',
    });
    expect(JSON.stringify(bad)).not.toContain(secretPhrase);
  });

  it('handles translated branch order and nested repeated arguments deterministically', () => {
    const source = obs('shipping', [
      {
        name: 'mode',
        kind: 'select',
        branches: [
          {
            selector: 'air',
            arguments: [
              {
                name: 'count',
                kind: 'plural',
                branches: [
                  {
                    selector: 'one',
                    arguments: [
                      num('val', 'measure-unit/mass-kilogram'),
                      num('val', 'measure-unit/length-meter'),
                    ],
                  },
                  {
                    selector: 'other',
                    arguments: [
                      num('val', 'measure-unit/mass-kilogram'),
                      num('val', 'measure-unit/length-centimeter'),
                    ],
                  },
                ],
              },
            ],
          },
          {
            selector: 'ground',
            arguments: [num('val', 'measure-unit/length-kilometer')],
          },
        ],
      },
    ]);

    const target = obs(
      'shipping',
      [
        {
          name: 'mode',
          kind: 'select',
          branches: [
            {
              selector: 'ground',
              arguments: [num('val', 'measure-unit/length-kilometer unit-width-full-name')],
            },
            {
              selector: 'air',
              arguments: [
                {
                  name: 'count',
                  kind: 'plural',
                  branches: [
                    {
                      selector: 'other',
                      arguments: [
                        num('val', 'measure-unit/length-meter'),
                        num('val', 'measure-unit/mass-kilogram'),
                      ],
                    },
                    {
                      selector: 'one',
                      arguments: [
                        num('val', 'measure-unit/length-meter'),
                        num('val', 'measure-unit/mass-kilogram'),
                      ],
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
      10,
    );

    const result = run([source], [target]);
    expect(result.diagnostics).toEqual([
      {
        code: 'measure-unit-changed',
        messageId: 'shipping',
        sourceLocation: loc(1),
        targetLocation: loc(10),
        argument: 'val',
        path: ['mode', 'air', 'count', 'other'],
        sourceUnit: 'length-centimeter',
        targetUnit: 'length-meter',
      },
    ]);
  });

  it('reports a missing source branch without fabricating unit mismatches inside it', () => {
    const source = obs('summary', [
      {
        name: 'count',
        kind: 'plural',
        branches: [
          { selector: 'one', arguments: [num('weight', 'measure-unit/mass-kilogram')] },
          { selector: 'other', arguments: [num('weight', 'measure-unit/mass-kilogram')] },
        ],
      },
    ]);
    const target = obs(
      'summary',
      [
        {
          name: 'count',
          kind: 'plural',
          branches: [
            { selector: 'one', arguments: [num('weight', 'measure-unit/mass-kilogram')] },
            { selector: 'few', arguments: [num('weight', 'measure-unit/mass-gram')] },
            { selector: 'other', arguments: [num('weight', 'measure-unit/mass-kilogram')] },
          ],
        },
      ],
      6,
    );

    const result = run([source], [target]);
    expect(result.diagnostics).toEqual([
      {
        code: 'missing-source-branch',
        messageId: 'summary',
        sourceLocation: loc(1),
        targetLocation: loc(6),
        path: ['count', 'few'],
        reason: 'source-branch-missing',
      },
    ]);
  });

  it('flags unsupported compound skeletons, mixed units, usage, conflicting tokens, and malformed units', () => {
    const cases: readonly [string, string, string][] = [
      ['mixed', 'measure-unit/length-foot-and-inch', 'target-compound-mixed-unit'],
      [
        'double_per',
        'measure-unit/speed-meter-per-second per-measure-unit/duration-hour',
        'target-compound-double-denominator',
      ],
      [
        'duplicate_per',
        'measure-unit/length-meter per-measure-unit/duration-second per-measure-unit/duration-hour',
        'target-duplicate-per-measure-unit',
      ],
      ['orphan_per', 'per-measure-unit/duration-hour', 'target-orphan-per-measure-unit'],
      ['usage_conflict', 'measure-unit/length-meter usage/road', 'target-conflicting-unit-token'],
      [
        'currency_conflict',
        'measure-unit/length-meter currency/USD',
        'target-conflicting-unit-token',
      ],
      ['percent_conflict', 'measure-unit/length-meter percent', 'target-conflicting-unit-token'],
      ['malformed', 'measure-unit/meter', 'target-malformed-measure-unit'],
      ['unterminated', "measure-unit/length-meter 'unclosed", 'target-unterminated-quote'],
    ];

    for (const [id, skeleton, reason] of cases) {
      const result = run(
        [obs(id, [num('x', 'measure-unit/length-meter')])],
        [obs(id, [num('x', skeleton)], 2)],
      );
      expect(result.diagnostics, id).toEqual([
        {
          code: 'unsupported-compound-skeleton',
          messageId: id,
          sourceLocation: loc(1),
          targetLocation: loc(2),
          argument: 'x',
          path: [],
          reason,
        },
      ]);
    }
  });

  it('reports unavailable metadata, missing messages, unknown messages, and unsupported syntax', () => {
    const result = compareIcuMeasureUnitParity({
      targetLocale: 'de-DE',
      source: [
        obs('meta', [{ name: 'x', kind: 'number', formatting: { status: 'unavailable' } }]),
        obs('missing', [num('x', 'measure-unit/length-meter')]),
        { id: 'unavail', location: loc(1), status: 'unavailable', reason: 'parse-error' },
      ],
      target: [
        obs('meta', [num('x', 'measure-unit/length-meter')], 2),
        obs('missing_src', [num('x', 'measure-unit/length-meter')], 2),
        { id: 'unavail', location: loc(2), status: 'parsed', arguments: [] },
      ],
      requiredMessageIds: ['meta', 'missing', 'missing_src', 'unavail', 'absent'],
      sourceComplete: true,
      targetComplete: true,
    });

    expect(result.diagnostics).toEqual([
      {
        code: 'missing-message',
        messageId: 'absent',
      },
      {
        code: 'format-metadata-unavailable',
        messageId: 'meta',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        argument: 'x',
        path: [],
        reason: 'source-format-metadata-unavailable',
      },
      {
        code: 'missing-message',
        messageId: 'missing',
        sourceLocation: loc(1),
      },
      {
        code: 'missing-source-message',
        messageId: 'missing_src',
        targetLocation: loc(2),
      },
      {
        code: 'syntax-unavailable',
        messageId: 'unavail',
        sourceLocation: loc(1),
        targetLocation: loc(2),
        reason: 'parse-error',
      },
    ]);
  });

  it('enforces incomplete inventory semantics and duplicate branch selectors', () => {
    const incomplete = compareIcuMeasureUnitParity({
      targetLocale: 'es-ES',
      source: [],
      target: [obs('only_target', [num('x', 'measure-unit/length-meter')])],
      requiredMessageIds: ['only_target', 'neither'],
      sourceComplete: false,
      targetComplete: false,
    });
    expect(incomplete.diagnostics.map((d) => d.code)).toEqual([
      'unknown-message',
      'unknown-message',
    ]);

    const dup = run(
      [
        obs('dup', [
          {
            name: 'count',
            kind: 'plural',
            branches: [
              { selector: 'one', arguments: [num('x', 'measure-unit/length-meter')] },
              { selector: 'one', arguments: [num('x', 'measure-unit/length-kilometer')] },
            ],
          },
        ]),
      ],
      [
        obs('dup', [
          {
            name: 'count',
            kind: 'plural',
            branches: [{ selector: 'one', arguments: [num('x', 'measure-unit/length-meter')] }],
          },
        ]),
      ],
    );
    expect(dup.diagnostics).toEqual([
      {
        code: 'unsupported-syntax',
        messageId: 'dup',
        sourceLocation: loc(1),
        targetLocation: loc(1),
        reason: 'duplicate-branch-selector',
      },
    ]);
  });

  it('rejects malformed input and enforces resource limits', () => {
    expect(() =>
      compareIcuMeasureUnitParity({
        targetLocale: ' ',
        source: [],
        target: [],
        requiredMessageIds: [],
        sourceComplete: true,
        targetComplete: true,
      }),
    ).toThrow('invalid input');

    expect(() =>
      compareIcuMeasureUnitParity({
        targetLocale: 'fr-FR',
        source: [obs('a', []), obs('a', [])],
        target: [],
        requiredMessageIds: ['a'],
        sourceComplete: true,
        targetComplete: true,
      }),
    ).toThrow('duplicate message id');

    const tooManyArgs: IcuMeasureUnitArgument[] = Array.from(
      { length: ICU_MEASURE_UNIT_PARITY_LIMITS.maxArgumentsPerNode + 1 },
      (_, i) => num(`a${i}`, 'measure-unit/length-meter'),
    );
    expect(() => run([obs('big', tooManyArgs)], [obs('big', [])])).toThrow('resource limit');
  });
});
