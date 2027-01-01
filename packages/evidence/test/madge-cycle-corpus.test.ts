import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  MADGE_CYCLE_EVIDENCE_VERSION,
  compareMadgeCycleEvidence,
  type MadgeCycleEvidenceResult,
} from '../src/madge-cycle-evidence.js';
import { IMPORT_CYCLE_DELTA_VERSION } from '../src/import-cycle-delta.js';
import type { MadgeImportSnapshotInput } from '../src/madge-import-graph.js';

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly base: Record<string, string[]>;
  readonly head: Record<string, string[]>;
  readonly expected: {
    readonly new: readonly (readonly string[])[];
    readonly existing: readonly (readonly string[])[];
  };
}

interface RejectedCase {
  readonly id: string;
  readonly description: string;
  readonly base: Record<string, string[]>;
  readonly head: Record<string, string[]>;
  readonly baseToolVersion: string;
  readonly headToolVersion: string;
  readonly baseRevision: string;
  readonly headRevision: string;
  readonly expectedError: string;
}

interface Corpus {
  readonly version: string;
  readonly target: string;
  readonly adapterVersion: string;
  readonly validatorVersion: string;
  readonly toolVersion: string;
  readonly baseRevision: string;
  readonly headRevision: string;
  readonly cases: readonly CorpusCase[];
  readonly rejectedCases: readonly RejectedCase[];
}

interface Score {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/madge-cycle-corpus-v1/corpus.json', import.meta.url),
);
const requiredCaseIds = [
  'newly-closed-cycle',
  'persistent-cycle-reordered-edges',
  'similar-filenames-distinct-components',
  'acyclic-correction',
];
const requiredRejectedCaseIds = ['stale-tool-pin', 'stale-revision-pin'];

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe('1.0.0');
  expect(corpus.target).toBe('compareMadgeCycleEvidence');
  expect(corpus.adapterVersion).toBe(MADGE_CYCLE_EVIDENCE_VERSION);
  expect(corpus.validatorVersion).toBe(IMPORT_CYCLE_DELTA_VERSION);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(corpus.rejectedCases.map(({ id }) => id).sort()).toEqual(
    [...requiredRejectedCaseIds].sort(),
  );
  return corpus;
}

function snapshot(
  adjacency: Record<string, string[]>,
  revision: string,
  toolVersion: string,
): MadgeImportSnapshotInput {
  return { adjacency, revision, toolVersion, complete: true };
}

function evaluate(item: CorpusCase, corpus: Corpus): MadgeCycleEvidenceResult {
  return compareMadgeCycleEvidence({
    base: snapshot(item.base, corpus.baseRevision, corpus.toolVersion),
    head: snapshot(item.head, corpus.headRevision, corpus.toolVersion),
    expectedBaseRevision: corpus.baseRevision,
    expectedHeadRevision: corpus.headRevision,
    expectedToolVersion: corpus.toolVersion,
  });
}

function cycleKey(modules: readonly string[]): string {
  return JSON.stringify([...modules].sort());
}

function scoreKeys(actual: readonly string[], expected: readonly string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const key of actual) {
    const index = remaining.indexOf(key);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function expectedKeys(cases: readonly CorpusCase[], status: 'new' | 'existing'): string[] {
  return cases.flatMap((item) => item.expected[status].map(cycleKey));
}

function observedKeys(
  results: readonly MadgeCycleEvidenceResult[],
  status: 'new' | 'existing',
): string[] {
  return results.flatMap((result) =>
    (status === 'new' ? result.newCycles : result.existingCycles).map((cycle) =>
      cycleKey(cycle.modules),
    ),
  );
}

describe('ArchGuard Madge cycle corpus v1', () => {
  it('replays exact case coverage and scores new and existing membership independently', () => {
    const corpus = loadCorpus();
    const results = corpus.cases.map((item) => evaluate(item, corpus));
    for (const [index, item] of corpus.cases.entries()) {
      const result = results[index]!;
      expect(result.adapterVersion, item.id).toBe(corpus.adapterVersion);
      expect(result.validatorVersion, item.id).toBe(corpus.validatorVersion);
      expect(
        scoreKeys(
          result.newCycles.map((cycle) => cycleKey(cycle.modules)),
          item.expected.new.map(cycleKey),
        ).falsePositives,
        `${item.id}: unexpected new cycles`,
      ).toBe(0);
      expect(
        scoreKeys(
          result.newCycles.map((cycle) => cycleKey(cycle.modules)),
          item.expected.new.map(cycleKey),
        ).misses,
        `${item.id}: missing new cycles`,
      ).toBe(0);
      expect(
        scoreKeys(
          result.existingCycles.map((cycle) => cycleKey(cycle.modules)),
          item.expected.existing.map(cycleKey),
        ).falsePositives,
        `${item.id}: unexpected existing cycles`,
      ).toBe(0);
      expect(
        scoreKeys(
          result.existingCycles.map((cycle) => cycleKey(cycle.modules)),
          item.expected.existing.map(cycleKey),
        ).misses,
        `${item.id}: missing existing cycles`,
      ).toBe(0);
    }

    const newScore = scoreKeys(observedKeys(results, 'new'), expectedKeys(corpus.cases, 'new'));
    const existingScore = scoreKeys(
      observedKeys(results, 'existing'),
      expectedKeys(corpus.cases, 'existing'),
    );
    const unavailable = corpus.rejectedCases.length;
    console.info('madge-cycle-corpus-v1 scores', {
      newCycles: newScore,
      existingCycles: existingScore,
      unavailableRejectedCases: unavailable,
    });
    expect(newScore).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(existingScore).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable).toBe(2);
  });

  it('rejects stale pins without adding a clean run', () => {
    const corpus = loadCorpus();
    let cleanRuns = 0;
    for (const item of corpus.rejectedCases) {
      try {
        compareMadgeCycleEvidence({
          base: snapshot(item.base, item.baseRevision, item.baseToolVersion),
          head: snapshot(item.head, item.headRevision, item.headToolVersion),
          expectedBaseRevision: corpus.baseRevision,
          expectedHeadRevision: corpus.headRevision,
          expectedToolVersion: corpus.toolVersion,
        });
        cleanRuns++;
      } catch (error) {
        expect(String(error), item.id).toContain(item.expectedError);
      }
    }
    expect(cleanRuns).toBe(0);
  });

  it('keeps scores stable when adjacency object keys and edge arrays are reordered', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'similar-filenames-distinct-components')!;
    const reordered: CorpusCase = {
      ...item,
      base: Object.fromEntries(
        Object.entries(item.base)
          .reverse()
          .map(([key, edges]) => [key, [...edges].reverse()]),
      ),
      head: Object.fromEntries(
        Object.entries(item.head)
          .reverse()
          .map(([key, edges]) => [key, [...edges].reverse()]),
      ),
    };
    const first = evaluate(item, corpus);
    const second = evaluate(reordered, corpus);
    expect(observedKeys([second], 'new')).toEqual(observedKeys([first], 'new'));
    expect(observedKeys([second], 'existing')).toEqual(observedKeys([first], 'existing'));
  });

  it('makes a deliberately wrong hand label fail exact one-to-one matching', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'newly-closed-cycle')!;
    const result = evaluate(item, corpus);
    const wrongLabels = [['src/new/a.ts', 'src/new/not-b.ts']].map(cycleKey);
    expect(
      scoreKeys(
        result.newCycles.map((cycle) => cycleKey(cycle.modules)),
        wrongLabels,
      ),
    ).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
