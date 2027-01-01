import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareRecordingRuleLabelLoss,
  type RecordingRuleInventory,
  type RecordingRuleLabelDiagnostic,
} from '../src/recording-rule-label-loss.js';

interface LabelIdentity {
  readonly ruleset: string;
  readonly group: string;
  readonly record: string;
  readonly key: string;
}

interface ExpectedLabel extends LabelIdentity {
  readonly baseLocation: { readonly file: string; readonly line: number };
  readonly headLocation: { readonly file: string; readonly line: number };
}

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly input: { readonly base: RecordingRuleInventory; readonly head: RecordingRuleInventory };
  readonly expected:
    | { readonly status: 'compared'; readonly labels: readonly ExpectedLabel[] }
    | { readonly status: 'incomplete'; readonly unavailable: readonly ('base' | 'head')[] };
}

interface Corpus {
  readonly version: 1;
  readonly cases: readonly CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/recording-label-corpus-v1/corpus.json', import.meta.url),
);

function identityKey(item: LabelIdentity): string {
  return JSON.stringify([item.ruleset, item.group, item.record, item.key]);
}

function score(expected: readonly LabelIdentity[], actual: readonly LabelIdentity[]) {
  const remaining = expected.map(identityKey);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(identityKey(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length === 0 ? null : truePositives / actual.length,
    recall: expected.length === 0 ? null : truePositives / expected.length,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  const ids = corpus.cases.map((item) => item.id);
  expect(new Set(ids).size).toBe(ids.length);
  expect([...ids].sort()).toEqual([
    'base-inventory-omitted',
    'head-inventory-parse-failed',
    'retained-explicit-label-losses',
  ]);
  return corpus;
}

function truthLabels(item: ExpectedLabel): LabelIdentity {
  return { ruleset: item.ruleset, group: item.group, record: item.record, key: item.key };
}

function actualLabels(diagnostics: readonly RecordingRuleLabelDiagnostic[]): LabelIdentity[] {
  return diagnostics.map(({ ruleset, group, record, key }) => ({ ruleset, group, record, key }));
}

describe('versioned Prometheus recording label loss corpus', () => {
  it('replays independently labeled exact identities, source coordinates, and incomplete inventories', () => {
    const corpus = loadCorpus();
    const scoreRows: ReturnType<typeof score>[] = [];

    for (const item of corpus.cases) {
      const result = compareRecordingRuleLabelLoss(item.input);
      expect(result.status, item.id).toBe(item.expected.status);
      if (item.expected.status === 'incomplete') {
        expect(result).toMatchObject({
          status: 'incomplete',
          unavailable: item.expected.unavailable,
          diagnostics: [],
        });
        continue;
      }

      expect(result.status).toBe('compared');
      if (result.status !== 'compared') continue;
      const expected = item.expected.labels;
      expect(result.diagnostics).toEqual(
        expected.map((label) => ({
          ...truthLabels(label),
          changeKind: 'removed',
          baseLocation: label.baseLocation,
          headLocation: label.headLocation,
          evidenceLevel: 'static_tool',
        })),
      );
      const measured = score(expected.map(truthLabels), actualLabels(result.diagnostics));
      scoreRows.push(measured);
      expect(measured).toEqual({
        truePositives: expected.length,
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });

      const wrongLabelControl = actualLabels(result.diagnostics);
      wrongLabelControl[0] = { ...wrongLabelControl[0]!, key: 'deliberately_wrong_label' };
      expect(score(expected.map(truthLabels), wrongLabelControl)).toEqual({
        truePositives: expected.length - 1,
        extras: 1,
        misses: 1,
        precision: (expected.length - 1) / expected.length,
        recall: (expected.length - 1) / expected.length,
      });
    }

    expect(scoreRows).toHaveLength(1);
  });
});
