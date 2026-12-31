import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareFrameworkLintSuppressions,
  type FrameworkLintSuppressionDelta,
  type FrameworkLintSuppressionSnapshotInput,
} from '../src/framework-lint-suppression-delta.js';

type Snapshot = Omit<FrameworkLintSuppressionSnapshotInput, 'report'> & {
  report?: { filePath: string; messages: unknown[] }[];
};
type CorpusCase = {
  id: string;
  category: 'scored' | 'ambiguous' | 'unavailable';
  input: { baseline: Snapshot; head: Snapshot };
  expected: FrameworkLintSuppressionDelta;
};

const corpusPath = new URL(
  '../../../fixtures/evaluation/framework-suppression-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

const requiredIds = {
  scored: [
    'same-span-across-files',
    'preexisting-suppression',
    'unrelated-rule-outside-changed-lines',
    'selected-rule-outside-changed-lines',
  ],
  ambiguous: ['duplicate-head-rows'],
  unavailable: [
    'fatal-head-parse-error',
    'changed-rule-selection',
    'changed-tool-version',
    'missing-head-inventory',
    'missing-baseline-report',
  ],
};

function snapshot(input: Snapshot, reverse: boolean): FrameworkLintSuppressionSnapshotInput {
  const { report, changedFiles, suppressions, ...metadata } = input;
  const files = reverse
    ? report?.toReversed().map((file) => ({ ...file, messages: file.messages.toReversed() }))
    : report;
  return {
    ...metadata,
    changedFiles: reverse ? changedFiles.toReversed() : changedFiles,
    suppressions: reverse ? suppressions?.toReversed() : suppressions,
    report: files === undefined ? undefined : new TextEncoder().encode(JSON.stringify(files)),
  };
}

function replay(item: CorpusCase, reverse = false) {
  const input = {
    baseline: snapshot(item.input.baseline, reverse),
    head: snapshot(item.input.head, reverse),
  };
  const before = structuredClone(input);
  const result = compareFrameworkLintSuppressions(input);
  expect(input, item.id).toStrictEqual(before);
  return result;
}

// Consume each literal label at most once, within its case and output bucket.
function match(expected: readonly unknown[], actual: readonly unknown[]) {
  const remaining = [...expected];
  for (const row of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, row));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function metrics(scores: ReturnType<typeof match>[]) {
  let truePositives = 0;
  let extras = 0;
  let misses = 0;
  for (const score of scores) {
    truePositives += score.truePositives;
    extras += score.extras;
    misses += score.misses;
  }
  return {
    truePositives,
    extras,
    misses,
    precision: truePositives + extras ? truePositives / (truePositives + extras) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

describe('FrontendForge framework suppression corpus v1', () => {
  it('requires each authored case exactly once in its assigned category', () => {
    expect(corpus.version).toBe(1);
    const ids = corpus.cases.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.toSorted()).toEqual(Object.values(requiredIds).flat().sort());
    for (const item of corpus.cases) expect(requiredIds[item.category]).toContain(item.id);
  });

  it.each([false, true])('scores only comparable suppressions (reverse order = %s)', (reverse) => {
    const scored = [];
    const ambiguous = [];
    const unavailable = [];
    for (const item of corpus.cases) {
      const { id, category, expected } = item;
      const actual = replay(item, reverse);
      expect(actual.status, id).toBe(expected.status);
      if (category === 'unavailable') {
        expect(actual.status, id).not.toBe('compared');
        expect(actual, id).toStrictEqual(expected);
        unavailable.push(actual.status);
        continue;
      }
      if (actual.status !== 'compared' || expected.status !== 'compared') {
        throw new Error(`Expected a comparison for ${id}`);
      }
      for (const field of ['toolVersion', 'ruleIds', 'source', 'evidenceLevel'] as const) {
        expect(actual[field], id).toStrictEqual(expected[field]);
      }
      const newly = match(expected.newlySuppressed, actual.newlySuppressed);
      const uncertain = match(expected.ambiguous, actual.ambiguous);
      const resolved = match(
        expected.resolvedWithoutSuppression,
        actual.resolvedWithoutSuppression,
      );
      const unchanged = match(expected.unchangedSuppressions, actual.unchangedSuppressions);
      for (const [bucket, score] of Object.entries({ newly, uncertain, resolved, unchanged })) {
        expect(score, `${id} ${bucket}`).toMatchObject({ extras: 0, misses: 0 });
      }
      if (category === 'ambiguous') {
        expect(actual.newlySuppressed, id).toEqual([]);
        expect(actual.resolvedWithoutSuppression, id).toEqual([]);
        expect(actual.unchangedSuppressions, id).toEqual([]);
        ambiguous.push(uncertain);
      } else {
        expect(actual.ambiguous, id).toEqual([]);
        scored.push(newly);
      }
    }
    expect(scored).toHaveLength(4);
    expect(metrics(scored)).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(metrics(ambiguous)).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable.sort()).toEqual([
      'missing_evidence',
      'missing_evidence',
      'parse_errors',
      'rule_selection_changed',
      'tool_version_mismatch',
    ]);
  });

  it('counts a wrong file as a miss and an extra and cannot reuse a label', () => {
    const item = corpus.cases.find(({ id }) => id === 'same-span-across-files')!;
    const actual = replay(item);
    if (actual.status !== 'compared' || item.expected.status !== 'compared') {
      throw new Error('Expected the multi-file comparison');
    }
    const label = item.expected.newlySuppressed[0]!;
    const row = actual.newlySuppressed.find(({ path }) => path === label.path)!;
    const wrong = { ...label, path: 'src/saved/List.tsx' };
    expect(metrics([match([wrong], [row])])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(metrics([match([label], [row, row])])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
    expect(metrics([])).toMatchObject({ precision: null, recall: null });
  });
});
