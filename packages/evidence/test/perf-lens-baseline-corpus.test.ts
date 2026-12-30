import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { compareComplexity } from '../src/complexity-delta.js';

type Label = 'increased' | 'unchanged' | 'decreased' | 'new' | 'missing';
type Expected = {
  identity: string;
  label: Label;
  before: number | null;
  after: number | null;
  change: number | null;
};
const corpus = JSON.parse(
  readFileSync(
    new URL('./fixtures/evaluation/perf-lens-baseline-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as {
  metric: string;
  measurementVersion: string;
  before: { identity: string; name: string; file: string; line: number; value: number }[];
  after: { identity: string; name: string; file: string; line: number; value: number }[];
  expected: Expected[];
  expectedIncreaseScore: {
    truePositives: number;
    predictedIncreases: number;
    labeledIncreases: number;
    precision: number;
    recall: number;
  };
};

function labelFor(result: Pick<Expected, 'before' | 'after' | 'change'>): Label {
  if (result.before === null) return 'new';
  if (result.after === null) return 'missing';
  if (result.change! > 0) return 'increased';
  if (result.change! < 0) return 'decreased';
  return 'unchanged';
}

function scoreIncreases(observed: readonly Expected[], labeled: readonly Expected[]) {
  const predictedIds = new Set(
    observed.filter((item) => labelFor(item) === 'increased').map((item) => item.identity),
  );
  const labeledIds = new Set(
    labeled.filter((item) => item.label === 'increased').map((item) => item.identity),
  );
  const truePositives = [...predictedIds].filter((identity) => labeledIds.has(identity)).length;
  return {
    truePositives,
    predictedIncreases: predictedIds.size,
    labeledIncreases: labeledIds.size,
    precision: predictedIds.size ? truePositives / predictedIds.size : 0,
    recall: labeledIds.size ? truePositives / labeledIds.size : 0,
  };
}

describe('PerfLens baseline v1 corpus replay', () => {
  const replay = compareComplexity({
    before: {
      metric: corpus.metric,
      version: corpus.measurementVersion,
      observations: corpus.before,
    },
    after: {
      metric: corpus.metric,
      version: corpus.measurementVersion,
      observations: corpus.after,
    },
  });
  const observed = replay.functions.map((result) => ({
    identity: result.identity,
    label: labelFor(result),
    before: result.before,
    after: result.after,
    change: result.change,
  }));

  it('replays hand-labeled signed deltas and keeps new or missing identities unmeasured', () => {
    expect(observed).toEqual(corpus.expected);
    expect(replay.evidenceLevel).toBe('model_inferred');
    expect(replay.functions.filter((result) => result.status === 'measured')).toHaveLength(5);
    expect(replay.functions.filter((result) => result.status !== 'measured')).toHaveLength(2);
    expect(corpus.before.filter((item) => item.name === 'run')).toHaveLength(2);
    expect(corpus.after.filter((item) => item.name === 'run')).toHaveLength(2);
  });

  it('scores increase observations one to one and detects a changed hand label', () => {
    const score = scoreIncreases(observed, corpus.expected);
    expect(score).toEqual(corpus.expectedIncreaseScore);

    const changedLabels = corpus.expected.map((item) =>
      item.identity === 'src/jobs/primary.ts#run' ? { ...item, label: 'unchanged' as const } : item,
    );
    expect(scoreIncreases(observed, changedLabels)).not.toEqual(corpus.expectedIncreaseScore);
  });
});
