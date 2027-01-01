import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  comparePrometheusRuleQueryOffsets,
  type PrometheusRuleQueryOffsetChange as Change,
  type PrometheusRuleQueryOffsetInventory as Inventory,
  type PrometheusRuleQueryOffsetResult as Result,
} from '../src/prometheus-rule-query-offset.js';

type Case = {
  id: string;
  label: 'defect' | 'clean';
  base: Inventory;
  head: Inventory;
  expected: Result;
};

const fixture = new URL(
  '../../../fixtures/evaluation/rule-offset-shifts-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as { version: number; cases: Case[] };

function replay() {
  return corpus.cases.map(({ id, base, head, expected }) => {
    const result = comparePrometheusRuleQueryOffsets({ base, head });
    expect(result, id).toStrictEqual(expected);
    return { id, expected: expected.changes, actual: [...result.changes] };
  });
}

function score(prs: ReturnType<typeof replay>) {
  let truePositives = 0;
  let falsePositives = 0;
  let misses = 0;
  for (const { expected, actual } of prs) {
    const remaining = [...expected];
    for (const change of actual) {
      const index = remaining.findIndex((label) => isDeepStrictEqual(label, change));
      if (index === -1) {
        falsePositives++;
      } else {
        remaining.splice(index, 1);
        truePositives++;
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

const oneExtraAndOneMiss = {
  truePositives: 4,
  falsePositives: 1,
  misses: 1,
  precision: 4 / 5,
  recall: 4 / 5,
};

describe('Prometheus rule query offset shifts v1', () => {
  it('pins the hand-labeled PR inventory and requires resolved comparisons', () => {
    expect(corpus.version).toBe(1);
    const inventory = corpus.cases.map(({ id, label, expected }) => {
      expect(expected.status, id).toBe('compared');
      expect(expected.unresolved, id).toEqual([]);
      return [id, label, expected.changes.map(({ kind }) => kind)];
    });
    expect(inventory).toEqual([
      ['increase-after-move', 'defect', ['increased']],
      ['decrease-across-declarations', 'defect', ['decreased']],
      ['from-and-to-zero', 'defect', ['increased', 'decreased']],
      ['shared-name-across-files', 'defect', ['decreased']],
      ['equivalent-composite', 'clean', []],
      ['explicit-zero', 'clean', []],
      ['interval-only', 'clean', []],
    ]);
  });

  it('matches every complete result and scores changes one to one within each PR', () => {
    const measured = score(replay());
    console.info('Rule query offset shifts v1', measured);
    expect(measured).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('penalizes duplicate and missing shifts separately and together', () => {
    const prs = replay();
    const pr = prs.find(({ id }) => id === 'from-and-to-zero')!;
    const [increase, decrease] = pr.actual;
    pr.actual = [increase!, decrease!, increase!];
    expect(score(prs)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      misses: 0,
      precision: 5 / 6,
      recall: 1,
    });

    pr.actual = [increase!, increase!];
    expect(score(prs)).toEqual(oneExtraAndOneMiss);

    pr.actual = [increase!];
    expect(score(prs)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 1,
      precision: 1,
      recall: 4 / 5,
    });
  });

  it('cannot match a correct shift reported on a clean PR', () => {
    const prs = replay();
    const source = prs.find(({ id }) => id === 'increase-after-move')!;
    const clean = prs.find(({ id }) => id === 'interval-only')!;
    clean.actual.push(source.actual.pop()!);
    expect(score(prs)).toEqual(oneExtraAndOneMiss);
  });

  it('rejects reversed direction, wrong sign or either wrong location at the same magnitude', () => {
    const prs = replay();
    const { actual } = prs.find(({ id }) => id === 'increase-after-move')!;
    const shift = actual[0]!;
    const errors: Partial<Change>[] = [
      { kind: 'decreased' },
      { deltaMs: -shift.deltaMs },
      { kind: 'decreased', deltaMs: -shift.deltaMs },
      { previousLocations: shift.currentLocations },
      { currentLocations: shift.previousLocations },
    ];
    for (const error of errors) {
      actual[0] = { ...shift, ...error };
      expect(score(prs), JSON.stringify(error)).toEqual(oneExtraAndOneMiss);
    }
  });
});
