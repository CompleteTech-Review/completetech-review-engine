import { describe, expect, it } from 'vitest';
import {
  THEME_GRADIENT_STOP_ORDER_LIMITS,
  THEME_GRADIENT_STOP_ORDER_VERSION,
  compareThemeGradientStopOrder,
  type ThemeGradientStopOrderInput,
} from '../src/theme-gradient-stop-order.js';

describe('compareThemeGradientStopOrder', () => {
  it('detects newly reversed stop order caused by an alias edit across themes while sparing a healthy sibling theme', () => {
    const input: ThemeGradientStopOrderInput = {
      before: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [
              { key: 'stop.shared.mid', value: 40, unit: '%' },
              { key: 'stop.light.mid', alias: 'stop.shared.mid' },
              { key: 'stop.light.end', value: 60, unit: '%' },
            ],
            gradients: [
              {
                key: 'bg.hero',
                stops: [
                  { key: 'start', value: 0, unit: '%' },
                  { key: 'mid', alias: 'stop.light.mid' },
                  { key: 'end', alias: 'stop.light.end' },
                ],
              },
            ],
          },
          {
            name: 'dark',
            complete: true,
            tokens: [
              { key: 'stop.shared.mid', value: 45, unit: '%' },
              { key: 'stop.dark.end', value: 65, unit: '%' },
            ],
            gradients: [
              {
                key: 'bg.hero',
                stops: [
                  { key: 'start', value: 0, unit: '%' },
                  { key: 'mid', alias: 'stop.shared.mid' },
                  { key: 'end', alias: 'stop.dark.end' },
                ],
              },
            ],
          },
          {
            name: 'high-contrast',
            complete: true,
            tokens: [
              { key: 'stop.hc.mid', value: 45, unit: '%' },
              { key: 'stop.hc.end', value: 80, unit: '%' },
            ],
            gradients: [
              {
                key: 'bg.hero',
                stops: [
                  { key: 'start', value: 0, unit: '%' },
                  { key: 'mid', alias: 'stop.hc.mid' },
                  { key: 'end', alias: 'stop.hc.end' },
                ],
              },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [
              { key: 'stop.shared.mid', value: 75, unit: '%' },
              { key: 'stop.light.mid', alias: 'stop.shared.mid' },
              { key: 'stop.light.end', value: 60, unit: '%' },
            ],
            gradients: [
              {
                key: 'bg.hero',
                stops: [
                  { key: 'start', value: 0, unit: '%' },
                  { key: 'mid', alias: 'stop.light.mid' },
                  { key: 'end', alias: 'stop.light.end' },
                ],
              },
            ],
          },
          {
            name: 'dark',
            complete: true,
            tokens: [
              { key: 'stop.shared.mid', value: 75, unit: '%' },
              { key: 'stop.dark.end', value: 65, unit: '%' },
            ],
            gradients: [
              {
                key: 'bg.hero',
                stops: [
                  { key: 'start', value: 0, unit: '%' },
                  { key: 'mid', alias: 'stop.shared.mid' },
                  { key: 'end', alias: 'stop.dark.end' },
                ],
              },
            ],
          },
          {
            name: 'high-contrast',
            complete: true,
            tokens: [
              { key: 'stop.hc.mid', value: 50, unit: '%' },
              { key: 'stop.hc.end', value: 80, unit: '%' },
            ],
            gradients: [
              {
                key: 'bg.hero',
                stops: [
                  { key: 'start', value: 0, unit: '%' },
                  { key: 'mid', alias: 'stop.hc.mid' },
                  { key: 'end', alias: 'stop.hc.end' },
                ],
              },
            ],
          },
        ],
      },
    };

    const result = compareThemeGradientStopOrder(input);
    expect(result.comparatorVersion).toBe(THEME_GRADIENT_STOP_ORDER_VERSION);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.visualTestingClaimed).toBe(false);
    expect(result.truncated).toBe(false);
    expect(result.unassessed).toEqual([]);
    expect(result.observations).toEqual([
      {
        code: 'gradient-stop-order-reversal',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        theme: 'dark',
        gradientKey: 'bg.hero',
        lowerStopKey: 'mid',
        upperStopKey: 'end',
        affectedAliasSources: ['stop.shared.mid'],
        before: {
          lower: {
            stopKey: 'mid',
            aliasPath: ['stop.shared.mid'],
            terminalKey: 'stop.shared.mid',
            value: 45,
            unit: '%',
          },
          upper: {
            stopKey: 'end',
            aliasPath: ['stop.dark.end'],
            terminalKey: 'stop.dark.end',
            value: 65,
            unit: '%',
          },
          delta: 20,
        },
        after: {
          lower: {
            stopKey: 'mid',
            aliasPath: ['stop.shared.mid'],
            terminalKey: 'stop.shared.mid',
            value: 75,
            unit: '%',
          },
          upper: {
            stopKey: 'end',
            aliasPath: ['stop.dark.end'],
            terminalKey: 'stop.dark.end',
            value: 65,
            unit: '%',
          },
          delta: -10,
        },
      },
      {
        code: 'gradient-stop-order-reversal',
        evidenceLevel: 'static_tool',
        visualTestingClaimed: false,
        theme: 'light',
        gradientKey: 'bg.hero',
        lowerStopKey: 'mid',
        upperStopKey: 'end',
        affectedAliasSources: ['stop.shared.mid'],
        before: {
          lower: {
            stopKey: 'mid',
            aliasPath: ['stop.light.mid', 'stop.shared.mid'],
            terminalKey: 'stop.shared.mid',
            value: 40,
            unit: '%',
          },
          upper: {
            stopKey: 'end',
            aliasPath: ['stop.light.end'],
            terminalKey: 'stop.light.end',
            value: 60,
            unit: '%',
          },
          delta: 20,
        },
        after: {
          lower: {
            stopKey: 'mid',
            aliasPath: ['stop.light.mid', 'stop.shared.mid'],
            terminalKey: 'stop.shared.mid',
            value: 75,
            unit: '%',
          },
          upper: {
            stopKey: 'end',
            aliasPath: ['stop.light.end'],
            terminalKey: 'stop.light.end',
            value: 60,
            unit: '%',
          },
          delta: -15,
        },
      },
    ]);
  });

  it('preserves equal offsets used for hard transitions and only flags reversals from equal offsets', () => {
    const result = compareThemeGradientStopOrder({
      before: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [],
            gradients: [
              {
                key: 'bg.stripe',
                stops: [
                  { key: 'a', value: 0, unit: '%' },
                  { key: 'b', value: 50, unit: '%' },
                  { key: 'c', value: 50, unit: '%' },
                  { key: 'd', value: 100, unit: '%' },
                ],
              },
              {
                key: 'bg.split',
                stops: [
                  { key: 'a', value: 0, unit: '%' },
                  { key: 'b', value: 40, unit: '%' },
                  { key: 'c', value: 60, unit: '%' },
                ],
              },
              {
                key: 'bg.flip',
                stops: [
                  { key: 'a', value: 50, unit: '%' },
                  { key: 'b', value: 50, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [],
            gradients: [
              {
                key: 'bg.stripe',
                stops: [
                  { key: 'a', value: 0, unit: '%' },
                  { key: 'b', value: 50, unit: '%' },
                  { key: 'c', value: 50, unit: '%' },
                  { key: 'd', value: 100, unit: '%' },
                ],
              },
              {
                key: 'bg.split',
                stops: [
                  { key: 'a', value: 0, unit: '%' },
                  { key: 'b', value: 50, unit: '%' },
                  { key: 'c', value: 50, unit: '%' },
                ],
              },
              {
                key: 'bg.flip',
                stops: [
                  { key: 'a', value: 55, unit: '%' },
                  { key: 'b', value: 45, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
    });

    expect(result.unassessed).toEqual([]);
    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]).toMatchObject({
      theme: 'light',
      gradientKey: 'bg.flip',
      lowerStopKey: 'a',
      upperStopKey: 'b',
      affectedAliasSources: [],
      before: { delta: 0 },
      after: { delta: -10 },
    });
  });

  it('skips preexisting reversals so only newly reversed pairs are reported', () => {
    const result = compareThemeGradientStopOrder({
      before: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [],
            gradients: [
              {
                key: 'bg.already',
                stops: [
                  { key: 'a', value: 70, unit: '%' },
                  { key: 'b', value: 30, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [],
            gradients: [
              {
                key: 'bg.already',
                stops: [
                  { key: 'a', value: 80, unit: '%' },
                  { key: 'b', value: 20, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
    });

    expect(result.observations).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('records missing positions as unassessed without guessing implicit browser interpolation', () => {
    const result = compareThemeGradientStopOrder({
      before: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [{ key: 'stop.empty' }],
            gradients: [
              {
                key: 'bg.implicit',
                stops: [
                  { key: 'start' },
                  { key: 'mid', alias: 'stop.empty' },
                  { key: 'end', value: 100, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [{ key: 'stop.empty' }],
            gradients: [
              {
                key: 'bg.implicit',
                stops: [
                  { key: 'start' },
                  { key: 'mid', alias: 'stop.empty' },
                  { key: 'end', value: 100, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
    });

    expect(result.observations).toEqual([]);
    expect(result.unassessed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'missing-position',
          theme: 'light',
          gradientKey: 'bg.implicit',
          stopKey: 'start',
          side: 'before',
        }),
        expect.objectContaining({
          code: 'missing-position',
          theme: 'light',
          gradientKey: 'bg.implicit',
          stopKey: 'mid',
          reference: 'stop.empty',
          side: 'after',
        }),
      ]),
    );
  });

  it('detects cyclic references and unresolved references without looping or throwing', () => {
    const result = compareThemeGradientStopOrder({
      before: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [
              { key: 'a', value: 20, unit: '%' },
              { key: 'b', value: 80, unit: '%' },
            ],
            gradients: [
              {
                key: 'bg.cycle',
                stops: [
                  { key: 's1', alias: 'a' },
                  { key: 's2', alias: 'b' },
                ],
              },
              {
                key: 'bg.missing',
                stops: [
                  { key: 's1', alias: 'a' },
                  { key: 's2', alias: 'b' },
                ],
              },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [
              { key: 'a', alias: 'loop' },
              { key: 'loop', alias: 'a' },
              { key: 'b', alias: 'does.not.exist' },
            ],
            gradients: [
              {
                key: 'bg.cycle',
                stops: [
                  { key: 's1', alias: 'a' },
                  { key: 's2', alias: 'b' },
                ],
              },
              {
                key: 'bg.missing',
                stops: [
                  { key: 's1', alias: 'a' },
                  { key: 's2', alias: 'b' },
                ],
              },
            ],
          },
        ],
      },
    });

    expect(result.observations).toEqual([]);
    expect(result.unassessed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'alias-cycle',
          theme: 'light',
          gradientKey: 'bg.cycle',
          stopKey: 's1',
          reference: 'a',
          side: 'after',
        }),
        expect.objectContaining({
          code: 'unresolved-reference',
          theme: 'light',
          gradientKey: 'bg.missing',
          stopKey: 's2',
          reference: 'does.not.exist',
          side: 'after',
        }),
      ]),
    );
  });

  it('refuses comparisons across mixed units or missing units', () => {
    const result = compareThemeGradientStopOrder({
      before: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [],
            gradients: [
              {
                key: 'bg.mixed',
                stops: [
                  { key: 's1', value: 10, unit: '%' },
                  { key: 's2', value: 40, unit: 'px' },
                ],
              },
              {
                key: 'bg.unitless',
                stops: [
                  { key: 's1', value: 10 },
                  { key: 's2', value: 40, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [],
            gradients: [
              {
                key: 'bg.mixed',
                stops: [
                  { key: 's1', value: 80, unit: '%' },
                  { key: 's2', value: 40, unit: 'px' },
                ],
              },
              {
                key: 'bg.unitless',
                stops: [
                  { key: 's1', value: 80 },
                  { key: 's2', value: 40, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
    });

    expect(result.observations).toEqual([]);
    expect(result.unassessed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'mixed-units',
          theme: 'light',
          gradientKey: 'bg.mixed',
          lowerStopKey: 's1',
          upperStopKey: 's2',
        }),
        expect.objectContaining({
          code: 'missing-unit',
          theme: 'light',
          gradientKey: 'bg.unitless',
          stopKey: 's1',
        }),
      ]),
    );
  });

  it('bounds alias resolution depth and marks incomplete or changed gradients as unassessed', () => {
    const depth = THEME_GRADIENT_STOP_ORDER_LIMITS.maxAliasDepth + 2;
    const deepTokens = Array.from({ length: depth }, (_, i) =>
      i === depth - 1
        ? { key: `t${i}`, value: 10, unit: '%' }
        : { key: `t${i}`, alias: `t${i + 1}` },
    );

    const result = compareThemeGradientStopOrder({
      before: {
        themes: [
          {
            name: 'deep',
            complete: true,
            tokens: deepTokens,
            gradients: [
              {
                key: 'bg.deep',
                stops: [
                  { key: 's1', alias: 't0' },
                  { key: 's2', value: 90, unit: '%' },
                ],
              },
            ],
          },
          {
            name: 'incomplete',
            complete: false,
            tokens: [],
            gradients: [
              {
                key: 'bg.partial',
                stops: [
                  { key: 's1', value: 0, unit: '%' },
                  { key: 's2', value: 100, unit: '%' },
                ],
              },
            ],
          },
          {
            name: 'changed',
            complete: true,
            tokens: [],
            gradients: [
              {
                key: 'bg.reordered',
                stops: [
                  { key: 's1', value: 0, unit: '%' },
                  { key: 's2', value: 100, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'deep',
            complete: true,
            tokens: deepTokens,
            gradients: [
              {
                key: 'bg.deep',
                stops: [
                  { key: 's1', alias: 't0' },
                  { key: 's2', value: 5, unit: '%' },
                ],
              },
            ],
          },
          {
            name: 'incomplete',
            complete: true,
            tokens: [],
            gradients: [
              {
                key: 'bg.partial',
                stops: [
                  { key: 's1', value: 100, unit: '%' },
                  { key: 's2', value: 0, unit: '%' },
                ],
              },
            ],
          },
          {
            name: 'changed',
            complete: true,
            tokens: [],
            gradients: [
              {
                key: 'bg.reordered',
                stops: [
                  { key: 's2', value: 0, unit: '%' },
                  { key: 's1', value: 100, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
    });

    expect(result.observations).toEqual([]);
    expect(result.unassessed).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          code: 'resolution-depth-limit',
          theme: 'deep',
          gradientKey: 'bg.deep',
          stopKey: 's1',
        }),
        expect.objectContaining({
          code: 'incomplete-theme',
          theme: 'incomplete',
          side: 'before',
        }),
        expect.objectContaining({
          code: 'changed-gradient-definition',
          theme: 'changed',
          gradientKey: 'bg.reordered',
          side: 'both',
        }),
      ]),
    );
  });

  it('rejects malformed input, duplicate identifiers, and conflicting alias plus value fields', () => {
    expect(() =>
      compareThemeGradientStopOrder({
        before: {
          themes: [
            { name: 'light', complete: true, tokens: [], gradients: [] },
            { name: 'light', complete: true, tokens: [], gradients: [] },
          ],
        },
        after: { themes: [] },
      }),
    ).toThrow('duplicate theme');

    expect(() =>
      compareThemeGradientStopOrder({
        before: {
          themes: [
            {
              name: 'light',
              complete: true,
              tokens: [{ key: 't1', alias: 't2', value: 10, unit: '%' }],
              gradients: [],
            },
          ],
        },
        after: { themes: [] },
      }),
    ).toThrow('invalid position');

    expect(() =>
      compareThemeGradientStopOrder({
        before: {
          themes: [
            {
              name: 'light',
              complete: true,
              tokens: [],
              gradients: [
                {
                  key: 'g1',
                  stops: [{ key: 's1', value: Number.NaN, unit: '%' }],
                },
              ],
            },
          ],
        },
        after: { themes: [] },
      }),
    ).toThrow('invalid position value');

    expect(() =>
      compareThemeGradientStopOrder({
        before: {
          themes: [
            {
              name: 'light',
              complete: true,
              tokens: [],
              gradients: [
                {
                  key: 'g1',
                  stops: [
                    { key: 's1', value: 0, unit: '%' },
                    { key: 's1', value: 100, unit: '%' },
                  ],
                },
              ],
            },
          ],
        },
        after: { themes: [] },
      }),
    ).toThrow('duplicate stop');
  });

  it('returns only token identifiers with static_tool evidence and no visual testing claims', () => {
    const result = compareThemeGradientStopOrder({
      before: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [{ key: 'brand.stop', value: 25, unit: '%' }],
            gradients: [
              {
                key: 'surface.card',
                stops: [
                  { key: 'lead', alias: 'brand.stop' },
                  { key: 'trail', value: 75, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
      after: {
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [{ key: 'brand.stop', value: 85, unit: '%' }],
            gradients: [
              {
                key: 'surface.card',
                stops: [
                  { key: 'lead', alias: 'brand.stop' },
                  { key: 'trail', value: 75, unit: '%' },
                ],
              },
            ],
          },
        ],
      },
    });

    const serialized = JSON.stringify(result);
    expect(result.evidenceLevel).toBe('static_tool');
    expect(result.visualTestingClaimed).toBe(false);
    expect(serialized).not.toMatch(/screenshot|rendered|pixel|viewport|browser/i);
  });
});
