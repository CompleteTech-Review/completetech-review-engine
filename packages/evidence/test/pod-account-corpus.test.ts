import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { projectHelmRenderInventory } from '../src/helm-render-inventory.js';
import { reviewHelmServiceAccountLinks } from '../src/helm-service-account-links.js';

type ExpectedLabel = {
  code: string;
  workloadKind: string;
  workloadName: string;
  namespace: string;
  serviceAccountName: string;
  templatePath: string;
  documentIndex: number;
};
type CorpusCase = {
  id: string;
  completeness: 'complete' | 'incomplete' | 'failed';
  templates: Parameters<typeof projectHelmRenderInventory>[0]['templates'];
  workloads: Parameters<typeof reviewHelmServiceAccountLinks>[0]['workloads'];
  externalAccounts?: { name: string; namespace: string }[];
  expected: ExpectedLabel[];
};
type Corpus = { schemaVersion: number; corpusId: string; scope: string; cases: CorpusCase[] };
type Label = ExpectedLabel & { caseId: string };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/pod-account-corpus-v1/corpus.json', import.meta.url),
);
const chart = { name: 'fictional-shop', version: '1.4.0' };

function labelKey(label: Label): string {
  return JSON.stringify([
    label.caseId,
    label.code,
    label.workloadKind,
    label.workloadName,
    label.namespace,
    label.serviceAccountName,
    label.templatePath,
    label.documentIndex,
  ]);
}

function scoreOneToOne(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = expected.map(labelKey);
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.indexOf(labelKey(label));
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

function replay(entry: CorpusCase) {
  const renderRevision = `synthetic-${entry.id}`;
  const inventory = projectHelmRenderInventory({
    chart,
    renderRevision,
    completeness: entry.completeness,
    templates: entry.templates,
    validation: { chart, renderRevision, report: [] },
  });
  const reviewed = reviewHelmServiceAccountLinks({
    inventory,
    effectiveNamespace: 'demo',
    workloads: entry.workloads,
    ...(entry.externalAccounts === undefined ? {} : { externalAccounts: entry.externalAccounts }),
  });
  return reviewed.diagnostics.map((diagnostic) => ({
    caseId: entry.id,
    code: diagnostic.code,
    workloadKind: diagnostic.workload.kind,
    workloadName: diagnostic.workload.name,
    namespace: diagnostic.workload.namespace,
    serviceAccountName: diagnostic.serviceAccount.name,
    templatePath: diagnostic.templatePath,
    documentIndex: diagnostic.documentIndex,
  }));
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('pod-account-corpus-v1');
  expect(corpus.scope).toMatch(/fictional/i);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('pod account corpus v1', () => {
  it('replays independent per-workload labels and scores exact matches one to one', () => {
    const corpus = loadCorpus();
    const expected: Label[] = [];
    const actual: Label[] = [];
    for (const entry of corpus.cases) {
      const caseExpected = entry.expected.map((label) => ({ caseId: entry.id, ...label }));
      const caseActual = replay(entry);
      expect(scoreOneToOne(caseExpected, caseActual), entry.id).toEqual({
        truePositives: caseExpected.length,
        falsePositives: 0,
        falseNegatives: 0,
        precisionDenominator: caseExpected.length,
        recallDenominator: caseExpected.length,
        precision: 1,
        recall: 1,
      });
      expected.push(...caseExpected);
      actual.push(...caseActual);
    }
    expect(scoreOneToOne(expected, actual)).toEqual({
      truePositives: 7,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 7,
      recallDenominator: 7,
      precision: 1,
      recall: 1,
    });
  });

  it('scores a deliberately wrong label as one false positive and one missed label', () => {
    const expected: Label[] = [
      {
        caseId: 'negative-control',
        code: 'service-account-absent',
        workloadKind: 'Deployment',
        workloadName: 'checkout',
        namespace: 'blue',
        serviceAccountName: 'runner',
        templatePath: 'templates/workloads.yaml',
        documentIndex: 0,
      },
    ];
    const wrong = [{ ...expected[0]!, code: 'service-account-rendered' }];
    expect(scoreOneToOne(expected, wrong)).toEqual({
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
