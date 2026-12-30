import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  RELEASE_EXPORT_CONDITION_LOSS_VERSION,
  compareReleaseExportConditionLoss,
  type ReleaseExportConditionLossDiagnostic,
} from '../src/release-export-condition-loss.js';
import type { CheckReleaseEntryPointTargetsInput } from '../src/release-entrypoint-targets.js';

type Observation = {
  caseId: string;
  kind: string;
  packageName: string;
  subpath: string;
  condition: string;
  targetPath?: string;
  side?: string;
};

type CorpusCase = {
  id: string;
  description: string;
  input: CheckReleaseEntryPointTargetsInput;
  expected: {
    diagnostics: (Omit<Observation, 'caseId' | 'kind'> & { code: string })[];
    preexistingOmissions: Omit<Observation, 'caseId' | 'kind'>[];
    uncertainty?: 'inconclusive';
  };
};

type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precisionDenominator: number;
  recallDenominator: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/release-condition-corpus-v1/corpus.json', import.meta.url),
);

function key(observation: Observation): string {
  return JSON.stringify([
    observation.caseId,
    observation.kind,
    observation.packageName,
    observation.subpath,
    observation.condition,
    observation.targetPath ?? null,
    observation.side ?? null,
  ]);
}

function scoreOneToOne(expected: readonly Observation[], actual: readonly Observation[]): Score {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(key(observation));
    if (index < 0) continue;
    truePositives += 1;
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
  };
}

function diagnosticObservation(
  caseId: string,
  diagnostic: ReleaseExportConditionLossDiagnostic,
): Observation {
  return {
    caseId,
    kind: diagnostic.code,
    packageName: diagnostic.packageName,
    subpath: 'subpath' in diagnostic ? diagnostic.subpath : '',
    condition: 'condition' in diagnostic ? diagnostic.condition : '',
    ...('targetPath' in diagnostic ? { targetPath: diagnostic.targetPath } : {}),
    ...('side' in diagnostic ? { side: diagnostic.side } : {}),
  };
}

function expectedObservations(entry: CorpusCase): Observation[] {
  return [
    ...entry.expected.diagnostics.map(({ code, ...observation }) => ({
      caseId: entry.id,
      kind: code,
      ...observation,
    })),
    ...entry.expected.preexistingOmissions.map((observation) => ({
      caseId: entry.id,
      kind: 'preexisting-omission',
      ...observation,
    })),
  ];
}

function actualObservations(
  caseId: string,
  result: ReturnType<typeof compareReleaseExportConditionLoss>,
): Observation[] {
  return [
    ...result.diagnostics.map((diagnostic) => diagnosticObservation(caseId, diagnostic)),
    ...result.preexistingOmissions.map((omission) => ({
      caseId,
      kind: 'preexisting-omission',
      ...omission,
    })),
  ];
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('release-condition-corpus-v1');
  expect(corpus.checkerVersion).toBe(RELEASE_EXPORT_CONDITION_LOSS_VERSION);
  expect(corpus.scope).toMatch(/fictional.*no module resolution/i);
  const ids = corpus.cases.map((entry) => entry.id);
  expect(new Set(ids).size).toBe(ids.length);
  return corpus;
}

describe('release condition corpus v1', () => {
  it('replays independent labels and scores known observations one to one', () => {
    const corpus = loadCorpus();
    const expectedKnown: Observation[] = [];
    const actualKnown: Observation[] = [];
    const unknownCaseIds: string[] = [];
    const cleanCaseIds: string[] = [];

    for (const entry of corpus.cases) {
      const result = compareReleaseExportConditionLoss(entry.input);
      expect(result.validatorVersion).toBe(RELEASE_EXPORT_CONDITION_LOSS_VERSION);
      const expected = expectedObservations(entry);
      const actual = actualObservations(entry.id, result);

      if (entry.expected.uncertainty === 'inconclusive') {
        unknownCaseIds.push(entry.id);
        expect(result.status).toBe('inconclusive');
        expect(
          result.diagnostics.some((diagnostic) => diagnostic.code === 'unresolved-pattern'),
        ).toBe(true);
        expect(
          result.diagnostics.some((diagnostic) => diagnostic.code === 'missing-condition'),
        ).toBe(false);
        continue;
      }

      cleanCaseIds.push(...(expected.length === 0 ? [entry.id] : []));
      expect(result.status, `${entry.id}: unexpected uncertainty`).toBe('complete');
      const caseScore = scoreOneToOne(expected, actual);
      expect(caseScore.falsePositives, `${entry.id}: unexpected observation`).toBe(0);
      expect(caseScore.falseNegatives, `${entry.id}: missing observation`).toBe(0);
      expectedKnown.push(...expected);
      actualKnown.push(...actual);
    }

    const overall = scoreOneToOne(expectedKnown, actualKnown);
    console.info('release-condition-corpus-v1 scores', {
      overall,
      unknownCaseIds,
      cleanCaseIds,
    });
    expect(unknownCaseIds).toEqual(['unresolved-pattern-inconclusive']);
    expect(cleanCaseIds).toEqual([
      'same-subpath-other-package-control',
      'repaired-preexisting-omission',
    ]);
    expect(overall).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
  });

  it('detects both a spurious observation and a missed label after perturbation', () => {
    const expected: Observation[] = [
      {
        caseId: 'label-perturbation',
        kind: 'missing-condition',
        packageName: 'fictional-example',
        subpath: '.',
        condition: 'require',
      },
    ];
    const perturbedActual: Observation[] = [
      {
        caseId: 'label-perturbation',
        kind: 'missing-target',
        packageName: 'fictional-example',
        subpath: '.',
        condition: 'require',
        targetPath: 'dist/index.cjs',
      },
    ];
    expect(scoreOneToOne(expected, perturbedActual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
  });
});
