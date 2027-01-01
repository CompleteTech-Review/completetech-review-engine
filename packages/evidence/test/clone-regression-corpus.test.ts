import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareCloneBlockRegressions,
  type CloneBlockRegression,
  type CloneBlockSnapshot,
} from '../src/clone-block-regressions.js';

type Label = Pick<CloneBlockRegression, 'first' | 'second'>;
type Case = {
  id: string;
  description: string;
  base: CloneBlockSnapshot;
  head: CloneBlockSnapshot;
  changedFiles: { path: string; lines: { start: number; end: number }[] }[];
  expected: Label[];
  unassessable?: 'incomplete_snapshot' | 'ambiguous_block_identity';
};

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/clone-regression-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'one-sided-seed',
  'shared-block-pairs',
  'existing-pair-moves',
  'swapped-endpoint-order',
  'corrected-follow-up',
  'changed-lines-alone',
  'ambiguous-identities',
  'partial-inventory',
];

function identity(label: Label): string {
  return JSON.stringify([
    label.first.id,
    label.first.path,
    label.second.id,
    label.second.path,
    label.first.overlapsChangedLines,
    label.second.overlapsChangedLines,
  ]);
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => identity(label) === identity(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('CleanCode clone regression corpus v1', () => {
  it('replays paired inventories against independent exact pair and attribution labels', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const assessable = corpus.cases.filter(({ unassessable }) => !unassessable);
    const unknown = corpus.cases.filter(({ unassessable }) => unassessable);
    let actualTotal: Label[] = [];
    let expectedTotal: Label[] = [];
    for (const item of assessable) {
      const result = compareCloneBlockRegressions(item);
      expect(result.complete, `${item.id}: complete inventory`).toBe(true);
      if (!result.complete) continue;
      const actual = result.regressions;
      const measured = score(actual, item.expected);
      expect(measured.falsePositives, `${item.id}: unexpected pairs`).toBe(0);
      expect(measured.misses, `${item.id}: missing pairs`).toBe(0);
      actualTotal = [...actualTotal, ...actual];
      expectedTotal = [...expectedTotal, ...item.expected];
    }

    for (const item of unknown) {
      const result = compareCloneBlockRegressions(item);
      expect(result).toMatchObject({
        complete: false,
        reason: item.unassessable,
        regressions: [],
      });
      expect(item.expected, `${item.id}: unknown cases have no clean or positive labels`).toEqual(
        [],
      );
    }

    expect(score(actualTotal, expectedTotal)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('detects both an extra observation and a missed pair when a label is perturbed', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { cases: Case[] };
    const item = corpus.cases.find(({ id }) => id === 'shared-block-pairs');
    expect(item).toBeDefined();
    const result = compareCloneBlockRegressions(item!);
    expect(result.complete).toBe(true);
    if (!result.complete) return;
    const altered = item!.expected.map((entry, index) =>
      index === 0 ? { ...entry, second: { ...entry.second, id: 'wrong-block' } } : entry,
    );
    expect(score(result.regressions, altered)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
