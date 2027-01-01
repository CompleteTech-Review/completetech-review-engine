import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareCloneBlockRegressions,
  type CloneBlockIdentity,
  type CloneBlockRegression,
  type CloneBlockSnapshot,
} from '../src/clone-block-regressions.js';
import type { ChangedFile } from '../src/changed-lines.js';

interface Label {
  firstId: string;
  secondId: string;
  first: CloneBlockIdentity & { overlapsChangedLines: boolean };
  second: CloneBlockIdentity & { overlapsChangedLines: boolean };
}

interface Transition {
  id: string;
  from: string;
  to: string;
  base: CloneBlockSnapshot;
  head: CloneBlockSnapshot;
  changedFiles: ChangedFile[];
  expected?: Label[];
  unavailable?: 'incomplete_snapshot' | 'ambiguous_block_identity';
}

interface Corpus {
  version: number;
  corpusId: string;
  transitions: Transition[];
  negativeControl: {
    transitionId: string;
    incorrectNaiveLabel: { firstId: string; secondId: string };
  };
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/clone-pair-churn-corpus-v1/corpus.json', import.meta.url),
);

function identityKey(label: Pick<Label, 'firstId' | 'secondId'>): string {
  return JSON.stringify([label.firstId, label.secondId].sort());
}

function outputLabels(regressions: readonly CloneBlockRegression[]): Label[] {
  return regressions.map(({ first, second }) => ({
    firstId: first.id,
    secondId: second.id,
    first,
    second,
  }));
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(identityKey);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(identityKey(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function assertCleanScore(expected: readonly Label[], actual: readonly Label[]): void {
  const metrics = score(expected, actual);
  if (metrics.falsePositives !== 0 || metrics.misses !== 0)
    throw new Error(`clone-pair labels differ: ${JSON.stringify(metrics)}`);
}

function loadCorpus(): Corpus {
  return JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
}

describe('clone pair churn corpus v1 replay', () => {
  it('replays successive revisions with exact unordered pair labels and current coordinates', () => {
    const corpus = loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('clone-pair-churn-corpus-v1');
    expect(corpus.transitions.map(({ id }) => id)).toEqual([
      'moved-reversed-existing-pair',
      'third-copy-joins-existing-blocks',
      'pair-added',
      'pair-removed',
      'pair-reintroduced',
      'simultaneous-new-pairs-different-files',
      'conflicting-block-coordinates-unscored',
      'partial-inventory-unscored',
    ]);

    const expected: Label[] = [];
    const actual: Label[] = [];
    const unavailable: string[] = [];
    for (const item of corpus.transitions) {
      const result = compareCloneBlockRegressions(item);
      if (item.unavailable) {
        unavailable.push(item.id);
        expect(result, item.id).toEqual({
          complete: false,
          reason: item.unavailable,
          evidenceCeiling: 'static_tool',
          regressions: [],
        });
        continue;
      }

      expect(result.complete, item.id).toBe(true);
      if (!result.complete) throw new Error(`${item.id}: expected comparable snapshots`);
      const observed = outputLabels(result.regressions);
      // Pair identity is scored without coordinates or changed-line flags.
      expect(observed.map(identityKey), `${item.id}: unordered endpoint identities`).toEqual(
        item.expected!.map(identityKey),
      );
      // Head locations and overlap flags are independently checked as returned evidence.
      expect(observed, `${item.id}: head coordinates and overlap attribution`).toEqual(
        item.expected,
      );
      expected.push(...item.expected!);
      actual.push(...observed);
    }

    const metrics = score(expected, actual);
    console.info('clone pair churn fixture scores', { ...metrics, unavailable });
    expect(metrics).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toEqual([
      'conflicting-block-coordinates-unscored',
      'partial-inventory-unscored',
    ]);
  });

  it('shows the line-move negative control is spurious and a missed or spurious label fails', () => {
    const corpus = loadCorpus();
    const control = corpus.negativeControl;
    const transition = corpus.transitions.find(({ id }) => id === control.transitionId)!;
    const correct = outputLabels(compareCloneBlockRegressions(transition).regressions);
    expect(correct).toEqual([]);

    const naive = [
      {
        firstId: control.incorrectNaiveLabel.firstId,
        secondId: control.incorrectNaiveLabel.secondId,
      },
    ] as Label[];
    expect(score([], naive)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 0,
      precision: 0,
      recall: null,
    });
    expect(() => assertCleanScore([], naive)).toThrow('clone-pair labels differ');

    const expected = corpus.transitions.find(({ id }) => id === 'pair-added')!.expected!;
    expect(() => assertCleanScore(expected, [])).toThrow('clone-pair labels differ');
  });
});
