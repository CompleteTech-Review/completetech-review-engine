import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareThemeLayerOrder,
  type ThemeLayerOrderInput,
} from '../src/theme-layer-order-inversions.js';

const path = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/theme-layer-order-inversions-v1/corpus.json',
    import.meta.url,
  ),
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
  labels: { id: string; input: ThemeLayerOrderInput; expected: unknown[] }[];
};
const loc = (file: string, line: number) => ({ file, line });
const rev = (
  values: { key: string; value?: number; alias?: string }[],
  theme = 'main',
  complete = true,
) => ({
  themes: [
    {
      name: theme,
      complete,
      tokens: values.map((t, i) => ({ ...t, location: loc(`${theme}.json`, i + 1) })),
    },
  ],
  pairs: [
    { context: 'overlay', above: 'popover', below: 'backdrop', location: loc('layers.json', 1) },
  ],
});

describe('theme layer order inversions', () => {
  it('replays independently labeled clean and defect cases with exact witnesses', () => {
    for (const sample of corpus.labels) {
      const result = compareThemeLayerOrder(sample.input);
      expect(
        result.inversions.map((d) => ({
          theme: d.theme,
          context: d.context,
          aboveKey: d.aboveKey,
          belowKey: d.belowKey,
          kind: d.kind,
          beforeAbove: d.before.above.value,
          beforeBelow: d.before.below.value,
          afterAbove: d.after.above.value,
          afterBelow: d.after.below.value,
        })),
        sample.id,
      ).toEqual(sample.expected);
    }
    const expected = corpus.labels.flatMap((x) => x.expected);
    const actual = corpus.labels.flatMap((x) =>
      compareThemeLayerOrder(x.input).inversions.map((d) => ({
        theme: d.theme,
        context: d.context,
        aboveKey: d.aboveKey,
        belowKey: d.belowKey,
        kind: d.kind,
        beforeAbove: d.before.above.value,
        beforeBelow: d.before.below.value,
        afterAbove: d.after.above.value,
        afterBelow: d.after.below.value,
      })),
    );
    expect(actual).toEqual(expected);
    const remaining = [...expected];
    let truePositives = 0;
    for (const witness of actual) {
      const index = remaining.findIndex((item) => JSON.stringify(item) === JSON.stringify(witness));
      if (index >= 0) {
        truePositives++;
        remaining.splice(index, 1);
      }
    }
    const falsePositives = actual.length - truePositives;
    const falseNegatives = remaining.length;
    expect({ truePositives, falsePositives, falseNegatives }).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
    });
    expect(truePositives / (truePositives + falsePositives)).toBe(1);
    expect(truePositives / (truePositives + falseNegatives)).toBe(1);
  });

  it('resolves aliases, supports negative integers and distinguishes contexts and themes', () => {
    const input: ThemeLayerOrderInput = {
      before: {
        pairs: [
          { context: 'modal', above: 'top', below: 'base', location: loc('p.json', 1) },
          { context: 'page', above: 'top', below: 'base', location: loc('p.json', 2) },
        ],
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [
              { key: 'top', value: -1, location: loc('l.json', 1) },
              { key: 'base', value: -5, location: loc('l.json', 2) },
            ],
          },
          {
            name: 'dark',
            complete: true,
            tokens: [
              { key: 'top', value: 8, location: loc('d.json', 1) },
              { key: 'base', value: 2, location: loc('d.json', 2) },
            ],
          },
        ],
      },
      after: {
        pairs: [
          { context: 'modal', above: 'top', below: 'base', location: loc('p2.json', 1) },
          { context: 'page', above: 'top', below: 'base', location: loc('p2.json', 2) },
        ],
        themes: [
          {
            name: 'light',
            complete: true,
            tokens: [
              { key: 'top', alias: 'top-v2', location: loc('l2.json', 1) },
              { key: 'top-v2', value: -7, location: loc('l2.json', 3) },
              { key: 'base', value: -5, location: loc('l2.json', 2) },
            ],
          },
          {
            name: 'dark',
            complete: true,
            tokens: [
              { key: 'top', value: 4, location: loc('d2.json', 1) },
              { key: 'base', value: 2, location: loc('d2.json', 2) },
            ],
          },
        ],
      },
    };
    const result = compareThemeLayerOrder(input);
    expect(result.inversions).toHaveLength(2);
    expect(result.inversions.map(({ theme, context }) => [theme, context])).toEqual([
      ['light', 'modal'],
      ['light', 'page'],
    ]);
    expect(result.inversions[0]).toMatchObject({
      kind: 'reversed',
      before: { above: { value: -1 }, below: { value: -5 } },
      after: { above: { value: -7 } },
    });
  });

  it('keeps equal-before pairs clean and returns partial inventories, missing terminals and cycles as unassessed', () => {
    const result = compareThemeLayerOrder({
      before: rev([
        { key: 'popover', value: 1 },
        { key: 'backdrop', value: 1 },
        { key: 'loop', alias: 'loop' },
      ]),
      after: rev([
        { key: 'popover', alias: 'absent' },
        { key: 'backdrop', value: 2 },
        { key: 'loop', alias: 'loop' },
      ]),
    });
    expect(result.inversions).toEqual([]);
    expect(result.unassessed).toHaveLength(1);
    const partial = compareThemeLayerOrder({
      before: rev(
        [
          { key: 'popover', value: 3 },
          { key: 'backdrop', value: 1 },
        ],
        'main',
        false,
      ),
      after: rev([
        { key: 'popover', value: 0 },
        { key: 'backdrop', value: 1 },
      ]),
    });
    expect(partial.unassessed[0]?.code).toBe('incomplete-theme');
    const unresolved = compareThemeLayerOrder({
      before: rev([
        { key: 'popover', alias: 'loop' },
        { key: 'loop', alias: 'popover' },
        { key: 'backdrop', value: 0 },
      ]),
      after: rev([
        { key: 'popover', value: -1 },
        { key: 'backdrop', value: 0 },
      ]),
    });
    expect(unresolved.unassessed[0]?.code).toBe('unresolved-token');
  });

  it('does not report a swapped alias when resolved values preserve the relation', () => {
    const result = compareThemeLayerOrder({
      before: rev([
        { key: 'popover', alias: 'p1' },
        { key: 'p1', value: 9 },
        { key: 'backdrop', alias: 'b1' },
        { key: 'b1', value: 4 },
      ]),
      after: rev([
        { key: 'popover', alias: 'p2' },
        { key: 'p2', value: 10 },
        { key: 'backdrop', alias: 'b2' },
        { key: 'b2', value: 3 },
      ]),
    });
    expect(result.inversions).toEqual([]);
    expect(result.unassessed).toEqual([]);
  });
});
