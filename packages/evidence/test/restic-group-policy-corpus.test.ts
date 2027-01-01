import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  RESTIC_GROUPING_DRIFT_VERSION,
  reviewResticGroupingDrift,
  type ResticGroupingDriftInput,
  type ResticGroupingFinding,
} from '../src/restic-grouping-drift.js';

type Source = { file: string; line: number };
type Label = {
  caseId: string;
  kind: ResticGroupingFinding['kind'];
  repository: string;
  policyId: string;
  removedDimensions?: string[];
  addedDimensions?: string[];
  uncertaintyReasons?: string[];
  baseSource?: Source;
  headSource?: Source;
};
type CorpusCase = { id: string; input: ResticGroupingDriftInput; labels: Label[] };
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  agentId: string;
  cases: CorpusCase[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/restic-group-policy-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function canonicalKey(label: Label): string {
  return JSON.stringify([
    label.caseId,
    label.kind,
    label.repository,
    label.policyId,
    [...(label.removedDimensions ?? [])].sort(),
    [...(label.addedDimensions ?? [])].sort(),
    [...(label.uncertaintyReasons ?? [])].sort(),
    label.baseSource ?? null,
    label.headSource ?? null,
  ]);
}

function scoreOneToOne(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(canonicalKey);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(canonicalKey(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall:
      truePositives + falseNegatives ? truePositives / (truePositives + falseNegatives) : null,
  };
}

function expectedLabels(entry: CorpusCase): Label[] {
  return entry.labels.map((label) => ({ ...label, caseId: entry.id }));
}

function replay(entry: CorpusCase): Label[] {
  const report = reviewResticGroupingDrift(entry.input);
  expect(report.checkerVersion).toBe(RESTIC_GROUPING_DRIFT_VERSION);
  expect(report.agentId).toBe('recovery-guard');
  expect(report.evidenceLevel).toBe('model_inferred');
  return report.findings.map((finding) => ({
    caseId: entry.id,
    kind: finding.kind,
    repository: finding.repository,
    policyId: finding.policyId,
    removedDimensions: [...finding.removedDimensions],
    addedDimensions: [...finding.addedDimensions],
    uncertaintyReasons: [...finding.uncertaintyReasons],
    ...(finding.baseSource ? { baseSource: finding.baseSource } : {}),
    ...(finding.headSource ? { headSource: finding.headSource } : {}),
  }));
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('restic-group-policy-corpus-v1');
  expect(corpus.checkerVersion).toBe(RESTIC_GROUPING_DRIFT_VERSION);
  expect(corpus.agentId).toBe('recovery-guard');
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
    'contraction',
    'explicit-empty-and-unresolved-paired-policy',
    'reordered-dimensions-are-stable',
    'replacement',
    'shared-policy-expansion-and-repository-isolation',
  ]);
  return corpus;
}

describe('Restic grouping policy evaluation corpus v1', () => {
  it('replays hand-labeled grouping observations one to one', () => {
    const corpus = loadCorpus();
    const expected = corpus.cases.flatMap(expectedLabels);
    const actual = corpus.cases.flatMap(replay);
    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    const changed = expected.filter(({ kind }) => kind === 'changed');
    const unknown = expected.filter(({ kind }) => kind === 'unknown');
    expect(
      scoreOneToOne(
        changed,
        actual.filter(({ kind }) => kind === 'changed'),
      ),
    ).toEqual({
      truePositives: 5,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(
      scoreOneToOne(
        unknown,
        actual.filter(({ kind }) => kind === 'unknown'),
      ),
    ).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(
      reviewResticGroupingDrift(
        corpus.cases.find(({ id }) => id === 'reordered-dimensions-are-stable')!.input,
      ).findings,
    ).toEqual([]);
  });

  it('detects exchanged repository labels even when aggregate observations are unchanged', () => {
    const corpus = loadCorpus();
    const entry = corpus.cases.find(
      ({ id }) => id === 'shared-policy-expansion-and-repository-isolation',
    )!;
    const labels = expectedLabels(entry).map((label) => ({
      ...label,
      repository:
        label.repository === 'repo-cinder'
          ? 'repo-delta'
          : label.repository === 'repo-delta'
            ? 'repo-cinder'
            : label.repository,
    }));
    expect(scoreOneToOne(labels, replay(entry))).toEqual({
      truePositives: 0,
      falsePositives: 2,
      falseNegatives: 2,
      precision: 0,
      recall: 0,
    });
  });
});
