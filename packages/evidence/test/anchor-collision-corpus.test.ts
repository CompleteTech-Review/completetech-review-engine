import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { analyzeDocAnchorCollisions, type DocAnchorFile } from '../src/doc-anchor-collisions.js';

type AnchorLocation = {
  readonly line: number;
};

type CollisionObservation = {
  readonly caseId: string;
  readonly path: string;
  readonly id: string;
  readonly locations: readonly AnchorLocation[];
};

type CorpusCase = {
  readonly id: string;
  readonly description: string;
  readonly files: readonly DocAnchorFile[];
};

type Corpus = {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly agentId: string;
  readonly scope: string;
  readonly cases: readonly CorpusCase[];
};

type ExpectedCollision = {
  readonly path: string;
  readonly id: string;
  readonly locations: readonly AnchorLocation[];
};

type LabelCase = {
  readonly caseId: string;
  readonly collisions: readonly ExpectedCollision[];
  readonly unavailableFiles: readonly string[];
};

type LabelSet = {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly agentId: string;
  readonly description: string;
  readonly cases: readonly LabelCase[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/anchor-collision-corpus-v1/corpus.json', import.meta.url),
);
const labelsPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/anchor-collision-corpus-v1/labels.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'seeded-same-page-and-cross-page-repeat',
  'suffixed-and-duplicate-observations',
  'unavailable-inventory-alongside-known-clean',
  'corrected-revision',
  'clean-heading-rename',
  'clean-new-page-reusing-common-headings',
  'seeded-mixed-collision-and-unavailable',
] as const;

function collisionKey(observation: CollisionObservation): string {
  return JSON.stringify([
    observation.caseId,
    observation.path,
    observation.id,
    observation.locations.map((location) => location.line),
  ]);
}

function validateCaseIds(
  corpusCases: readonly CorpusCase[],
  labelCases: readonly LabelCase[],
  requiredIds: readonly string[] = REQUIRED_CASE_IDS,
): void {
  const corpusIds = corpusCases.map((entry) => entry.id);
  const labelIds = labelCases.map((entry) => entry.caseId);

  if (new Set(corpusIds).size !== corpusIds.length) {
    throw new Error('duplicate case ID in corpus');
  }
  if (new Set(labelIds).size !== labelIds.length) {
    throw new Error('duplicate case ID in labels');
  }

  const expectedSorted = [...requiredIds].sort();
  if (JSON.stringify([...corpusIds].sort()) !== JSON.stringify(expectedSorted)) {
    throw new Error('missing or unexpected case ID in corpus');
  }
  if (JSON.stringify([...labelIds].sort()) !== JSON.stringify(expectedSorted)) {
    throw new Error('missing or unexpected case ID in labels');
  }
}

function scoreOneToOne(
  expected: readonly CollisionObservation[],
  actual: readonly CollisionObservation[],
  unscoredCases: readonly string[],
) {
  const remaining = expected.map(collisionKey);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(collisionKey(observation));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
    unscoredCount: unscoredCases.length,
    unscoredCases: [...unscoredCases].sort(),
  };
}

function loadFixtures(): { corpus: Corpus; labels: LabelSet } {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  const labels = JSON.parse(readFileSync(labelsPath, 'utf8')) as LabelSet;

  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('anchor-collision-corpus-v1');
  expect(corpus.agentId).toBe('docsmith');
  expect(corpus.scope).toMatch(/no slug rules are derived/i);
  expect(corpus.scope).toMatch(/cannot establish an approved floor/i);

  expect(labels.schemaVersion).toBe(1);
  expect(labels.corpusId).toBe('anchor-collision-corpus-v1');
  expect(labels.agentId).toBe('docsmith');

  validateCaseIds(corpus.cases, labels.cases);
  return { corpus, labels };
}

function observeCollisions(
  caseId: string,
  result: ReturnType<typeof analyzeDocAnchorCollisions>,
): { collisions: CollisionObservation[]; unavailableFiles: string[] } {
  const collisions: CollisionObservation[] = [];
  const unavailableFiles: string[] = [];
  for (const file of result.files) {
    if (file.status === 'unavailable') {
      unavailableFiles.push(file.path);
      continue;
    }
    for (const collision of file.collisions) {
      collisions.push({
        caseId,
        path: file.path,
        id: collision.id,
        locations: collision.locations,
      });
    }
  }
  return { collisions, unavailableFiles };
}

