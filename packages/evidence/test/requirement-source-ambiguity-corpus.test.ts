import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { correlateRequirementScenarioCoverage } from '../src/requirement-scenario-coverage.js';

interface Target {
  readonly kind: 'issue' | 'project_requirement';
  readonly identifier: string;
  readonly source?: string;
}

interface Revision {
  readonly inventoryComplete: boolean;
  readonly scenarios: Parameters<typeof correlateRequirementScenarioCoverage>[0]['scenarios'];
  readonly authorizedTargets: Target[];
}

type Label = Target;

interface CorpusCase {
  readonly id: string;
  readonly before: Revision;
  readonly after: Revision;
  readonly expected: {
    readonly before: ReturnType<typeof correlateRequirementScenarioCoverage>['targets'];
    readonly after: ReturnType<typeof correlateRequirementScenarioCoverage>['targets'];
  };
  readonly expectedNewUnreferenced: readonly Label[];
}

const corpus = JSON.parse(
  readFileSync(
    resolve(
      import.meta.dirname,
      '../../../fixtures/evaluation/requirement-source-ambiguity-corpus-v1/corpus.json',
    ),
    'utf8',
  ),
) as { readonly version: number; readonly cases: readonly CorpusCase[] };

const targetKey = (target: Target) =>
  JSON.stringify([target.kind, target.identifier, target.source ?? null]);

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = new Map<string, number>();
  for (const label of expected) {
    const key = targetKey(label);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let truePositives = 0;
  let falsePositives = 0;
  for (const label of actual) {
    const key = targetKey(label);
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      truePositives++;
      remaining.set(key, count - 1);
    } else {
      falsePositives++;
    }
  }
  const falseNegatives = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return { truePositives, falsePositives, falseNegatives };
}

describe('requirement source ambiguity evaluation corpus', () => {
  it('replays both revisions with exact outcomes and scores only supported new gaps', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'conflict-disappears-and-reference-is-lost',
      'partial-scan-keeps-absence-unknown',
    ]);

    const actualLabels: Label[] = [];
    const expectedLabels: Label[] = [];
    for (const testCase of corpus.cases) {
      const before = correlateRequirementScenarioCoverage(testCase.before);
      const after = correlateRequirementScenarioCoverage(testCase.after);
      expect(before.version, `${testCase.id}: before version`).toBe('1.0.0');
      expect(after.version, `${testCase.id}: after version`).toBe('1.0.0');
      expect(before.targets, `${testCase.id}: before`).toEqual(testCase.expected.before);
      expect(after.targets, `${testCase.id}: after`).toEqual(testCase.expected.after);

      const supported = testCase.before.inventoryComplete && testCase.after.inventoryComplete;
      const beforeByKey = new Map(before.targets.map((target) => [targetKey(target), target]));
      const newUnreferenced = supported
        ? after.targets
            .filter((target) => {
              const previous = beforeByKey.get(targetKey(target));
              return target.status === 'unreferenced' && previous?.status === 'referenced';
            })
            .map(({ kind, identifier, source }) => ({
              kind,
              identifier,
              ...(source === undefined ? {} : { source }),
            }))
        : [];
      actualLabels.push(...newUnreferenced);
      expectedLabels.push(...testCase.expectedNewUnreferenced);
      expect(score(newUnreferenced, testCase.expectedNewUnreferenced), testCase.id).toEqual({
        truePositives: testCase.expectedNewUnreferenced.length,
        falsePositives: 0,
        falseNegatives: 0,
      });
    }

    expect(score(actualLabels, expectedLabels)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
    });
  });

  it('counts missed and spurious labels as evaluation failures', () => {
    const expected = [
      { kind: 'project_requirement', identifier: 'acme/roadmap/REQ-7', source: 'roadmap-item' },
    ] satisfies readonly Label[];
    const missed = score([], expected);
    const spurious = score(
      [{ kind: 'issue', identifier: 'acme/shop#42', source: 'linked-issue' }],
      expected,
    );
    expect(missed).toEqual({ truePositives: 0, falsePositives: 0, falseNegatives: 1 });
    expect(spurious).toEqual({ truePositives: 0, falsePositives: 1, falseNegatives: 1 });
    expect(missed.falseNegatives + missed.falsePositives).toBeGreaterThan(0);
    expect(spurious.falseNegatives + spurious.falsePositives).toBeGreaterThan(0);
  });
});
