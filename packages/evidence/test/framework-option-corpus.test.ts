import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareFrameworkRuleOptionDrift,
  type FrameworkRuleConfigSnapshot,
  type FrameworkRuleOptionChange,
  type FrameworkRuleOptionDriftResult,
} from '../src/framework-rule-option-drift.js';
import type { FrameworkRuleSelectionInput } from '../src/framework-rule-selection.js';

interface Snapshot {
  platformConfigRef: string;
  execution: FrameworkRuleSelectionInput['execution'];
  entries: FrameworkRuleConfigSnapshot['entries'];
}

interface CorpusCase {
  id: string;
  selection: Omit<FrameworkRuleSelectionInput['selection'], 'platformConfigRef'>;
  before: Snapshot;
  after: Snapshot;
  expected:
    | {
        status: 'compared';
        unchangedCount: number;
        skippedCount: number;
        changes: FrameworkRuleOptionChange[];
      }
    | Extract<FrameworkRuleOptionDriftResult, { status: 'unavailable' }>;
}

interface Corpus {
  version: number;
  inventory: FrameworkRuleSelectionInput['inventory'];
  plugins: FrameworkRuleConfigSnapshot['plugins'];
  cases: CorpusCase[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/evaluation/framework-option-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as Corpus;

function replay({ selection, before, after }: CorpusCase) {
  function snapshot({
    platformConfigRef,
    execution,
    entries,
  }: Snapshot): FrameworkRuleConfigSnapshot {
    return {
      ruleSelection: {
        selection: { ...selection, platformConfigRef },
        inventory: corpus.inventory,
        execution,
      },
      plugins: corpus.plugins,
      entries,
    };
  }
  return compareFrameworkRuleOptionDrift({ before: snapshot(before), after: snapshot(after) });
}

type Label = Pick<FrameworkRuleOptionChange, 'file' | 'plugin' | 'ruleId'>;

function score(expected: readonly Label[], actual: readonly Label[]) {
  // Consume each label once within its own PR, even if a change is reported twice.
  const remaining = [...expected];
  for (const { file, plugin, ruleId } of actual) {
    const index = remaining.findIndex(
      (label) => label.file === file && label.plugin === plugin && label.ruleId === ruleId,
    );
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, falsePositives: actual.length - truePositives, misses: remaining.length };
}

function metrics({ truePositives, falsePositives, misses }: ReturnType<typeof score>) {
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

function overrideCase() {
  const item = corpus.cases.find(({ id }) => id === 'ordered-array-override');
  if (!item || item.expected.status !== 'compared') throw new Error('Missing override case');
  return { item, labels: item.expected.changes };
}

describe('framework rule option drift corpus v1', () => {
  it('scores retained changes per PR and counts only completed comparisons as coverage', () => {
    expect(corpus.version).toBe(1);
    const defects: string[] = [];
    const clean: string[] = [];
    const unavailable: string[] = [];
    const totals = { truePositives: 0, falsePositives: 0, misses: 0 };

    for (const item of corpus.cases) {
      const { id, expected } = item;
      const result = replay(item);
      if (result.status === 'unavailable') {
        expect(result, id).toStrictEqual(expected);
        unavailable.push(id);
        continue;
      }
      expect(result.status, id).toBe('compared');
      if (expected.status !== 'compared') throw new Error(`Unexpected comparison for ${id}`);
      // Keep scoring the whole corpus even when an individual attribution fails.
      expect.soft(result, id).toStrictEqual({
        ...expected,
        before: { source: 'platform', configurationRef: 'platform-v1' },
        after: { source: 'platform', configurationRef: 'platform-v2' },
        excluded: [],
      });
      if (expected.changes.length === 0) {
        expect(result.unchangedCount, id).toBeGreaterThan(0);
        clean.push(id);
      } else {
        defects.push(id);
      }
      const counts = score(expected.changes, result.changes);
      totals.truePositives += counts.truePositives;
      totals.falsePositives += counts.falsePositives;
      totals.misses += counts.misses;
    }

    expect(defects.sort()).toEqual([
      'fork-platform-only',
      'missing-vs-null',
      'ordered-array-override',
    ]);
    expect(clean.sort()).toEqual(['equivalent-object-keys', 'severity-only']);
    expect(unavailable).toEqual(['mismatched-execution']);
    expect(metrics(totals)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('keeps the change on the same override when either file order is shuffled', () => {
    const { item, labels } = overrideCase();
    const { before, after } = item;
    const reversedBefore = { ...before, entries: before.entries.toReversed() };
    const reversedAfter = { ...after, entries: after.entries.toReversed() };
    expect(labels).toMatchObject([{ file: 'src/Checkout.vue' }]);
    for (const { entries } of [before, after]) {
      expect(entries.map(({ file }) => file).sort()).toEqual([
        'src/Checkout.vue',
        'src/Profile.vue',
      ]);
    }
    const original = replay(item);
    expect(original).toMatchObject({ status: 'compared', changes: labels, unchangedCount: 1 });
    expect(replay({ ...item, before: reversedBefore })).toStrictEqual(original);
    expect(replay({ ...item, after: reversedAfter })).toStrictEqual(original);
    expect(replay({ ...item, before: reversedBefore, after: reversedAfter })).toStrictEqual(
      original,
    );
  });

  it('charges a wrong file, plugin or rule as both an extra and a miss, and counts duplicates', () => {
    const { item, labels } = overrideCase();
    const result = replay(item);
    if (result.status !== 'compared') throw new Error('Expected a complete comparison');
    for (const wrong of [
      { file: 'src/Profile.vue' },
      { plugin: 'other' },
      { ruleId: 'vue/other' },
    ]) {
      const wrongLabels = labels.map((label) => ({ ...label, ...wrong }));
      expect(metrics(score(wrongLabels, result.changes))).toEqual({
        truePositives: 0,
        falsePositives: 1,
        misses: 1,
        precision: 0,
        recall: 0,
      });
    }
    expect(metrics(score(labels, [...result.changes, ...result.changes]))).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
