import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectCloneComponentSpread,
  type CloneComponentSnapshot,
  type ComponentInventory,
  type CloneComponentSpreadStatus,
} from '../src/clone-component-spread.js';
import type { ClonePair } from '../src/clone-block-evidence.js';
import type { ChangedFile } from '../src/changed-lines.js';

interface DetectionLabel {
  components: [string, string];
  status: CloneComponentSpreadStatus;
  affectedFiles: string[];
  basePairCount: number;
  headPairCount: number;
  baseFileCount: number;
  headFileCount: number;
}

interface CorpusCase {
  id: string;
  description: string;
  base?: { pairs: ClonePair[]; components: ComponentInventory['files'] };
  head?: { pairs: ClonePair[]; components: ComponentInventory['files'] };
  changedFiles?: ChangedFile[];
  expected: DetectionLabel[];
  unavailable?: string;
}

interface Corpus {
  version: number;
  scope: string;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/clone-component-boundary-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredCaseIds = [
  'newly-connected-components',
  'existing-pair-expands-with-duplicate-observations',
  'existing-pair-grows-across-additional-files',
  'unchanged-within-component-duplication',
  'changed-lines-outside-copied-region',
  'corrected-head-removes-cross-component-copy',
  'incomplete-head-report-unavailable',
];
const provenance = { toolName: 'jscpd', toolVersion: '4.0.5', tier: 0 as const };

function score(expected: readonly DetectionLabel[], actual: readonly DetectionLabel[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex(
      (label) =>
        label.status === observation.status &&
        label.components[0] === observation.components[0] &&
        label.components[1] === observation.components[1] &&
        JSON.stringify(label.affectedFiles) === JSON.stringify(observation.affectedFiles),
    );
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

function snapshot(input: NonNullable<CorpusCase['base']>): CloneComponentSnapshot {
  return {
    complete: true,
    pairs: input.pairs,
    components: { complete: true, files: input.components },
    provenance,
    origin: 'executed',
  };
}

function detectionLabels(result: ReturnType<typeof detectCloneComponentSpread>): DetectionLabel[] {
  return result.diagnostics.map((diagnostic) => ({
    components: [...diagnostic.components],
    status: diagnostic.status,
    affectedFiles: [...diagnostic.affectedFiles],
    // Counts are independently asserted and do not affect detection matching.
    basePairCount: diagnostic.basePairCount,
    headPairCount: diagnostic.headPairCount,
    baseFileCount: diagnostic.baseFileCount,
    headFileCount: diagnostic.headFileCount,
  }));
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('clone component boundary corpus v1', () => {
  it('replays every available synthetic report against independent exact labels', () => {
    const corpus = loadCorpus();
    const expected: DetectionLabel[] = [];
    const actual: DetectionLabel[] = [];
    let normalizedPairs = 0;
    const unavailable: string[] = [];

    for (const item of corpus.cases) {
      if (item.unavailable) {
        expect(item.expected, `${item.id}: unavailable case has no scored labels`).toEqual([]);
        unavailable.push(item.id);
        continue;
      }
      expect(item.base, `${item.id}: base report`).toBeDefined();
      expect(item.head, `${item.id}: head report`).toBeDefined();
      const result = detectCloneComponentSpread(
        snapshot(item.base!),
        snapshot(item.head!),
        item.changedFiles!,
      );
      const observations = detectionLabels(result);
      expect(observations, `${item.id}: exact detections and count attribution`).toEqual(
        item.expected,
      );
      // Pair normalization is measured separately from detection-label precision and recall.
      normalizedPairs += result.diagnostics.reduce(
        (sum, diagnostic) => sum + diagnostic.headPairCount,
        0,
      );
      expected.push(...item.expected);
      actual.push(...observations);
    }

    const measured = score(expected, actual);
    console.info('clone component spread detections', measured, { normalizedPairs, unavailable });
    expect(measured).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(normalizedPairs).toBe(5);
    expect(unavailable).toEqual(['incomplete-head-report-unavailable']);
  });

  it('rejects a deliberately incorrect independent component label', () => {
    const item = loadCorpus().cases.find(({ id }) => id === 'newly-connected-components')!;
    const observations = detectionLabels(
      detectCloneComponentSpread(snapshot(item.base!), snapshot(item.head!), item.changedFiles!),
    );
    const incorrect = item.expected.map((label) => ({
      ...label,
      components: ['alpha', 'gamma'] as [string, string],
    }));
    expect(score(incorrect, observations)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
