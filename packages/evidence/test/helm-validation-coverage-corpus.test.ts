import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareHelmValidationRegressions } from '../src/helm-validation-regressions.js';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/helm-validation-coverage-corpus-v1/corpus.json', import.meta.url),
);
type Status = 'valid' | 'invalid' | 'unknown';
type ResourceInput = {
  path: string;
  index: number;
  apiVersion: string;
  kind: string;
  name: string;
  namespace: string;
  status: Status;
  schemaVersion?: string;
};
type ExpectedObservation = {
  apiVersion: string;
  kind: string;
  name: string;
  namespace: string;
  beforeSource: { templatePath: string; documentIndex: number };
  afterSource: { templatePath: string; documentIndex: number };
  beforeSchemaVersion: string | null;
  afterSchemaVersion: string | null;
  beforeStatus?: Status;
  afterStatus: Status;
};
type CorpusCase = {
  id: string;
  before: { revision: string; chartVersion: string; resources: ResourceInput[] };
  after: { revision: string; chartVersion: string; resources: ResourceInput[] };
  expected: {
    invalidations: ExpectedObservation[];
    coverageLosses: ExpectedObservation[];
    cleanControls?: string[];
    unavailableEvidence?: boolean;
  };
};
type Observation = Omit<ExpectedObservation, 'kind'> & {
  caseId: string;
  kind: string;
  resourceKind: string;
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('helm-validation-coverage-corpus-v1');
  expect(corpus.checkerVersion).toBe('helm-validation-regressions-v1');
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function project(side: CorpusCase['before']) {
  const chart = { name: 'synthetic-shop', version: side.chartVersion };
  const byPath = new Map<string, ResourceInput[]>();
  for (const resource of side.resources) {
    const documents = byPath.get(resource.path) ?? [];
    documents.push(resource);
    byPath.set(resource.path, documents);
  }
  return projectHelmRenderInventory({
    chart,
    renderRevision: side.revision,
    completeness: 'complete',
    templates: [...byPath].map(([path, resources]) => ({
      path,
      documents: resources.map(
        ({ path: _path, index, status: _status, schemaVersion: _schema, ...resource }) => ({
          documentIndex: index,
          ...resource,
        }),
      ),
    })),
    validation: {
      chart,
      renderRevision: side.revision,
      report: side.resources
        .filter(({ status }) => status !== 'unknown')
        .map(({ path, index, status, schemaVersion, ...resource }) => ({
          path,
          documentIndex: index,
          ...resource,
          status: status as 'valid' | 'invalid',
          ...(schemaVersion === undefined ? {} : { schemaVersion }),
        })),
    },
  });
}

function observations(caseId: string, result: ReturnType<typeof compareHelmValidationRegressions>) {
  return [
    ...result.invalidations.map(({ kind: resourceKind, ...entry }) => ({
      ...entry,
      caseId,
      kind: 'invalidation',
      resourceKind,
    })),
    ...result.coverageLosses.map(({ kind: resourceKind, ...entry }) => ({
      ...entry,
      caseId,
      kind: 'coverage-loss',
      resourceKind,
    })),
  ] as Observation[];
}

function expectedObservations(entry: CorpusCase): Observation[] {
  return [
    ...entry.expected.invalidations.map(({ kind: resourceKind, ...label }) => ({
      ...label,
      caseId: entry.id,
      kind: 'invalidation',
      resourceKind,
    })),
    ...entry.expected.coverageLosses.map(({ kind: resourceKind, ...label }) => ({
      ...label,
      caseId: entry.id,
      kind: 'coverage-loss',
      resourceKind,
    })),
  ];
}

function key(observation: Observation): string {
  return JSON.stringify([
    observation.caseId,
    observation.kind,
    observation.apiVersion,
    observation.resourceKind,
    observation.name,
    observation.namespace,
    observation.beforeSource,
    observation.afterSource,
    observation.beforeSchemaVersion,
    observation.afterSchemaVersion,
    observation.beforeStatus ?? null,
    observation.afterStatus,
  ]);
}

function scoreOneToOne(expected: Observation[], actual: Observation[]) {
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
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

const compareCase = (entry: CorpusCase) =>
  compareHelmValidationRegressions({
    before: project(entry.before),
    after: project(entry.after),
    renderContext: { before: 'synthetic-prod-values', after: 'synthetic-prod-values' },
  });

describe('Helm validation coverage corpus v1', () => {
  it('replays hand-authored full-identity labels across successive revisions', () => {
    const corpus = loadCorpus();
    const expectedKnown: Observation[] = [];
    const actualKnown: Observation[] = [];
    const cleanCaseIds: string[] = [];
    const unavailableCaseIds: string[] = [];

    for (const entry of corpus.cases) {
      const result = compareCase(entry);
      const expected = expectedObservations(entry);
      const actual = observations(entry.id, result);
      if (entry.expected.unavailableEvidence) {
        unavailableCaseIds.push(entry.id);
        expect(result.invalidations).toEqual([]);
        expect(result.coverageLosses).toHaveLength(1);
        expect(result.coverageLosses[0]).toMatchObject({ afterStatus: 'unknown' });
        expect(scoreOneToOne(expected, actual).falseNegatives).toBe(0);
        continue;
      }
      if (expected.length === 0) cleanCaseIds.push(entry.id);
      expect(scoreOneToOne(expected, actual)).toMatchObject({
        falsePositives: 0,
        falseNegatives: 0,
      });
      expectedKnown.push(...expected);
      actualKnown.push(...actual);
    }

    const overall = scoreOneToOne(expectedKnown, actualKnown);
    console.info('helm-validation-coverage-corpus-v1 scores', {
      overall,
      cleanCaseIds,
      unavailableCaseIds,
    });
    expect(cleanCaseIds).toEqual(['revision-3-to-4-clean']);
    expect(unavailableCaseIds).toEqual(['revision-2-to-3-unavailable-validation']);
    expect(overall).toEqual({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a perturbed full-identity label as both a miss and an extra result', () => {
    const expected: Observation[] = [
      {
        caseId: 'perturbation',
        kind: 'invalidation',
        apiVersion: 'apps/v1',
        resourceKind: 'Deployment',
        name: 'worker',
        namespace: 'green',
        beforeSource: { templatePath: 'templates/workers.yaml', documentIndex: 0 },
        afterSource: { templatePath: 'templates/workers.yaml', documentIndex: 1 },
        beforeSchemaVersion: '1.28.0',
        afterSchemaVersion: '1.30.0',
        beforeStatus: 'valid',
        afterStatus: 'invalid',
      },
    ];
    const perturbedActual = [{ ...expected[0]!, namespace: 'blue' }];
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
