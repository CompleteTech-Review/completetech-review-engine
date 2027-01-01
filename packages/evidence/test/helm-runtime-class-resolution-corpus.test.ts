import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { validateHelmPodRuntimeClassLinks } from '../src/helm-pod-runtime-class-links.js';

interface ExpectedLabel {
  templatePath: string;
  documentIndex: number;
  kind: string;
  name: string;
  namespace?: string;
  podSpecPath: string;
  runtimeClassName: string;
}

interface CorpusCase {
  id: string;
  completeness: 'complete' | 'incomplete' | 'failed';
  externalInventoryCompleteness: 'complete' | 'incomplete';
  externalRuntimeClasses?: { name: string }[];
  templates: Parameters<typeof validateHelmPodRuntimeClassLinks>[0]['templates'];
  expected: ExpectedLabel[];
  expectedUnresolved?: ExpectedLabel[];
}

const corpusPath = resolve(
  '../../fixtures/evaluation/helm-runtime-class-resolution-v1/corpus.json',
);
const chart = { name: 'runtime-links', version: '1.0.0' };
const expectedIds = [
  'rendered-class-and-clean-controls',
  'removed-rendered-class-is-missing-for-each-workload',
  'external-restoration-leaves-one-distinct-link-missing',
  'incomplete-inventory-keeps-reference-unresolved',
];

const identity = (label: ExpectedLabel) => JSON.stringify(label);
const semanticIdentity = ({ documentIndex: _documentIndex, ...label }: ExpectedLabel) =>
  JSON.stringify(label);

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

function actualLabels(
  items: readonly {
    templatePath: string;
    documentIndex: number;
    resource: { kind: string; name: string; namespace?: string };
    podSpecPath: string;
    runtimeClassName: string;
  }[],
): ExpectedLabel[] {
  return items.map((item) => ({
    templatePath: item.templatePath,
    documentIndex: item.documentIndex,
    kind: item.resource.kind,
    name: item.resource.name,
    ...(item.resource.namespace === undefined ? {} : { namespace: item.resource.namespace }),
    podSpecPath: item.podSpecPath,
    runtimeClassName: item.runtimeClassName,
  }));
}

function run(item: CorpusCase) {
  return validateHelmPodRuntimeClassLinks({
    chart,
    renderRevision: 'corpus-v1',
    completeness: item.completeness,
    templates: item.templates,
    externalInventoryCompleteness: item.externalInventoryCompleteness,
    ...(item.externalRuntimeClasses === undefined
      ? {}
      : { externalRuntimeClasses: item.externalRuntimeClasses }),
  });
}

describe('Helm RuntimeClass resolution corpus', () => {
  it('scores independently labeled findings one to one and keeps clean controls clean', async () => {
    const corpus = JSON.parse(await readFile(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual(expectedIds);

    const scoredExpected: ExpectedLabel[] = [];
    const scoredActual: ExpectedLabel[] = [];
    let cleanCaseFalsePositives = 0;
    for (const item of corpus.cases) {
      const result = run(item);
      const actual = actualLabels(result.findings);
      expect(score(item.expected, actual), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
      });
      scoredExpected.push(...item.expected);
      scoredActual.push(...actual);
      if (item.expected.length === 0) cleanCaseFalsePositives += actual.length;

      const unresolved = result.diagnostics.filter(
        (diagnostic) => diagnostic.code === 'unresolved-runtime-class',
      );
      expect(actualLabels(unresolved), `${item.id} unresolved diagnostics`).toEqual(
        item.expectedUnresolved ?? [],
      );
      if (item.id === 'rendered-class-and-clean-controls') {
        expect(
          result.diagnostics.map(({ code }) => code).sort(),
          'rendered class and omitted default controls',
        ).toEqual([
          'omitted-default-runtime-class',
          'rendered-runtime-class',
          'rendered-runtime-class',
          'rendered-runtime-class',
        ]);
      }
      if (item.id === 'external-restoration-leaves-one-distinct-link-missing') {
        expect(
          result.diagnostics.map(({ code }) => code).sort(),
          'external inventory resolves all shared class links',
        ).toEqual(['external-runtime-class', 'external-runtime-class', 'external-runtime-class']);
      }
    }

    expect(score(scoredExpected, scoredActual)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
    });
    expect(cleanCaseFalsePositives).toBe(0);
  });

  it('keeps the semantically affected workloads stable when template and document ordering changes', async () => {
    const corpus = JSON.parse(await readFile(corpusPath, 'utf8')) as { cases: CorpusCase[] };
    const item = corpus.cases.find(
      ({ id }) => id === 'removed-rendered-class-is-missing-for-each-workload',
    );
    expect(item).toBeDefined();
    if (!item) throw new Error('missing ordering case');

    const reordered: CorpusCase = {
      ...item,
      templates: [...item.templates]
        .reverse()
        .map((template) => ({ ...template, documents: [...template.documents].reverse() })),
    };
    const before = actualLabels(run(item).findings).map(semanticIdentity).sort();
    const after = actualLabels(run(reordered).findings).map(semanticIdentity).sort();
    expect(after).toEqual(before);
  });

  it('does not allow one actual finding to satisfy repeated expected labels', () => {
    const label: ExpectedLabel = {
      templatePath: 'templates/workloads.yaml',
      documentIndex: 0,
      kind: 'Pod',
      name: 'api-pod',
      namespace: 'blue',
      podSpecPath: 'spec',
      runtimeClassName: 'sandbox',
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
