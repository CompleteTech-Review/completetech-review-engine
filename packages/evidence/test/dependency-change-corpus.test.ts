import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DEPENDENCY_REVIEW_DELTA_VERSION,
  normalizeDependencyReviewDelta,
  type DependencyReviewBinding,
  type DependencyReviewInput,
  type NormalizedDependencyReviewDelta,
} from '../src/dependency-review-delta.js';

type ChangeLabel = NormalizedDependencyReviewDelta['changes'][number];
type ScoredChange = ChangeLabel & { readonly caseId: string };

type CorpusCase = {
  readonly id: string;
  readonly description: string;
  readonly trusted: DependencyReviewBinding;
  readonly input: DependencyReviewInput;
};

type Corpus = {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly agentId: string;
  readonly validatorVersion: string;
  readonly scope: string;
  readonly cases: readonly CorpusCase[];
};

type ExpectedLabel =
  | {
      readonly caseId: string;
      readonly status: 'complete';
      readonly binding: DependencyReviewBinding;
      readonly changes: readonly ChangeLabel[];
    }
  | {
      readonly caseId: string;
      readonly status: 'incomplete';
      readonly reason: string;
      readonly binding: DependencyReviewBinding;
      readonly changes: readonly ChangeLabel[];
    }
  | {
      readonly caseId: string;
      readonly status: 'rejected';
      readonly reason: string;
      readonly error: string;
    };

type ExpectedFile = {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly validatorVersion: string;
  readonly labels: readonly ExpectedLabel[];
};

type UnscoredCase = {
  readonly caseId: string;
  readonly status: 'incomplete' | 'rejected';
  readonly reason: string;
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/dependency-change-corpus-v1/corpus.json', import.meta.url),
);
const expectedPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/dependency-change-corpus-v1/expected.json',
    import.meta.url,
  ),
);

const REQUIRED_CASE_IDS = [
  'upgrade-pair-two-workspaces',
  'similar-names-separate-manifests',
  'corrected-revision',
  'clean-empty-comparison',
  'clean-independent-bump',
  'incomplete-response',
  'stale-head-binding',
  'stale-base-on-change',
] as const;

function changeKey(change: ScoredChange): string {
  return JSON.stringify([
    change.caseId,
    change.ecosystem,
    change.manifest,
    change.packageName,
    change.action,
    change.version,
    change.source,
  ]);
}

function assertExactCaseIds(
  expectedIds: readonly string[],
  actualIds: readonly string[],
  label: string,
): void {
  const seen = new Set<string>();
  for (const id of actualIds) {
    if (seen.has(id)) throw new Error(`duplicate ${label} case id: ${id}`);
    seen.add(id);
  }
  const required = new Set(expectedIds);
  for (const id of expectedIds) {
    if (!seen.has(id)) throw new Error(`missing ${label} case id: ${id}`);
  }
  for (const id of actualIds) {
    if (!required.has(id)) throw new Error(`unexpected ${label} case id: ${id}`);
  }
}

function scoreExactChanges(
  expected: readonly ScoredChange[],
  actual: readonly ScoredChange[],
  unscoredCases: readonly UnscoredCase[],
) {
  const remaining = expected.map(changeKey);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(changeKey(item));
    if (index < 0) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
    unscoredCount: unscoredCases.length,
    unscoredCases,
  };
}

function loadFixtures(): { corpus: Corpus; expected: ExpectedFile } {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  const expected = JSON.parse(readFileSync(expectedPath, 'utf8')) as ExpectedFile;

  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('dependency-change-corpus-v1');
  expect(corpus.agentId).toBe('supply-shield');
  expect(corpus.validatorVersion).toBe(DEPENDENCY_REVIEW_DELTA_VERSION);
  expect(corpus.scope).toMatch(/does not infer vulnerabilities/i);

  expect(expected.schemaVersion).toBe(1);
  expect(expected.corpusId).toBe('dependency-change-corpus-v1');
  expect(expected.validatorVersion).toBe(DEPENDENCY_REVIEW_DELTA_VERSION);

  const corpusIds = corpus.cases.map((entry) => entry.id);
  const labelIds = expected.labels.map((entry) => entry.caseId);
  assertExactCaseIds(REQUIRED_CASE_IDS, corpusIds, 'corpus');
  assertExactCaseIds(corpusIds, labelIds, 'expected label');

  return { corpus, expected };
}

