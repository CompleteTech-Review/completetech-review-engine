import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  DBT_MODEL_LINEAGE_VERSION,
  projectDbtModelLineage,
  type DbtLineageDiagnostic,
  type DbtManifestNode,
  type DbtManifestSource,
  type DbtModelSourcePath,
} from '../src/dbt-model-lineage.js';

type RelationshipKind = 'direct' | 'derived';

interface LabeledPath extends DbtModelSourcePath {
  readonly relationship: RelationshipKind;
}

interface ManifestInput {
  readonly nodes: readonly DbtManifestNode[];
  readonly sources: readonly DbtManifestSource[];
  readonly changedModelIds: readonly string[];
}

interface ProjectionCase {
  readonly id: string;
  readonly description: string;
  readonly input: ManifestInput;
  readonly expected: {
    readonly paths: readonly LabeledPath[];
    readonly diagnostics: readonly DbtLineageDiagnostic[];
  };
}

interface RejectedCase {
  readonly id: string;
  readonly description: string;
  readonly input: ManifestInput;
  readonly expectedError: string;
}

interface Corpus {
  readonly version: string;
  readonly target: string;
  readonly validatorVersion: string;
  readonly cases: readonly ProjectionCase[];
  readonly rejectedCases: readonly RejectedCase[];
}

interface Score {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/data-steward-baseline-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'simple-dependency-chain',
  'branching-consumers',
  'unrelated-model',
  'changed-dependency-before',
  'changed-dependency-after',
  'unresolved-and-incomplete-input',
];

const requiredRejectedCaseIds = ['unsupported-changed-resource-type'];

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe('1.0.0');
  expect(corpus.target).toBe('projectDbtModelLineage');
  expect(corpus.validatorVersion).toBe(DBT_MODEL_LINEAGE_VERSION);
  expect(corpus.cases.map((c) => c.id).sort()).toEqual([...requiredCaseIds].sort());
  expect(corpus.rejectedCases.map((c) => c.id).sort()).toEqual([...requiredRejectedCaseIds].sort());
  return corpus;
}

// projectDbtModelLineage encodes direct vs multi-hop solely in node_ids length.
function classifyPath(path: DbtModelSourcePath): LabeledPath {
  return {
    model_id: path.model_id,
    source_id: path.source_id,
    node_ids: path.node_ids,
    evidenceLevel: path.evidenceLevel,
    relationship: path.node_ids.length === 2 ? 'direct' : 'derived',
  };
}

function pathKey(path: LabeledPath): string {
  return JSON.stringify([
    path.model_id,
    path.source_id,
    path.node_ids,
    path.evidenceLevel,
    path.relationship,
  ]);
}

function diagnosticKey(diagnostic: DbtLineageDiagnostic): string {
  return JSON.stringify([
    diagnostic.code,
    diagnostic.model_id,
    diagnostic.node_id ?? null,
    diagnostic.cycle ?? null,
  ]);
}

// Match observations to expected labels one to one as multisets.
function scoreKeys(actual: readonly string[], expected: readonly string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

describe('DataSteward baseline corpus v1', () => {
  it('replays every hand-labeled dbt lineage case and scores direct, derived and diagnostic outputs', () => {
    const corpus = loadCorpus();
    const actualPaths: LabeledPath[] = [];
    const expectedPaths: LabeledPath[] = [];
    const actualDiagnostics: DbtLineageDiagnostic[] = [];
    const expectedDiagnostics: DbtLineageDiagnostic[] = [];

    for (const item of corpus.cases) {
      const result = projectDbtModelLineage(item.input);
      expect(result.validatorVersion, item.id).toBe(DBT_MODEL_LINEAGE_VERSION);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');

      const observedPaths = result.paths.map(classifyPath);
      const casePathScore = scoreKeys(observedPaths.map(pathKey), item.expected.paths.map(pathKey));
      expect(casePathScore.falsePositives, `${item.id}: unexpected paths`).toBe(0);
      expect(casePathScore.misses, `${item.id}: missing paths`).toBe(0);

      const caseDiagScore = scoreKeys(
        result.diagnostics.map(diagnosticKey),
        item.expected.diagnostics.map(diagnosticKey),
      );
      expect(caseDiagScore.falsePositives, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(caseDiagScore.misses, `${item.id}: missing diagnostics`).toBe(0);

      actualPaths.push(...observedPaths);
      expectedPaths.push(...item.expected.paths);
      actualDiagnostics.push(...result.diagnostics);
      expectedDiagnostics.push(...item.expected.diagnostics);
    }

    const directScore = scoreKeys(
      actualPaths.filter((p) => p.relationship === 'direct').map(pathKey),
      expectedPaths.filter((p) => p.relationship === 'direct').map(pathKey),
    );
    const derivedScore = scoreKeys(
      actualPaths.filter((p) => p.relationship === 'derived').map(pathKey),
      expectedPaths.filter((p) => p.relationship === 'derived').map(pathKey),
    );
    const allPathsScore = scoreKeys(actualPaths.map(pathKey), expectedPaths.map(pathKey));
    const diagnosticScore = scoreKeys(
      actualDiagnostics.map(diagnosticKey),
      expectedDiagnostics.map(diagnosticKey),
    );

    console.info('data-steward-baseline-v1 scores', {
      direct: directScore,
      derived: derivedScore,
      allPaths: allPathsScore,
      diagnostics: diagnosticScore,
    });

    expect(directScore).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(derivedScore).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
    expect(allPathsScore).toEqual({
      truePositives: 8,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 8,
      recallDenominator: 8,
      precision: 1,
      recall: 1,
    });
    expect(diagnosticScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects unsupported manifest inputs according to the accepted schema', () => {
    const corpus = loadCorpus();
    for (const item of corpus.rejectedCases) {
      expect(() => projectDbtModelLineage(item.input), item.id).toThrow(item.expectedError);
    }
  });

  it('fails scoring when a label changes and consumes duplicate observations only once', () => {
    const corpus = loadCorpus();
    const chain = corpus.cases.find((item) => item.id === 'simple-dependency-chain')!;
    const observed = projectDbtModelLineage(chain.input).paths.map(classifyPath);
    expect(observed).toHaveLength(2);

    const perturbedExpected = chain.expected.paths.map((label, index) =>
      index === 0 ? { ...label, relationship: 'direct' as const } : label,
    );
    expect(scoreKeys(observed.map(pathKey), perturbedExpected.map(pathKey))).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 0.5,
      recall: 0.5,
    });

    const duplicatedObserved = [...observed, observed[0]!];
    expect(scoreKeys(duplicatedObserved.map(pathKey), chain.expected.paths.map(pathKey))).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 0,
      precisionDenominator: 3,
      recallDenominator: 2,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
