import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateHelmResourceFieldReferences } from '../src/helm-resource-field-references.js';

interface ExpectedLabel {
  renderRevision: string;
  templatePath: string;
  documentIndex: number;
  workloadApiVersion: string;
  workloadKind: string;
  workloadName: string;
  declaringGroup: 'containers' | 'initContainers';
  declaringIndex: number;
  declaringContainer: string;
  environmentVariable: string;
  target: string;
  code: 'missing-container' | 'ambiguous-container';
}

interface CorpusCase {
  id: string;
  completeness: 'complete' | 'incomplete' | 'failed';
  chart: { name: string; version: string };
  renderRevision: string;
  templates: Parameters<typeof validateHelmResourceFieldReferences>[0]['templates'];
  expected: ExpectedLabel[];
  unavailable?: 'incomplete' | 'failed';
  diagnostics?: string[];
}

const corpusPath = resolve(
  '../../fixtures/evaluation/pod-resource-reference-corpus-v1/corpus.json',
);
const expectedIds = [
  'ordinary-and-init-container-reference-identities',
  'duplicate-name-across-container-groups',
  'nested-cronjob-template',
  'incomplete-render-unavailable',
  'malformed-inventory-does-not-prove-missing-target',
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

describe('Helm resource field reference corpus', () => {
  it('matches independent full identities and keeps unavailable or malformed evidence unscored', async () => {
    const corpus = JSON.parse(await readFile(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual(expectedIds);

    const completeExpected: ExpectedLabel[] = [];
    const completeActual: ExpectedLabel[] = [];
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      const result = validateHelmResourceFieldReferences({
        chart: item.chart,
        renderRevision: item.renderRevision,
        completeness: item.completeness,
        templates: item.templates,
      });
      if (item.unavailable) {
        unavailableCases += 1;
        expect(result.findings, item.id).toEqual([]);
        expect(result.diagnostics, item.id).toEqual([
          {
            code: item.unavailable === 'failed' ? 'render-failed' : 'render-incomplete',
            evidenceLevel: 'static_tool',
          },
        ]);
        continue;
      }

      const actual = result.findings.map((finding): ExpectedLabel => ({
        renderRevision: finding.renderRevision,
        templatePath: finding.templatePath,
        documentIndex: finding.documentIndex,
        workloadApiVersion: finding.resource.apiVersion,
        workloadKind: finding.resource.kind,
        workloadName: finding.resource.name,
        declaringGroup: finding.container.group,
        declaringIndex: finding.container.index,
        declaringContainer: finding.container.name ?? '',
        environmentVariable: finding.envName,
        target: finding.referencedContainerName,
        code: finding.code,
      }));
      if (item.diagnostics) {
        expect(
          result.diagnostics.map(({ code }) => code),
          item.id,
        ).toEqual(item.diagnostics);
        expect(actual, item.id).toEqual([]);
      } else {
        expect(result.diagnostics, item.id).toEqual([]);
      }
      completeExpected.push(...item.expected);
      completeActual.push(...actual);
      expect(actual, item.id).toEqual(item.expected);
      expect(score(item.expected, actual), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
      });
    }

    expect(unavailableCases).toBe(1);
    expect(score(completeExpected, completeActual)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
    });
  });

  it('penalizes both findings when expected document indices are exchanged', () => {
    const first: ExpectedLabel = {
      renderRevision: 'render-swap',
      templatePath: 'templates/swap.yaml',
      documentIndex: 0,
      workloadApiVersion: 'apps/v1',
      workloadKind: 'Deployment',
      workloadName: 'first',
      declaringGroup: 'containers',
      declaringIndex: 0,
      declaringContainer: 'app',
      environmentVariable: 'LIMIT',
      target: 'absent',
      code: 'missing-container',
    };
    const second: ExpectedLabel = {
      ...first,
      documentIndex: 1,
      workloadName: 'second',
    };
    const swapped = [
      { ...first, documentIndex: 1 },
      { ...second, documentIndex: 0 },
    ];
    expect(score([first, second], swapped)).toEqual({
      truePositives: 0,
      falsePositives: 2,
      misses: 2,
    });
  });
});
