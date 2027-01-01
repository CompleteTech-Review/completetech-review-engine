import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import type { CloneBlock } from '../src/clone-block-evidence.js';
import {
  compareClonePairDivergence,
  type ClonePairDivergenceInput,
} from '../src/clone-pair-divergence.js';

type Attribution = { changed: CloneBlock; unchanged: CloneBlock };
type Observation = Attribution & { caseId: string };
type Scenario = { id: string; input: ClonePairDivergenceInput };
type Corpus = {
  version: number;
  cases: (Scenario & { labels: Attribution[] })[];
  incomplete: (Scenario & { reason: 'ambiguous_mapping' | 'incomplete_mappings' })[];
};

const fixture = new URL(
  '../../../fixtures/evaluation/clone-asymmetry-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as Corpus;

function replay({ id, input }: Scenario): Observation[] {
  const result = compareClonePairDivergence(input);
  expect(result.complete, id).toBe(true);
  expect(result.evidenceCeiling, id).toBe('static_tool');
  expect(
    compareClonePairDivergence({
      basePairs: [...input.basePairs]
        .reverse()
        .map(({ first, second }) => ({ first: second, second: first })),
      mappings: [...input.mappings].reverse(),
      changedLines: { ...input.changedLines, files: [...input.changedLines.files].reverse() },
    }),
    id,
  ).toEqual(result);

  return result.divergences.map(({ baseFirst, baseSecond, headFirst, headSecond }) => {
    const { edited: firstEdited, ...first } = headFirst;
    const { edited: secondEdited, ...second } = headSecond;
    expect([firstEdited, secondEdited].sort(), id).toEqual([false, true]);
    expect(input.mappings, id).toContainEqual({ base: baseFirst, head: first });
    expect(input.mappings, id).toContainEqual({ base: baseSecond, head: second });
    return firstEdited
      ? { caseId: id, changed: first, unchanged: second }
      : { caseId: id, changed: second, unchanged: first };
  });
}

function score(labels: Observation[], observations: Observation[]) {
  const remaining = [...labels];
  for (const observation of observations) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = labels.length - remaining.length;
  return {
    truePositives,
    falsePositives: observations.length - truePositives,
    misses: remaining.length,
    precision: observations.length ? truePositives / observations.length : null,
    recall: labels.length ? truePositives / labels.length : null,
  };
}

describe('CleanCode clone asymmetry corpus v1', () => {
  it('scores both mapped spans once per directed pair across defect and clean PRs', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, labels }) => [id, labels.length])).toEqual([
      ['both-copies-moved', 1],
      ['shared-middle-copy', 2],
      ['coordinated-edit', 0],
      ['adjacent-edits-only', 0],
    ]);

    const labels: Observation[] = [];
    const observations: Observation[] = [];
    for (const item of corpus.cases) {
      const expected = item.labels.map((label) => ({ caseId: item.id, ...label }));
      const actual = replay(item);
      expect(actual, item.id).toEqual(expected);
      labels.push(...expected);
      observations.push(...actual);
    }

    const measured = score(labels, observations);
    console.info('Clone asymmetry local score', measured);
    expect(measured).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const reversed = observations.map(({ caseId, changed, unchanged }) => ({
      caseId,
      changed: unchanged,
      unchanged: changed,
    }));
    expect(reversed).toHaveLength(labels.length);
    expect(score(labels, reversed)).toEqual({
      truePositives: 0,
      falsePositives: 3,
      misses: 3,
      precision: 0,
      recall: 0,
    });
  });

  it('cannot credit one intact counterpart twice for a shared edit', () => {
    const item = corpus.cases.find(({ id }) => id === 'shared-middle-copy')!;
    const labels = item.labels.map((label) => ({ caseId: item.id, ...label }));
    const [first] = replay(item);
    expect(score(labels, [first!, first!])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('checks suppressed comparisons separately from clean PRs and scoring', () => {
    expect(corpus.incomplete.map(({ id, reason }) => [id, reason])).toEqual([
      ['overlapping-targets', 'ambiguous_mapping'],
      ['missing-counterpart', 'incomplete_mappings'],
    ]);
    for (const { id, input, reason } of corpus.incomplete) {
      expect(compareClonePairDivergence(input), id).toEqual({
        complete: false,
        reason,
        evidenceCeiling: 'static_tool',
        divergences: [],
      });
    }
  });
});
