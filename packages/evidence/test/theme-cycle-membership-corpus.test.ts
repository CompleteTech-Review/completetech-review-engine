import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  analyzeDesignTokenThemeCycleDelta,
  type DesignTokenThemeCycleDeltaInput,
  type DesignTokenThemeCycleDeltaResult,
} from '../src/design-token-theme-cycle-delta.js';

interface CorpusCase {
  id: string;
  input: DesignTokenThemeCycleDeltaInput;
  expected: DesignTokenThemeCycleDeltaResult;
}

const path = new URL(
  '../../../fixtures/evaluation/theme-cycle-membership-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as { version: number; cases: CorpusCase[] };

type Cycles = DesignTokenThemeCycleDeltaResult['introducedCycles'];

function score(cases: { expected: Cycles; actual: Cycles }[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let misses = 0;
  for (const { expected, actual } of cases) {
    const remaining = [...expected];
    for (const cycle of actual) {
      const index = remaining.findIndex((label) => isDeepStrictEqual(label, cycle));
      if (index === -1) {
        falsePositives++;
      } else {
        truePositives++;
        remaining.splice(index, 1);
      }
    }
    misses += remaining.length;
  }
  const reported = truePositives + falsePositives;
  const labeled = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: reported ? truePositives / reported : null,
    recall: labeled ? truePositives / labeled : null,
  };
}

describe('VisualGuard theme cycle membership corpus v1', () => {
  it('checks all evidence and scores introduced cycles only within complete cases', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'incomplete-base',
      'incomplete-theme',
      'literal-chain',
      'rotated-repairs',
      'shared-loop',
    ]);

    const excluded: string[] = [];
    const controls: string[] = [];
    const scored = [];
    for (const { id, input, expected } of corpus.cases) {
      const actual = analyzeDesignTokenThemeCycleDelta(input);
      expect(actual, id).toStrictEqual(expected);
      if (!expected.conclusive) {
        excluded.push(id);
        continue;
      }
      if (!expected.introducedCycles.length) controls.push(id);
      scored.push({ expected: expected.introducedCycles, actual: actual.introducedCycles });
    }

    const measured = score(scored);
    console.info('Theme cycle membership', { measured, controls, excluded });
    expect(controls.sort()).toEqual(['literal-chain', 'rotated-repairs']);
    expect(excluded.sort()).toEqual(['incomplete-base', 'incomplete-theme']);
    expect(measured).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('preserves the exact evidence for each theme with and without its siblings', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'shared-loop')!;
    for (const theme of input.themes) {
      const belongsToTheme = (cycle: { theme: string }) => cycle.theme === theme.name;
      const isolated = analyzeDesignTokenThemeCycleDelta({ ...input, themes: [theme] });
      expect(isolated, theme.name).toStrictEqual({
        ...expected,
        introducedCycles: expected.introducedCycles.filter(belongsToTheme),
        inheritedCycles: expected.inheritedCycles.filter(belongsToTheme),
        repairedCycles: expected.repairedCycles.filter(belongsToTheme),
      });
    }
  });

  it('removes only the targeted regression when one theme switches to its clean override', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'shared-loop')!;
    const repairs = corpus.cases.find(({ id }) => id === 'rotated-repairs')!;
    expect(repairs.input.base).toStrictEqual(input.base);
    for (const repair of repairs.input.themes) {
      const themes = input.themes.map((theme) => (theme.name === repair.name ? repair : theme));
      const actual = analyzeDesignTokenThemeCycleDelta({ ...input, themes });
      expect(actual, repair.name).toStrictEqual({
        ...expected,
        introducedCycles: expected.introducedCycles.filter((cycle) => cycle.theme !== repair.name),
      });
    }
  });

  it('counts replacing a member with a dependent as one miss and one extra', () => {
    const { input, expected } = corpus.cases.find(({ id }) => id === 'shared-loop')!;
    const wrongLabels = expected.introducedCycles.map((label) =>
      label.theme === 'dusk'
        ? {
            ...label,
            identity: '["dusk",["accent","badge","panel"]]',
            memberKeys: ['accent', 'badge', 'panel'],
            downstreamAliases: ['border', 'canvas', 'card', 'icon', 'surface'],
          }
        : label,
    );
    const actual = analyzeDesignTokenThemeCycleDelta(input);
    expect(score([{ expected: wrongLabels, actual: actual.introducedCycles }])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
