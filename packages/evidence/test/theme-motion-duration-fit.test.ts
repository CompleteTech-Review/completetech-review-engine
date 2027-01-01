import { describe, expect, it } from 'vitest';
import {
  compareThemeMotionDurationFit,
  THEME_MOTION_DURATION_FIT_VERSION,
  type ThemeMotionDurationFitInput,
  type ThemeMotionDurationToken,
  type ThemeMotionInventory,
} from '../src/theme-motion-duration-fit.js';

const inventory = (themes: ThemeMotionInventory['themes']): ThemeMotionInventory => ({ themes });
const theme = (
  name: string,
  tokens: readonly { key: string; alias?: string; value?: string; unit?: string }[],
  complete = true,
) => ({ name, file: `themes/${name}.json`, complete, tokens });
const usage = (key: string, component = 'Spinner', line = 7) => ({
  component,
  file: 'src/spinner.css',
  line,
  key,
  ordinaryTheme: 'standard',
  reducedMotionTheme: 'reduced',
});
const pair = (ordinary: string, reduced: string, key = 'motion.duration') =>
  inventory([
    theme('standard', [{ key, value: ordinary, unit: 'ms' }]),
    theme('reduced', [{ key, value: reduced, unit: 'ms' }]),
  ]);
const input = (
  before: ThemeMotionInventory,
  after: ThemeMotionInventory,
  usages = [usage('motion.duration')],
): ThemeMotionDurationFitInput => ({ before, after, usages });

