import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinRowLinkRetargeting,
  GHERKIN_ROW_LINK_RETARGETING_VERSION,
  type GherkinRetainedRowTarget,
} from '../src/gherkin-row-link-retargeting.js';

type Result = ReturnType<typeof analyzeGherkinRowLinkRetargeting>;
type Case = {
  id: string;
  outcome: 'regression' | 'clean' | 'inconclusive';
  input: Parameters<typeof analyzeGherkinRowLinkRetargeting>[0];
  expected: Pick<
    Result,
    'beforeCoverage' | 'afterCoverage' | 'lostExampleRequirements' | 'unmatchedCorrespondences'
  > & {
    retainedTargets: GherkinRetainedRowTarget[];
  };
};

const file = new URL(
  '../../../fixtures/evaluation/example-requirement-exchanges-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(file, 'utf8')) as {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  cases: Case[];
};

function score<T>(expected: readonly T[], observed: readonly T[]) {
  const remaining = [...expected];
  let hits = 0;
  for (const item of observed) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, item));
    if (index < 0) continue;
    remaining.splice(index, 1);
    hits++;
  }
  return {
    hits,
    extras: observed.length - hits,
    misses: remaining.length,
    precision: observed.length ? hits / observed.length : null,
    recall: expected.length ? hits / expected.length : null,
  };
}

// Both sides of every exchange still have coverage, so each change belongs
// to one labeled requirement. A clean move has only retained labels.
function replay({ input, expected }: Case) {
  const result = analyzeGherkinRowLinkRetargeting(input);
  const labels = {
    removed: expected.lostExampleRequirements.flatMap((loss) => loss.lostExamples),
    added: expected.lostExampleRequirements.flatMap((loss) => loss.gainedExamples),
    retained: expected.retainedTargets,
    losses: expected.lostExampleRequirements,
  };
  const actual = {
    removed: result.removedTargets,
    added: result.addedTargets,
    retained: result.comparisons.flatMap((pair) => pair.retained),
    losses: result.lostExampleRequirements,
  };
  return { result, labels, actual };
}

const groups = ['removed', 'added', 'retained', 'losses'] as const;

function caseById(id: string) {
  const entry = corpus.cases.find((item) => item.id === id);
  if (!entry) throw new Error(`Missing case ${id}`);
  return entry;
}

describe('SpecTrace example requirement exchanges v1', () => {
  it('pins the corpus and keeps uncertain cases separate from clean moves', () => {
    expect(corpus).toMatchObject({
      schemaVersion: 1,
      corpusId: 'example-requirement-exchanges-corpus-v1',
      agentId: 'spectrace',
      checkerVersion: GHERKIN_ROW_LINK_RETARGETING_VERSION,
    });
    const ids = (outcome: Case['outcome']) =>
      corpus.cases
        .filter((entry) => entry.outcome === outcome)
        .map(({ id }) => id)
        .sort();
    expect(corpus.cases).toHaveLength(7);
    expect(ids('regression')).toEqual(['balanced-exchange', 'identical-exchange']);
    expect(ids('clean')).toEqual(['block-move', 'identical-move']);
    expect(ids('inconclusive')).toEqual(['inventory-unavailable', 'no-pairings', 'unmatched-row']);
  });

  it('isolates the effect of correspondence on otherwise identical pickup revisions', () => {
    const { before, after } = caseById('identical-exchange').input;
    for (const revision of [before, after]) {
      const rows = revision.outlines.flatMap((outline) =>
        outline.examples.flatMap((block) => block.rows.map((row) => row.cells)),
      );
      expect(rows).toEqual([
        ['central', '1'],
        ['central', '1'],
      ]);
    }
    for (const id of ['identical-move', 'no-pairings', 'unmatched-row']) {
      expect(caseById(id).input.before).toStrictEqual(before);
      expect(caseById(id).input.after).toStrictEqual(after);
    }
    expect(caseById('no-pairings').input.correspondences).toEqual([]);
  });

  it.each(corpus.cases)('checks exact row and requirement evidence for $id', (entry) => {
    const { expected, input } = entry;
    const { result, labels, actual } = replay(entry);
    expect(result.version).toBe(corpus.checkerVersion);
    const complete = entry.id !== 'inventory-unavailable';
    expect(result.beforeInventoryComplete).toBe(complete);
    expect(result.afterInventoryComplete).toBe(complete);
    expect(result.beforeCoverage).toStrictEqual(expected.beforeCoverage);
    expect(result.afterCoverage).toStrictEqual(expected.afterCoverage);
    expect(result.ambiguousMappings).toStrictEqual([]);
    expect(result.unmatchedCorrespondences).toStrictEqual(expected.unmatchedCorrespondences);
    expect(result.comparisons).toHaveLength(
      input.correspondences.length - expected.unmatchedCorrespondences.length,
    );
    expect(actual).toStrictEqual(labels);

    // Check the per-pair view too. A correct global list can hide a change
    // attached to the wrong comparison when two rows have the same values.
    const pairs = [...labels.removed, ...labels.retained];
    expect(result.comparisons).toHaveLength(pairs.length);
    for (const { before, after } of pairs) {
      const belongs = (item: { before: typeof before; after: typeof after }) =>
        isDeepStrictEqual(before, item.before) && isDeepStrictEqual(after, item.after);
      expect(result.comparisons).toContainEqual({
        before,
        after,
        removed: labels.removed.filter(belongs),
        added: labels.added.filter(belongs),
        retained: labels.retained.filter(belongs),
        evidenceLevel: 'model_inferred',
      });
    }
    if (entry.outcome === 'clean') {
      expect(actual.losses).toStrictEqual([]);
      expect(actual.retained.length).toBeGreaterThan(0);
    }
    if (entry.outcome === 'regression') {
      expect(actual.losses).toHaveLength(2);
      for (const loss of actual.losses) {
        expect(loss.beforeUsableRowCount).toBe(loss.afterUsableRowCount);
        expect(loss.lostExamples).toHaveLength(1);
        expect(loss.gainedExamples).toHaveLength(1);
      }
    }
  });

  it('measures exact labels once within their own scored case', () => {
    const scored = corpus.cases.filter((entry) => entry.outcome !== 'inconclusive');
    const runs = scored.map((entry) => ({ id: entry.id, ...replay(entry) }));
    const counts = { removed: 4, added: 4, retained: 8, losses: 4 };
    for (const group of groups) {
      const records = (side: 'labels' | 'actual') =>
        runs.flatMap((run) => run[side][group].map((item) => ({ caseId: run.id, item })));
      expect(score(records('labels'), records('actual')), group).toEqual({
        hits: counts[group],
        extras: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    }
  });

  it('counts a sibling row as a miss and an extra and consumes each label once', () => {
    const { labels, actual } = replay(caseById('balanced-exchange'));
    // Line 32 is the retained coast row in the very same block as islands (33).
    const wrong = labels.removed.map((item) =>
      item.after.rowLine === 33 ? { ...item, after: { ...item.after, rowLine: 32 } } : item,
    );
    expect(score(wrong, actual.removed)).toEqual({
      hits: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
    expect(score(labels.removed, [...actual.removed, actual.removed[0]!])).toEqual({
      hits: 2,
      extras: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
