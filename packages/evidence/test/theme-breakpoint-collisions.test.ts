import { describe, expect, it } from 'vitest';
import {
  detectThemeBreakpointCollisions,
  type BreakpointTheme,
} from '../src/theme-breakpoint-collisions.js';

const loc = (file: string, line: number) => ({ file, line });
function theme(
  name: string,
  values: readonly [number, number, number],
  unit = 'px',
  complete = true,
): BreakpointTheme {
  return {
    name,
    complete,
    tokens: values.map((value, i) => ({
      key: `bp.${i}`,
      value,
      unit,
      location: loc(`${name}.json`, i + 1),
    })),
    ranges: [
      { from: 'bp.0', to: 'bp.1', component: 'Card', location: loc('Card.tsx', 8) },
      { from: 'bp.0', to: 'bp.1', component: 'Card', location: loc('Card.tsx', 12) },
    ],
  };
}

describe('theme breakpoint collisions', () => {
  it('reports three thresholds collapsed together and groups repeated component references', () => {
    const result = detectThemeBreakpointCollisions({
      before: [theme('light', [400, 700, 1000])],
      after: [theme('light', [600, 600, 600])],
    });
    expect(result.evidence).toBe('static_tool');
    expect(result.collisions).toHaveLength(3);
    const first = result.collisions[0]!;
    expect(first.zeroWidthRanges).toEqual([
      {
        from: 'bp.0',
        to: 'bp.1',
        components: ['Card'],
        locations: [loc('Card.tsx', 8), loc('Card.tsx', 12)],
      },
    ]);
  });

  it('keeps a collision confined to one theme and reports resolved alias paths', () => {
    const before = [theme('light', [400, 700, 1000]), theme('dark', [400, 700, 1000])];
    const after: BreakpointTheme[] = [
      {
        ...theme('light', [500, 500, 900]),
        tokens: [
          { key: 'bp.0', alias: 'raw.a', location: loc('light.json', 1) },
          { key: 'bp.1', alias: 'raw.b', location: loc('light.json', 2) },
          { key: 'bp.2', value: 900, unit: 'px', location: loc('light.json', 3) },
          { key: 'raw.a', value: 500, unit: 'px', location: loc('light.json', 4) },
          { key: 'raw.b', value: 500, unit: 'px', location: loc('light.json', 5) },
        ],
      },
      theme('dark', [400, 700, 1000]),
    ];
    const result = detectThemeBreakpointCollisions({ before, after });
    expect(result.collisions.map((c) => c.theme)).toEqual(['light']);
    expect(result.collisions[0]?.aliasPaths.lower).toEqual(['bp.0', 'raw.a']);
  });

  it('normalizes equal decimal spellings through numeric values', () => {
    const result = detectThemeBreakpointCollisions({
      before: [theme('x', [1.2, 2, 3])],
      after: [theme('x', [1.2, 1.2, 3])],
    });
    expect(result.collisions[0]?.lowerKey).toBe('bp.0');
    expect(result.collisions[0]?.upperKey).toBe('bp.1');
  });

  it('marks mixed units unassessed unless comparable lengths are supplied', () => {
    const before = [theme('x', [10, 20, 30], 'px')];
    const after = [theme('x', [1, 1, 3], 'rem')];
    expect(detectThemeBreakpointCollisions({ before, after }).unassessed).toContainEqual({
      theme: 'x',
      code: 'incompatible-units',
      key: 'bp.0',
    });
    expect(
      detectThemeBreakpointCollisions({
        before,
        after,
        comparableLengths: { '10px': 10, '20px': 20, '30px': 30, '1rem': 10, '3rem': 30 },
      }).collisions[0]?.after.value,
    ).toBe(10);
  });

  it('reports alias cycles and incomplete inventories without inventing collisions', () => {
    const before = [theme('x', [1, 2, 3])];
    const after: BreakpointTheme[] = [
      {
        ...theme('x', [1, 1, 3]),
        tokens: [
          { key: 'bp.0', alias: 'bp.1', location: loc('x.json', 1) },
          { key: 'bp.1', alias: 'bp.0', location: loc('x.json', 2) },
          { key: 'bp.2', value: 3, unit: 'px', location: loc('x.json', 3) },
        ],
      },
    ];
    const result = detectThemeBreakpointCollisions({ before, after });
    expect(result.unassessed.some((d) => d.code === 'unresolved-alias')).toBe(true);
    expect(
      detectThemeBreakpointCollisions({ before, after: [theme('x', [1, 1, 3], 'px', false)] })
        .unassessed,
    ).toEqual([{ theme: 'x', code: 'incomplete-inventory' }]);
  });
});
