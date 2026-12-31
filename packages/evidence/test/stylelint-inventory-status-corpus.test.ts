import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { admitStylelintJson as admit } from '../src/stylelint-json-admission.js';

type Label = {
  path: string;
  rule: string;
  line: number;
  column?: number;
  endLine?: number;
  endColumn?: number;
  change: string;
};
type CorpusCase = {
  id: string;
  results: unknown;
  status: 'complete' | 'incomplete' | 'parse_failure';
  expected: Label[];
};
type Corpus = {
  version: number;
  corpusId: string;
  labelRevision: number;
  correctedFromRevision: number;
  supersededLabel: Label;
  execution: Parameters<typeof admit>[0]['execution'];
  checkoutRoot: string;
  inventory: Parameters<typeof admit>[0]['inventory'];
  changedFiles: Parameters<typeof admit>[0]['changedFiles'];
  cases: CorpusCase[];
  duplicateNormalizedPaths: unknown[];
};

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/stylelint-inventory-status-corpus-v1/corpus.json',
    import.meta.url,
  ),
);
const labelKey = (label: Label) =>
  JSON.stringify([
    label.path,
    label.rule,
    label.line,
    label.column ?? null,
    label.endLine ?? null,
    label.endColumn ?? null,
    label.change,
  ]);

function score(expected: readonly string[], actual: readonly string[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = unmatched.indexOf(label);
    if (index < 0) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  const falsePositives = actual.length - truePositives;
  const misses = unmatched.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('Stylelint inventory status corpus v1', () => {
  it('scores only complete reports against corrected exact labels', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);
    expect(corpus.corpusId).toBe('stylelint-inventory-status-corpus-v1');
    expect(corpus.labelRevision).toBe(2);
    expect(corpus.correctedFromRevision).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual(
      [
        'clean-sibling-present',
        'clean-sibling-missing',
        'ignored-sibling',
        'parse-failure-in-sibling',
      ].sort(),
    );

    const expectedLabels: string[] = [];
    const actualLabels: string[] = [];
    const unavailableCases: string[] = [];
    for (const item of corpus.cases) {
      const out = admit({
        execution: corpus.execution,
        inventory: corpus.inventory,
        changedFiles: corpus.changedFiles,
        results: item.results,
        checkoutRoot: corpus.checkoutRoot,
      });
      expect(out.status, item.id).toBe(item.status);
      const labels = out.diagnostics.map((diagnostic) => ({
        ...diagnostic.location,
        rule: diagnostic.rule,
        change: diagnostic.change,
      }));
      if (item.status !== 'complete') {
        unavailableCases.push(item.id);
        expect(labels, item.id).toEqual([]);
        expect(item.expected, item.id).toEqual([]);
        continue;
      }
      expect(labels, item.id).toEqual(item.expected);
      expectedLabels.push(...item.expected.map(labelKey));
      actualLabels.push(...labels.map(labelKey));
      expect(JSON.stringify(out)).not.toContain('secret warning text');
    }

    const metrics = score(expectedLabels, actualLabels);
    console.info('Stylelint inventory status local exact-label scores', {
      ...metrics,
      unavailableCases,
    });
    expect(metrics).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailableCases).toEqual([
      'clean-sibling-missing',
      'ignored-sibling',
      'parse-failure-in-sibling',
    ]);

    expect(labelKey(corpus.supersededLabel)).not.toBe(expectedLabels[0]);
    expect(score(expectedLabels, [labelKey(corpus.supersededLabel)])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('rejects reports that duplicate a source after absolute path normalization', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(() =>
      admit({
        execution: corpus.execution,
        inventory: corpus.inventory,
        changedFiles: corpus.changedFiles,
        results: corpus.duplicateNormalizedPaths,
        checkoutRoot: corpus.checkoutRoot,
      }),
    ).toThrow('invalid Stylelint JSON');
  });
});
