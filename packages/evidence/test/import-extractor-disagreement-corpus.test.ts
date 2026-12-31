import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareImportExtractorAgreement,
  IMPORT_EXTRACTOR_AGREEMENT_VERSION,
  type ImportExtractorAgreement,
  type ImportExtractorAgreementInput,
  type ImportExtractorUnavailableReason,
} from '../src/import-extractor-agreement.js';

type Differences = Pick<ImportExtractorAgreement, 'missingModules' | 'missingEdges'>;
type Pair = { id: string; input: ImportExtractorAgreementInput };
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  adapterVersion: string;
  cases: (Pair & { expected: Differences })[];
  unavailableCases: (Pair & { unavailableReasons: ImportExtractorUnavailableReason[] })[];
};

const path = new URL(
  '../../../fixtures/evaluation/import-extractor-disagreement-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as Corpus;

function replay({ id, input }: Pair) {
  const before = structuredClone(input);
  const result = compareImportExtractorAgreement(input);
  expect(input, id).toEqual(before);
  expect(result, id).toMatchObject({
    adapterVersion: corpus.adapterVersion,
    evidenceCeiling: 'static_tool',
    sources: ['dependency_cruiser', 'madge'],
    revision: input.revision,
    fileScope: input.fileScope.toSorted(),
  });
  return result;
}

function score(expected: string[], observed: string[]) {
  const remaining = [...expected];
  for (const key of observed) {
    const index = remaining.indexOf(key);
    if (index !== -1) remaining.splice(index, 1);
  }
  const tp = expected.length - remaining.length;
  return {
    tp,
    fp: observed.length - tp,
    fn: remaining.length,
    precision: observed.length ? tp / observed.length : null,
    recall: expected.length ? tp / expected.length : null,
  };
}

type Labels = { id: string; differences: Differences };

function moduleKeys(rows: Labels[]) {
  return rows.flatMap(({ id, differences }) =>
    differences.missingModules.map(({ module, missingFrom }) =>
      JSON.stringify([id, module, missingFrom]),
    ),
  );
}

function edgeKeys(rows: Labels[]) {
  return rows.flatMap(({ id, differences }) =>
    differences.missingEdges.map(({ source, target, missingFrom }) =>
      JSON.stringify([id, source, target, missingFrom]),
    ),
  );
}

function observations() {
  return corpus.cases.map((entry) => {
    const result = replay(entry);
    expect(result.available, entry.id).toBe(true);
    expect(result.unavailableReasons, entry.id).toEqual([]);
    return { id: entry.id, differences: result };
  });
}

const labels = corpus.cases.map(({ id, expected }) => ({ id, differences: expected }));

describe('ArchGuard import extractor disagreement corpus v1', () => {
  it('pins the adapter and the two case populations', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('import-extractor-disagreement-corpus-v1');
    expect(corpus.adapterVersion).toBe(IMPORT_EXTRACTOR_AGREEMENT_VERSION);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'duplicate-references',
      'equal-count-swapped-targets',
      'isolated-module-omitted',
      'omitted-module-and-edges',
      'reordered-match',
      'reversed-cycle-edge',
    ]);
    expect(corpus.unavailableCases.map(({ id }) => id).sort()).toEqual([
      'cruiser-incomplete',
      'cruiser-missing-report-module',
      'cruiser-unresolved',
      'madge-incomplete',
      'madge-unresolved',
      'revision-mismatch',
    ]);
  });

  it('matches directional module and edge identities separately across complete pairs', () => {
    const actual = observations();
    expect(score(moduleKeys(labels), moduleKeys(actual))).toEqual({
      tp: 2,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(edgeKeys(labels), edgeKeys(actual))).toEqual({
      tp: 8,
      fp: 0,
      fn: 0,
      precision: 1,
      recall: 1,
    });
  });

  it.each(corpus.cases)('preserves the comparison when reordering $id', ({ input }) => {
    const { dependencyCruiser, madge } = input;
    const reordered = {
      ...input,
      fileScope: input.fileScope.toReversed(),
      dependencyCruiser: {
        ...dependencyCruiser,
        repositoryFiles: dependencyCruiser.repositoryFiles.toReversed(),
        modules: dependencyCruiser.modules.toReversed().map(({ source, dependencies }) => ({
          source,
          dependencies: dependencies.toReversed(),
        })),
      },
      madge: {
        ...madge,
        adjacency: Object.fromEntries(
          Object.entries(madge.adjacency)
            .reverse()
            .map(([source, targets]) => [source, targets.toReversed()]),
        ),
      },
    };
    expect(compareImportExtractorAgreement(reordered)).toEqual(
      compareImportExtractorAgreement(input),
    );
  });

  it('counts a mislabeled side as one miss and one extra even with identical endpoints', () => {
    const altered = structuredClone(labels);
    const cycle = altered.find(({ id }) => id === 'reversed-cycle-edge')!;
    cycle.differences = {
      ...cycle.differences,
      missingEdges: cycle.differences.missingEdges.map((edge) =>
        edge.missingFrom === 'madge' ? { ...edge, missingFrom: 'dependency_cruiser' } : edge,
      ),
    };
    expect(score(edgeKeys(altered), edgeKeys(observations()))).toEqual({
      tp: 7,
      fp: 1,
      fn: 1,
      precision: 7 / 8,
      recall: 7 / 8,
    });
  });

  it('consumes each module label once even when an observation repeats', () => {
    const actual = moduleKeys(observations());
    expect(score(moduleKeys(labels), [...actual, actual[0]!])).toEqual({
      tp: 2,
      fp: 1,
      fn: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });

  it.each(corpus.unavailableCases)('withholds differences for $id', (entry) => {
    const result = replay(entry);
    expect(result.available).toBe(false);
    expect(result.unavailableReasons).toEqual(entry.unavailableReasons);
    expect(result.missingModules).toEqual([]);
    expect(result.missingEdges).toEqual([]);
  });
});
