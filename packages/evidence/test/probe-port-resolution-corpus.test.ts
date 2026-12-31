import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectHelmNamedProbePorts } from '../src/helm-named-probe-ports.js';

interface ExpectedLabel {
  templatePath: string;
  documentIndex: number;
  workloadKind: string;
  workloadName: string;
  container: string;
  probeKind: string;
  target: string;
  status: string;
}
interface CorpusCase {
  id: string;
  completeness: 'complete' | 'incomplete' | 'failed';
  templates: Parameters<typeof projectHelmNamedProbePorts>[0]['templates'];
  expected: ExpectedLabel[];
  unavailable?: string;
}
const corpusPath = resolve('../../fixtures/evaluation/probe-port-resolution-corpus-v1/corpus.json');
const expectedIds = [
  'sibling-port-does-not-resolve',
  'corrected-own-container-port',
  'duplicate-port-name-ambiguous',
  'absent-port-inventory',
  'explicit-empty-inventory',
  'probe-kind-and-document-identities',
  'failed-render-unavailable',
];
const identity = (label: ExpectedLabel) => JSON.stringify(label);
function score(expected: ExpectedLabel[], actual: ExpectedLabel[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const candidate of actual) {
    const index = unmatched.findIndex((label) => identity(label) === identity(candidate));
    if (index < 0) falsePositives += 1;
    else {
      truePositives += 1;
      unmatched.splice(index, 1);
    }
  }
  return { truePositives, falsePositives, misses: unmatched.length };
}

describe('Helm named probe port resolution corpus', () => {
  it('uses the exact synthetic case inventory and independently authored full labels', async () => {
    const corpus = JSON.parse(await readFile(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual(expectedIds);

    const availableExpected: ExpectedLabel[] = [];
    const availableActual: ExpectedLabel[] = [];
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      const result = projectHelmNamedProbePorts({
        completeness: item.completeness,
        templates: item.templates,
      });
      if (item.unavailable) {
        unavailableCases += 1;
        expect(result.observations).toEqual([]);
        expect(result.findings).toEqual([]);
        expect(result.diagnostics).toEqual([
          { code: 'render-unavailable', completeness: item.unavailable },
        ]);
        continue;
      }
      const actual = result.findings.map((finding) => ({
        templatePath: finding.templatePath,
        documentIndex: finding.documentIndex,
        workloadKind: finding.workload.kind,
        workloadName: finding.workload.name,
        container: finding.container,
        probeKind: finding.probeKind,
        target: finding.target,
        status: finding.status,
      }));
      availableExpected.push(...item.expected);
      availableActual.push(...actual);
      expect(score(item.expected, actual), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
      });
    }

    expect(unavailableCases).toBe(1);
    expect(score(availableExpected, availableActual)).toEqual({
      truePositives: 7,
      falsePositives: 0,
      misses: 0,
    });
  });

  it('does not let one repeated finding satisfy the same expected label twice', () => {
    const label: ExpectedLabel = {
      templatePath: 'templates/worker.yaml',
      documentIndex: 0,
      workloadKind: 'Deployment',
      workloadName: 'worker',
      container: 'main',
      probeKind: 'liveness',
      target: 'health',
      status: 'ambiguous',
    };
    expect(score([label, label], [label])).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 1,
    });
    expect(score([label], [label, label])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
    });
  });
});
