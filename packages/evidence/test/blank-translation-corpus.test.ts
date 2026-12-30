import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  detectEmptyLocaleTranslations,
  type EmptyTranslationCoverage,
  type EmptyTranslationDiagnostic,
  type EmptyTranslationResource,
} from '../src/locale-empty-translations.js';

interface Label {
  locale: string;
  namespace: string;
  path: string[];
}

interface Case {
  id: string;
  locale: string;
  targetResources: EmptyTranslationResource[];
  expected: Label[];
}

interface Corpus {
  version: number;
  namespaces: string[];
  requiredKeysByNamespace: Record<string, string[][]>;
  sourceResources: EmptyTranslationResource[];
  exemptions: { namespace: string; path: string[] }[];
  cases: Case[];
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/blank-translation-corpus-v1/', import.meta.url),
);

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.findIndex(
      (candidate) => JSON.stringify(candidate) === JSON.stringify(label),
    );
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

function observedLabels(
  locale: string,
  diagnostics: readonly EmptyTranslationDiagnostic[],
): Label[] {
  return diagnostics.map(({ namespace, path }) => ({ locale, namespace, path: [...path] }));
}

function coverageLabels(locale: string, coverage: readonly EmptyTranslationCoverage[]) {
  return coverage.map(({ namespace, path, status }) => ({
    locale,
    namespace,
    path: [...path],
    status,
  }));
}

function loadCorpus(): Corpus {
  expect(readdirSync(directory).filter((name) => name.endsWith('.json'))).toEqual(['corpus.json']);
  const corpus = JSON.parse(readFileSync(`${directory}/corpus.json`, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id)).toEqual([
    'fr-defective',
    'de-defective',
    'fr-corrected',
    'es-incomplete',
  ]);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('blank translation corpus v1', () => {
  it('scores hand-labeled blank paths by exact locale, namespace, and path segments', () => {
    const corpus = loadCorpus();
    const actual: Label[] = [];
    const expected: Label[] = [];
    const coverageByCase = new Map<string, ReturnType<typeof coverageLabels>>();

    for (const item of corpus.cases) {
      const result = detectEmptyLocaleTranslations({
        namespaces: corpus.namespaces,
        requiredKeysByNamespace: corpus.requiredKeysByNamespace,
        sourceResources: corpus.sourceResources,
        targetResources: item.targetResources,
        exemptions: corpus.exemptions,
      });
      const labels = observedLabels(item.locale, result.diagnostics);
      actual.push(...labels);
      expected.push(...item.expected);
      coverageByCase.set(item.id, coverageLabels(item.locale, result.coverage));
    }

    const result = score(actual, expected);
    console.info(`blank translations: ${JSON.stringify(result)}`);
    expect(result).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    expect(coverageByCase.get('es-incomplete')).toEqual([
      { locale: 'es-ES', namespace: 'common', path: ['menu', 'title'], status: 'unknown' },
      { locale: 'es-ES', namespace: 'common', path: ['optional'], status: 'exempt' },
      { locale: 'es-ES', namespace: 'common', path: ['title'], status: 'checked' },
      { locale: 'es-ES', namespace: 'billing', path: ['menu', 'title'], status: 'unknown' },
      { locale: 'es-ES', namespace: 'billing', path: ['title'], status: 'unknown' },
    ]);
    expect(
      coverageByCase
        .get('fr-corrected')
        ?.every(({ status }) => status === 'checked' || status === 'exempt'),
    ).toBe(true);
  });

  it('turns a changed hand label into one false positive and one miss', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'fr-defective');
    expect(item).toBeDefined();
    const result = detectEmptyLocaleTranslations({
      namespaces: corpus.namespaces,
      requiredKeysByNamespace: corpus.requiredKeysByNamespace,
      sourceResources: corpus.sourceResources,
      targetResources: item!.targetResources,
      exemptions: corpus.exemptions,
    });
    const actual = observedLabels(item!.locale, result.diagnostics);
    const changed = item!.expected.map((label, index) =>
      index === 0 ? { ...label, path: ['menu', 'title'] } : label,
    );
    expect(score(actual, changed)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
