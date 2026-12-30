import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { projectFrameworkLintEvidence } from '../src/framework-lint-evidence.js';
import { selectFrameworkLintRules } from '../src/framework-rule-selection.js';

interface Label {
  kind: 'diagnostic' | 'parser_failure';
  ruleId?: string;
  change: string;
}

interface CorpusCase {
  id: string;
  baseRepositoryId: string;
  headRepositoryId: string;
  execution: { source: 'platform' | 'repository'; configurationRef: string };
  report?: unknown;
  unavailable?: string;
  labels: Label[];
}

interface Corpus {
  inventory: Array<{
    source: 'platform' | 'repository';
    configurationRef: string;
    ruleIds: string[];
  }>;
  report: unknown;
  cases: CorpusCase[];
}

const corpus = JSON.parse(
  readFileSync(
    resolve(process.cwd(), '../../fixtures/evaluation/framework-selection-corpus-v1/corpus.json'),
    'utf8',
  ),
) as Corpus;
const provenance = { toolName: 'eslint', toolVersion: '10.0', tier: 0 as const };
const changedFiles = [{ path: 'src/view.tsx', lines: [{ start: 8, end: 8 }] }];

function observationKey(label: Label): string {
  return JSON.stringify([label.kind, label.ruleId ?? null, label.change]);
}

function compareOneToOne(expected: Label[], actual: Label[]) {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = observationKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  let truePositives = 0;
  let falsePositives = 0;
  for (const item of actual) {
    const key = observationKey(item);
    const count = remaining.get(key) ?? 0;
    if (count > 0) {
      truePositives++;
      remaining.set(key, count - 1);
    } else falsePositives++;
  }
  const misses = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

function evaluate(item: CorpusCase): { labels: Label[]; unavailable: boolean } {
  const selection = selectFrameworkLintRules({
    selection: {
      snapshot: {
        baseRepositoryId: item.baseRepositoryId,
        headRepositoryId: item.headRepositoryId,
      },
      repositoryConfigRef: 'repo-v1',
      platformConfigRef: 'platform-v1',
    },
    inventory: corpus.inventory,
    execution: item.execution,
  });
  if (selection.status === 'unavailable') return { labels: [], unavailable: true };
  const projected = projectFrameworkLintEvidence(
    Buffer.from(JSON.stringify(item.report ?? corpus.report)),
    provenance,
    changedFiles,
    { origin: 'executed', ruleIds: selection.ruleIds },
  );
  return {
    unavailable: false,
    labels: [
      ...projected.diagnostics.map(({ name, change }): Label => ({
        kind: 'diagnostic',
        ruleId: name,
        change,
      })),
      ...projected.parseErrors.map(({ change }): Label => ({ kind: 'parser_failure', change })),
    ],
  };
}

describe('framework selection evaluation corpus', () => {
  it('covers every authored case exactly and matches each observation one to one', () => {
    const requiredIds = [
      'fork-platform-identical-report',
      'repository-identical-report',
      'corrected-fork-report',
      'mismatched-execution-reference',
    ];
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(requiredIds.sort());
    const results = corpus.cases.map((item) => {
      const actual = evaluate(item);
      expect(actual.unavailable).toBe(item.unavailable !== undefined);
      if (item.unavailable) expect(item.unavailable).toBe('execution_mismatch');
      expect(compareOneToOne(item.labels, actual.labels)).toMatchObject({
        truePositives: item.labels.length,
        falsePositives: 0,
        misses: 0,
      });
      return { item, actual };
    });

    const diagnostics = results.flatMap(({ item, actual }) =>
      actual.labels
        .filter((label) => label.kind === 'diagnostic')
        .map((label) => ({ item, label })),
    );
    const diagnosticLabels = results.flatMap(({ item }) =>
      item.labels.filter((label) => label.kind === 'diagnostic'),
    );
    expect(
      compareOneToOne(
        diagnosticLabels,
        diagnostics.map(({ label }) => label),
      ),
    ).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(results.reduce((count, { actual }) => count + Number(actual.unavailable), 0)).toBe(1);
    const parserLabels = results.flatMap(({ item }) =>
      item.labels.filter((label) => label.kind === 'parser_failure'),
    );
    const parserActual = results.flatMap(({ actual }) =>
      actual.labels.filter((label) => label.kind === 'parser_failure'),
    );
    expect(compareOneToOne(parserLabels, parserActual)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('proves that an incorrect independent label is rejected as both extra and missed', () => {
    const caseItem = corpus.cases.find(({ id }) => id === 'fork-platform-identical-report');
    if (!caseItem) throw new Error('required corpus case missing');
    const actual = evaluate(caseItem).labels;
    const wrongLabels = caseItem.labels.map((label) =>
      label.kind === 'diagnostic' ? { ...label, ruleId: 'vue/component' } : label,
    );
    expect(compareOneToOne(wrongLabels, actual)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