describe('SupplyShield dependency-change corpus v1', () => {
  it('evaluates every versioned fixture, checks exact provenance, and excludes partial or rejected inputs from complete scores', () => {
    const { corpus, expected } = loadFixtures();
    const labelById = new Map(expected.labels.map((entry) => [entry.caseId, entry]));

    const expectedComplete: ScoredChange[] = [];
    const actualComplete: ScoredChange[] = [];
    const unscoredCases: UnscoredCase[] = [];

    for (const entry of corpus.cases) {
      const label = labelById.get(entry.id)!;

      if (label.status === 'rejected') {
        expect(() => normalizeDependencyReviewDelta(entry.trusted, entry.input), entry.id).toThrow(
          label.error,
        );
        unscoredCases.push({ caseId: entry.id, status: 'rejected', reason: label.reason });
        continue;
      }

      const result = normalizeDependencyReviewDelta(entry.trusted, entry.input);
      expect(result.validatorVersion, `${entry.id}: validatorVersion`).toBe(
        DEPENDENCY_REVIEW_DELTA_VERSION,
      );
      expect(result.binding, `${entry.id}: exact binding provenance`).toEqual(label.binding);
      expect(result.binding, `${entry.id}: trusted binding`).toEqual(entry.trusted);

      const observed = result.changes.map((change) => ({ caseId: entry.id, ...change }));
      const labeled = label.changes.map((change) => ({ caseId: entry.id, ...change }));

      if (label.status === 'incomplete') {
        expect(result.complete, `${entry.id}: incomplete flag`).toBe(false);
        expect(scoreExactChanges(labeled, observed, [])).toMatchObject({
          truePositives: labeled.length,
          falsePositives: 0,
          falseNegatives: 0,
        });
        unscoredCases.push({ caseId: entry.id, status: 'incomplete', reason: label.reason });
        continue;
      }

      expect(result.complete, `${entry.id}: complete flag`).toBe(true);
      expectedComplete.push(...labeled);
      actualComplete.push(...observed);
    }

    const report = scoreExactChanges(expectedComplete, actualComplete, unscoredCases);
    console.info('SupplyShield dependency-change corpus v1 scores', report);

    expect(report).toEqual({
      truePositives: 11,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
      unscoredCount: 3,
      unscoredCases: [
        { caseId: 'incomplete-response', status: 'incomplete', reason: 'incomplete-response' },
        { caseId: 'stale-head-binding', status: 'rejected', reason: 'stale-head-binding' },
        { caseId: 'stale-base-on-change', status: 'rejected', reason: 'stale-base-on-change' },
      ],
    });
  });

  it('rejects missing or repeated case IDs', () => {
    expect(() =>
      assertExactCaseIds(REQUIRED_CASE_IDS, REQUIRED_CASE_IDS.slice(1), 'corpus'),
    ).toThrow(/missing corpus case id/u);

    expect(() =>
      assertExactCaseIds(
        REQUIRED_CASE_IDS,
        [...REQUIRED_CASE_IDS, REQUIRED_CASE_IDS[0]],
        'expected label',
      ),
    ).toThrow(/duplicate expected label case id/u);

    expect(() =>
      assertExactCaseIds(REQUIRED_CASE_IDS, [...REQUIRED_CASE_IDS, 'extra-case'], 'expected label'),
    ).toThrow(/unexpected expected label case id/u);
  });

  it('detects a wrong label and scores exact matches only once each', () => {
    const sample: ScoredChange = {
      caseId: 'upgrade-pair-two-workspaces',
      ecosystem: 'npm',
      manifest: 'apps/web/package-lock.json',
      packageName: 'fictional-router',
      action: 'added',
      version: '2.2.0',
      source: 'dependency-review',
    };

    const wrongVersion = scoreExactChanges([sample], [{ ...sample, version: '2.9.9' }], []);
    expect(wrongVersion).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
      unscoredCount: 0,
    });

    const wrongManifest = scoreExactChanges(
      [sample],
      [{ ...sample, manifest: 'packages/core/package-lock.json' }],
      [],
    );
    expect(wrongManifest).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0,
      recall: 0,
    });

    const duplicateActual = scoreExactChanges([sample], [sample, { ...sample }], []);
    expect(duplicateActual).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
