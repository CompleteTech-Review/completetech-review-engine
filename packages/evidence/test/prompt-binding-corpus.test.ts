import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  comparePromptTemplateBindings,
  type PromptTemplateBindingsDiagnostic,
  type PromptTemplateBindingsSnapshot,
} from '../src/prompt-template-bindings.js';

interface CorpusCase {
  id: string;
  before: PromptTemplateBindingsSnapshot;
  after: PromptTemplateBindingsSnapshot;
  expectedStatus: 'complete' | 'inconclusive';
  expected: PromptTemplateBindingsDiagnostic[];
}

interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/prompt-binding-corpus-v1/corpus.json', import.meta.url),
);

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'undefined';
}

function scoreOneToOne(
  expected: readonly PromptTemplateBindingsDiagnostic[],
  actual: readonly PromptTemplateBindingsDiagnostic[],
  key: (item: PromptTemplateBindingsDiagnostic) => unknown,
) {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(key(item)));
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
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : 1,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : 1,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id)).toEqual([
    'new-required-unbound-with-sibling-binding',
    'existing-binding-disappears',
    'optional-and-corrected-mapping',
    'source-file-move',
    'dynamic-binding-inventory',
    'incomplete-inventory',
  ]);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('ModelGuard prompt binding corpus v1', () => {
  it('replays hand-labeled synthetic declaration metadata and scores every diagnostic dimension', () => {
    const corpus = loadCorpus();
    const expected: PromptTemplateBindingsDiagnostic[] = [];
    const actual: PromptTemplateBindingsDiagnostic[] = [];
    const completeExpected: PromptTemplateBindingsDiagnostic[] = [];
    const completeActual: PromptTemplateBindingsDiagnostic[] = [];

    for (const item of corpus.cases) {
      const result = comparePromptTemplateBindings(item.before, item.after);
      expect(result.status, item.id).toBe(item.expectedStatus);
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      expect(
        result.diagnostics.every((diagnostic) => diagnostic.evidenceLevel === 'model_inferred'),
      ).toBe(true);
      expect(
        scoreOneToOne(item.expected, result.diagnostics, (diagnostic) => diagnostic),
        `${item.id}: exact hand-labeled diagnostics`,
      ).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
      expected.push(...item.expected);
      actual.push(...result.diagnostics);
      if (item.expectedStatus === 'complete') {
        completeExpected.push(...item.expected);
        completeActual.push(...result.diagnostics);
      }
    }

    const dimensions = {
      template: (item: PromptTemplateBindingsDiagnostic) =>
        'templateId' in item ? [item.templateId, item.code] : [item.code],
      variable: (item: PromptTemplateBindingsDiagnostic) =>
        'variable' in item ? [item.variable, item.code] : [item.code],
      source: (item: PromptTemplateBindingsDiagnostic) =>
        'file' in item ? [item.file, item.line, item.code] : [item.code],
      changeKind: (item: PromptTemplateBindingsDiagnostic) => item.code,
    };
    for (const [dimension, key] of Object.entries(dimensions)) {
      const measured = scoreOneToOne(completeExpected, completeActual, key);
      console.info(`prompt-binding ${dimension}: ${JSON.stringify(measured)}`);
      expect(measured, dimension).toEqual({
        truePositives: 2,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    }
    expect(expected).toHaveLength(4);
    expect(actual.filter((diagnostic) => diagnostic.code === 'inconclusive')).toHaveLength(2);
  });

  it('detects label drift and prevents one actual diagnostic from consuming duplicate labels', () => {
    const item = loadCorpus().cases[0]!;
    const actual = comparePromptTemplateBindings(item.before, item.after).diagnostics;
    const changed = [{ ...item.expected[0]!, templateId: 'beta' }];
    expect(scoreOneToOne(changed, actual, (diagnostic) => diagnostic)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(
      scoreOneToOne([...item.expected, ...item.expected], actual, (diagnostic) => diagnostic),
    ).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      misses: 1,
    });
  });
});
