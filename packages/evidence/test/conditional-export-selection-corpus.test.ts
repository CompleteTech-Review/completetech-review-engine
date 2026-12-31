import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareReleaseConditionOrderChange,
  type ReleaseConditionOrderSnapshot,
  type ReleaseConditionConsumerProfile,
  type ReleaseConditionOrderSwitch,
} from '../src/release-condition-order-change.js';

type CorpusCase = {
  id: string;
  description: string;
  before: ReleaseConditionOrderSnapshot;
  after: ReleaseConditionOrderSnapshot;
  consumers: ReleaseConditionConsumerProfile[];
  labels: { switches: ReleaseConditionOrderSwitch[]; unavailable: boolean };
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/conditional-export-selection-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; packageName: string; subpath: string; cases: CorpusCase[] };

function observe(example: CorpusCase, consumers = example.consumers) {
  const result = compareReleaseConditionOrderChange({
    packageName: corpus.packageName,
    subpath: corpus.subpath,
    before: example.before,
    after: example.after,
    consumers,
  });
  return {
    switches: result.switches,
    unavailable: result.status === 'inconclusive',
  };
}

function oneToOneMatch(
  expected: readonly ReleaseConditionOrderSwitch[],
  actual: readonly ReleaseConditionOrderSwitch[],
): boolean {
  if (expected.length !== actual.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = JSON.stringify(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const item of actual) {
    const key = JSON.stringify(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

function score(cases: readonly CorpusCase[]) {
  let truePositives = 0;
  let falsePositives = 0;
  let falseNegatives = 0;
  for (const example of cases) {
    const remaining = new Map<string, number>();
    for (const label of example.labels.switches) {
      const key = JSON.stringify(label);
      remaining.set(key, (remaining.get(key) ?? 0) + 1);
    }
    for (const actual of observe(example).switches) {
      const key = JSON.stringify(actual);
      const count = remaining.get(key) ?? 0;
      if (count === 0) falsePositives++;
      else {
        truePositives++;
        if (count === 1) remaining.delete(key);
        else remaining.set(key, count - 1);
      }
    }
    falseNegatives += [...remaining.values()].reduce((sum, count) => sum + count, 0);
  }
  return { truePositives, falsePositives, falseNegatives };
}

const expectedCaseIds = [
  'default-first-profile-switches-and-controls',
  'default-middle-semantic-precedence',
  'default-last-same-file-is-not-switch',
  'missing-target-is-unavailable',
  'unresolved-nesting-is-unavailable',
  'partial-inventory-is-unavailable',
];

describe('conditional export selection fictional corpus', () => {
  it('matches independent complete switch identities and is independent of profile order', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());
    for (const example of corpus.cases) {
      const actual = observe(example);
      expect(
        oneToOneMatch(example.labels.switches, actual.switches),
        `${example.id}: selected condition and file identities must match one to one`,
      ).toBe(true);
      expect(actual.unavailable, `${example.id}: inventory availability`).toBe(
        example.labels.unavailable,
      );
      expect(
        observe(example, [...example.consumers].reverse()),
        `${example.id}: reordering consumer profiles must not change outcomes`,
      ).toEqual(actual);
    }
    expect(
      corpus.cases.find(({ id }) => id === 'default-middle-semantic-precedence')!.labels.switches,
    ).toHaveLength(3);
  });

  it('scores local precision and recall separately and rejects a corrupted identity as an extra and miss', () => {
    const measured = corpus.cases.filter(({ labels }) => !labels.unavailable);
    const unavailable = corpus.cases.filter(({ labels }) => labels.unavailable);
    expect(score(measured)).toEqual({ truePositives: 6, falsePositives: 0, falseNegatives: 0 });

    const first = measured[0]!;
    const original = first.labels.switches[0]!;
    const corrupted: CorpusCase = {
      ...first,
      labels: {
        ...first.labels,
        switches: [
          { ...original, after: { ...original.after, targetPath: 'dist/wrong.js' } },
          ...first.labels.switches.slice(1),
        ],
      },
    };
    expect(oneToOneMatch(corrupted.labels.switches, observe(first).switches)).toBe(false);
    expect(score([corrupted])).toEqual({ truePositives: 1, falsePositives: 1, falseNegatives: 1 });
    expect(unavailable.map(({ id }) => id)).toEqual([
      'missing-target-is-unavailable',
      'unresolved-nesting-is-unavailable',
      'partial-inventory-is-unavailable',
    ]);
  });
});
