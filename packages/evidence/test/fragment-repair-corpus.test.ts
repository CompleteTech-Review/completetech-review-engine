import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  suggestDocLinkFragmentRenames,
  type DocLinkFragmentRenameSnapshot,
} from '../src/doc-link-fragment-renames.js';
import { validateInternalDocLinks } from '../src/internal-doc-links.js';

type Expected =
  | { occurrenceId: string; status: 'suggested'; destination: string; incomplete?: false }
  | { occurrenceId: string; status: 'unresolved'; reason: string; incomplete?: boolean };
type Case = {
  id: string;
  description: string;
  base: DocLinkFragmentRenameSnapshot;
  head: DocLinkFragmentRenameSnapshot;
  expected: Expected[];
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  helperVersion: string;
  scope: string;
  cases: Case[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/fragment-repair-corpus-v1/corpus.json', import.meta.url),
);

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('fragment-repair-corpus-v1');
  expect(corpus.helperVersion).toBe('1.0.0');
  expect(corpus.cases.map(({ id }) => id)).toEqual(['paired-fragment-repair']);
  return corpus;
}

function observe(item: Case) {
  return suggestDocLinkFragmentRenames({ base: item.base, head: item.head }).diagnostics.map(
    (diagnostic) =>
      diagnostic.status === 'suggested'
        ? {
            occurrenceId: diagnostic.occurrenceId,
            status: diagnostic.status,
            destination: diagnostic.suggestedDestination,
          }
        : {
            occurrenceId: diagnostic.occurrenceId,
            status: diagnostic.status,
            reason: diagnostic.reason,
          },
  );
}

function scoreSuggestions(expected: readonly Expected[], actual: ReturnType<typeof observe>) {
  const completeExpected = expected.filter(
    (label): label is Extract<Expected, { status: 'suggested' }> =>
      !label.incomplete && label.status === 'suggested',
  );
  const completeIds = new Set(
    expected.filter((label) => !label.incomplete).map((x) => x.occurrenceId),
  );
  const actualComplete = actual.filter(
    (label) => completeIds.has(label.occurrenceId) && label.status === 'suggested',
  );
  const remaining = completeExpected.map((label) => JSON.stringify(label));
  let truePositives = 0;
  for (const label of actualComplete) {
    const index = remaining.indexOf(JSON.stringify(label));
    if (index >= 0) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    falsePositives: actualComplete.length - truePositives,
    falseNegatives: remaining.length,
    precision: actualComplete.length ? truePositives / actualComplete.length : null,
    recall: completeExpected.length ? truePositives / completeExpected.length : null,
  };
}

function revalidateSuggestions(item: Case, actual: ReturnType<typeof observe>) {
  const headLinks = new Map(item.head.links.map((link) => [link.occurrenceId, link]));
  const files = item.head.files.map((file) =>
    file.anchors === undefined
      ? { path: file.path }
      : { path: file.path, anchors: [...file.anchors] },
  );
  for (const diagnostic of actual) {
    if (diagnostic.status !== 'suggested') continue;
    const original = headLinks.get(diagnostic.occurrenceId);
    expect(original, diagnostic.occurrenceId).toBeDefined();
    expect(
      validateInternalDocLinks({
        files,
        links: [{ ...original!, destination: diagnostic.destination }],
      }).diagnostics,
      diagnostic.occurrenceId,
    ).toEqual([]);
  }
}

describe('fragment repair corpus v1', () => {
  it('matches every occurrence destination or unresolved reason and revalidates suggestions', () => {
    const corpus = loadCorpus();
    let expectedSuggestions = 0;
    let actualSuggestions = 0;
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;
    let incomplete = 0;

    for (const item of corpus.cases) {
      const actual = observe(item);
      const expectedComparable = item.expected
        .map(({ incomplete: _incomplete, ...label }) => label)
        .sort((left, right) => left.occurrenceId.localeCompare(right.occurrenceId));
      expect(actual, item.id).toEqual(expectedComparable);
      revalidateSuggestions(item, actual);

      const scores = scoreSuggestions(item.expected, actual);
      truePositives += scores.truePositives;
      falsePositives += scores.falsePositives;
      falseNegatives += scores.falseNegatives;
      expectedSuggestions += item.expected.filter(
        (x) => x.status === 'suggested' && !x.incomplete,
      ).length;
      actualSuggestions += actual.filter((x) => x.status === 'suggested').length;
      incomplete += item.expected.filter((x) => x.incomplete).length;
    }

    expect({
      truePositives,
      falsePositives,
      falseNegatives,
      precision: truePositives / actualSuggestions,
      recall: truePositives / expectedSuggestions,
    }).toEqual({
      truePositives: 6,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(incomplete).toBe(1);
  });

  it('does not credit a syntactically valid suggestion aimed at another head destination', () => {
    const item = loadCorpus().cases[0]!;
    const actual = observe(item);
    revalidateSuggestions(item, actual);
    const wrong = actual.map((label) =>
      label.occurrenceId === 'moved-target' && label.status === 'suggested'
        ? { ...label, destination: 'other.md#elsewhere' }
        : label,
    );
    const moved = wrong.find((label) => label.occurrenceId === 'moved-target');
    expect(moved?.status).toBe('suggested');
    expect(
      validateInternalDocLinks({
        files: item.head.files.map((file) => ({ path: file.path, anchors: file.anchors ?? [] })),
        links: [
          {
            sourcePath: 'docs/current/index.md',
            line: 7,
            destination: 'other.md#elsewhere',
          },
        ],
      }).diagnostics,
    ).toEqual([]);
    expect(scoreSuggestions(item.expected, wrong)).toEqual({
      truePositives: 5,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });
});