describe('theme motion duration fit', () => {
  it('reports only newly inverted explicitly paired themes and cites usage and both terminal keys', () => {
    const result = compareThemeMotionDurationFit(
      input(
        pair('300', '100'),
        inventory([
          theme('standard', [
            { key: 'motion.duration', alias: 'shared.duration' },
            { key: 'shared.duration', value: '0.2', unit: 's' },
          ]),
          theme('reduced', [
            { key: 'motion.duration', alias: 'reduced.duration' },
            { key: 'reduced.duration', alias: 'shared.duration' },
            { key: 'shared.duration', value: '250', unit: 'ms' },
          ]),
        ]),
      ),
    );
    expect(result.comparatorVersion).toBe(THEME_MOTION_DURATION_FIT_VERSION);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.inversions).toEqual([
      {
        code: 'reduced-motion-duration-longer',
        component: 'Spinner',
        file: 'src/spinner.css',
        line: 7,
        key: 'motion.duration',
        ordinary: {
          theme: 'standard',
          themeFile: 'themes/standard.json',
          terminalKey: 'shared.duration',
          value: '0.2',
          unit: 's',
        },
        reducedMotion: {
          theme: 'reduced',
          themeFile: 'themes/reduced.json',
          terminalKey: 'shared.duration',
          value: '250',
          unit: 'ms',
        },
      },
    ]);
    expect(result.unassessed).toEqual([]);
  });

  it('compares exact seconds and milliseconds, preserves zero, and accepts equal durations', () => {
    const result = compareThemeMotionDurationFit(
      input(
        inventory([
          theme('standard', [{ key: 'd', value: '0.001', unit: 's' }]),
          theme('reduced', [{ key: 'd', value: '1', unit: 'ms' }]),
        ]),
        inventory([
          theme('standard', [{ key: 'd', value: '0', unit: 'ms' }]),
          theme('reduced', [{ key: 'd', value: '0', unit: 's' }]),
        ]),
        [usage('d')],
      ),
    );
    expect(result.inversions).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });

  it('assesses shared parent alias changes, theme overrides, preexisting inversions, and independent components', () => {
    const before = inventory([
      theme('standard', [
        { key: 'd', alias: 'parent' },
        { key: 'parent', value: '100', unit: 'ms' },
      ]),
      theme('reduced', [
        { key: 'd', alias: 'parent' },
        { key: 'parent', value: '80', unit: 'ms' },
      ]),
      theme('other', [{ key: 'd', value: '100', unit: 'ms' }]),
      theme('other-reduced', [{ key: 'd', value: '200', unit: 'ms' }]),
    ]);
    const after = inventory([
      theme('standard', [
        { key: 'd', alias: 'parent' },
        { key: 'parent', value: '300', unit: 'ms' },
      ]),
      theme('reduced', [
        { key: 'd', alias: 'override' },
        { key: 'override', value: '400', unit: 'ms' },
        { key: 'parent', value: '300', unit: 'ms' },
      ]),
      theme('other', [{ key: 'd', value: '100', unit: 'ms' }]),
      theme('other-reduced', [{ key: 'd', value: '200', unit: 'ms' }]),
    ]);
    const result = compareThemeMotionDurationFit({
      before,
      after,
      usages: [
        usage('d', 'NewlyInverted'),
        {
          ...usage('d', 'AlreadyInverted', 8),
          ordinaryTheme: 'other',
          reducedMotionTheme: 'other-reduced',
        },
      ],
    });
    expect(result.inversions.map((entry) => entry.component)).toEqual(['NewlyInverted']);
    expect(result.inversions[0]?.ordinary.terminalKey).toBe('parent');
    expect(result.inversions[0]?.reducedMotion.terminalKey).toBe('override');
  });

  it('follows a changed shared parent alias independently in both paired themes', () => {
    const result = compareThemeMotionDurationFit(
      input(
        inventory([
          theme('standard', [
            { key: 'd', alias: 'shared' },
            { key: 'shared', alias: 'base' },
            { key: 'base', value: '100', unit: 'ms' },
          ]),
          theme('reduced', [
            { key: 'd', alias: 'shared' },
            { key: 'shared', alias: 'base' },
            { key: 'base', value: '80', unit: 'ms' },
          ]),
        ]),
        inventory([
          theme('standard', [
            { key: 'd', alias: 'shared' },
            { key: 'shared', alias: 'next' },
            { key: 'next', value: '300', unit: 'ms' },
          ]),
          theme('reduced', [
            { key: 'd', alias: 'shared' },
            { key: 'shared', alias: 'next' },
            { key: 'next', value: '400', unit: 'ms' },
          ]),
        ]),
        [usage('d')],
      ),
    );
    expect(result.inversions).toHaveLength(1);
    expect(result.inversions[0]?.ordinary.terminalKey).toBe('next');
    expect(result.inversions[0]?.reducedMotion.terminalKey).toBe('next');
  });

  it('keeps missing themes, references, cycles, incomplete themes, and unsupported units unassessed', () => {
    const result = compareThemeMotionDurationFit({
      before: inventory([
        theme('standard', [
          { key: 'missing', value: '1', unit: 'ms' },
          { key: 'cycle', alias: 'loop' },
          { key: 'loop', alias: 'cycle' },
          { key: 'unit', value: '1', unit: 'frame' },
        ]),
        theme('partial', [{ key: 'partial', value: '1', unit: 'ms' }], false),
        theme('reduced', [
          { key: 'ghost', value: '2', unit: 'ms' },
          { key: 'cycle', value: '2', unit: 'ms' },
          { key: 'unit', value: '1', unit: 'ms' },
          { key: 'partial', value: '2', unit: 'ms' },
        ]),
      ]),
      after: inventory([
        theme('standard', [
          { key: 'missing', value: '1', unit: 'ms' },
          { key: 'cycle', value: '2', unit: 'ms' },
          { key: 'unit', value: '1', unit: 'ms' },
        ]),
        theme('reduced', [
          { key: 'ghost', value: '2', unit: 'ms' },
          { key: 'cycle', value: '2', unit: 'ms' },
          { key: 'unit', value: '1', unit: 'ms' },
          { key: 'partial', value: '2', unit: 'ms' },
        ]),
        theme('partial', [{ key: 'partial', value: '1', unit: 'ms' }], false),
      ]),
      usages: [
        { ...usage('ghost'), key: 'ghost', ordinaryTheme: 'absent' },
        { ...usage('ghost'), key: 'ghost' },
        { ...usage('cycle'), key: 'cycle' },
        { ...usage('unit'), key: 'unit' },
        { ...usage('partial'), key: 'partial', ordinaryTheme: 'partial' },
      ],
    });
    expect(result.inversions).toEqual([]);
    expect(result.unassessed.map(({ code }) => code).sort()).toEqual([
      'alias-cycle',
      'incomplete-theme',
      'incomplete-theme',
      'missing-reference',
      'missing-reference',
      'unknown-theme',
      'unknown-theme',
      'unsupported-unit',
    ]);
  });

  it('rejects invalid inputs and excessive aliases within the bounded offline contract', () => {
    const longChain: ThemeMotionDurationToken[] = Array.from({ length: 66 }, (_, index) => ({
      key: `k${index}`,
      alias: `k${index + 1}`,
    }));
    longChain.push({ key: 'k66', value: '1', unit: 'ms' });
    expect(() =>
      compareThemeMotionDurationFit(
        input(
          inventory([
            theme('standard', longChain),
            theme('reduced', [{ key: 'd', value: '1', unit: 'ms' }]),
          ]),
          pair('1', '1'),
          [usage('k0')],
        ),
      ),
    ).toThrow('resource limit');
  });
});