describe('DocSmith anchor collision corpus v1', () => {
  it('runs analyzeDocAnchorCollisions on every fixture and scores exact matches once each', () => {
    const { corpus, labels } = loadFixtures();
    const labelByCaseId = new Map(labels.cases.map((entry) => [entry.caseId, entry]));

    const expectedAll: CollisionObservation[] = [];
    const actualAll: CollisionObservation[] = [];
    const expectedUnavailableAll: string[] = [];
    const actualUnavailableAll: string[] = [];

    for (const entry of corpus.cases) {
      const expected = labelByCaseId.get(entry.id)!;
      const result = analyzeDocAnchorCollisions({ files: entry.files });
      const observed = observeCollisions(entry.id, result);

      expect(observed.unavailableFiles, `${entry.id}: unavailable files`).toEqual(
        [...expected.unavailableFiles].sort(),
      );

      const expectedCaseCollisions: CollisionObservation[] = expected.collisions.map(
        (collision) => ({ caseId: entry.id, ...collision }),
      );
      const caseScore = scoreOneToOne(
        expectedCaseCollisions,
        observed.collisions,
        observed.unavailableFiles,
      );
      expect(caseScore, `${entry.id}: exact collision score`).toEqual({
        truePositives: expectedCaseCollisions.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: expectedCaseCollisions.length,
        recallDenominator: expectedCaseCollisions.length,
        precision: expectedCaseCollisions.length > 0 ? 1 : null,
        recall: expectedCaseCollisions.length > 0 ? 1 : null,
        unscoredCount: expected.unavailableFiles.length,
        unscoredCases: [...expected.unavailableFiles].sort(),
      });

      expectedAll.push(...expectedCaseCollisions);
      actualAll.push(...observed.collisions);
      expectedUnavailableAll.push(
        ...expected.unavailableFiles.map((file) => `${entry.id}:${file}`),
      );
      actualUnavailableAll.push(...observed.unavailableFiles.map((file) => `${entry.id}:${file}`));
    }

    const total = scoreOneToOne(expectedAll, actualAll, actualUnavailableAll);
    expect(total).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
      unscoredCount: 2,
      unscoredCases: [
        'seeded-mixed-collision-and-unavailable:docs/generated.md',
        'unavailable-inventory-alongside-known-clean:docs/incomplete.md',
      ],
    });
    expect(actualUnavailableAll.sort()).toEqual(expectedUnavailableAll.sort());
  });

  it('rejects missing or repeated case IDs in corpus or labels', () => {
    const { corpus, labels } = loadFixtures();

    expect(() => validateCaseIds(corpus.cases.slice(1), labels.cases)).toThrow(
      'missing or unexpected case ID in corpus',
    );
    expect(() => validateCaseIds(corpus.cases, labels.cases.slice(1))).toThrow(
      'missing or unexpected case ID in labels',
    );
    expect(() => validateCaseIds([...corpus.cases, corpus.cases[0]!], labels.cases)).toThrow(
      'duplicate case ID in corpus',
    );
    expect(() => validateCaseIds(corpus.cases, [...labels.cases, labels.cases[0]!])).toThrow(
      'duplicate case ID in labels',
    );
  });

  it('consumes each expected match once and detects wrong labels', () => {
    const { corpus, labels } = loadFixtures();
    const entry = corpus.cases.find(
      (item) => item.id === 'seeded-same-page-and-cross-page-repeat',
    )!;
    const expected = labels.cases
      .find((item) => item.caseId === entry.id)!
      .collisions.map((collision) => ({ caseId: entry.id, ...collision }));
    const actual = observeCollisions(
      entry.id,
      analyzeDocAnchorCollisions({ files: entry.files }),
    ).collisions;

    // Repeating an identical actual collision must count the duplicate as a false positive.
    expect(scoreOneToOne(expected, [...actual, actual[0]!], [])).toMatchObject({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 2 / 3,
      recall: 1,
      unscoredCount: 0,
    });

    // Mutating an expected ID or contributing line must register as a miss and an extra observation.
    const wrongIdLabel: CollisionObservation[] = expected.map((item, index) =>
      index === 0 ? { ...item, id: 'wrong-id' } : item,
    );
    expect(scoreOneToOne(wrongIdLabel, actual, [])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
      unscoredCount: 0,
    });

    const wrongLineLabel: CollisionObservation[] = expected.map((item, index) =>
      index === 0 ? { ...item, locations: [{ line: 4 }, { line: 12 }, { line: 19 }] } : item,
    );
    expect(scoreOneToOne(wrongLineLabel, actual, [])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
      unscoredCount: 0,
    });
  });

  it('keeps expected labels separate from computed analyzer output', () => {
    const { corpus } = loadFixtures();
    for (const entry of corpus.cases) {
      expect(Object.keys(entry).sort()).toEqual(['description', 'files', 'id']);
    }
  });
});
