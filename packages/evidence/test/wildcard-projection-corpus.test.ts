import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  compareLoopProjectionWidth,
  type LoopProjectionWidthInput,
} from '../src/loop-projection-width.js';

type WidenedLabel = {
  functionIdentity: string;
  siteIdentity: string;
  dataSourceIdentity: string;
  before: { file: string; line: number; fieldCount: number };
  after: { file: string; line: number; selectionKind: 'wildcard' };
  addedFields: string[];
};
type CorpusCase = LoopProjectionWidthInput & {
  id: string;
  description: string;
  labels: { widened: WidenedLabel[]; inconclusiveReasons: string[] };
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/wildcard-projection-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function labelKey(
  value: Pick<WidenedLabel, 'functionIdentity' | 'siteIdentity' | 'dataSourceIdentity'>,
): string {
  return JSON.stringify([value.functionIdentity, value.siteIdentity, value.dataSourceIdentity]);
}

function oneToOneMatch(
  expected: readonly WidenedLabel[],
  observed: readonly WidenedLabel[],
): boolean {
  if (expected.length !== observed.length) return false;
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const key = labelKey(item);
    remaining.set(key, (remaining.get(key) ?? 0) + 1);
  }
  for (const item of observed) {
    const key = labelKey(item);
    const count = remaining.get(key) ?? 0;
    if (count === 0) return false;
    if (count === 1) remaining.delete(key);
    else remaining.set(key, count - 1);
  }
  return remaining.size === 0;
}

const expectedCaseIds = [
  'multiple-sources-relocated-sites',
  'already-wide-query',
  'single-read',
  'unrelated-projection-narrowing',
  'incomplete-snapshot',
  'unresolved-dynamic-projection',
  'incomplete-field-inventory',
];

describe('wildcard projection width synthetic corpus v1', () => {
  it('replays every case and checks exact stable labels, head attribution, and uncertainty', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...expectedCaseIds].sort());

    for (const example of corpus.cases) {
      const result = compareLoopProjectionWidth(example);
      const observed: WidenedLabel[] = result.diagnostics.flatMap((diagnostic) => {
        if (diagnostic.code !== 'projection-widened') return [];
        const label: WidenedLabel = {
          functionIdentity: diagnostic.functionIdentity,
          siteIdentity: diagnostic.siteIdentity,
          dataSourceIdentity: diagnostic.dataSourceIdentity,
          before: diagnostic.before,
          after: diagnostic.after,
          addedFields: [...diagnostic.addedFields],
        };
        return [label];
      });
      expect(
        oneToOneMatch(example.labels.widened, observed),
        `${example.id}: stable function/site/source labels must match one to one`,
      ).toBe(true);
      expect(
        observed,
        `${example.id}: before and head locations must match independently labeled coordinates`,
      ).toEqual(example.labels.widened);
      expect(
        result.diagnostics.flatMap((item) => (item.code === 'inconclusive' ? [item.reason] : [])),
        `${example.id}: uncertainty must match its independent label`,
      ).toEqual(example.labels.inconclusiveReasons);
    }
  });

  it('scores exact labels one to one and rejects a deliberately wrong label', () => {
    const measured = corpus.cases.filter(({ labels }) => labels.inconclusiveReasons.length === 0);
    const uncertain = corpus.cases.filter(({ labels }) => labels.inconclusiveReasons.length > 0);
    let truePositives = 0;
    let falsePositives = 0;
    let falseNegatives = 0;

    for (const example of measured) {
      const observed = compareLoopProjectionWidth(example).diagnostics.flatMap((item) =>
        item.code === 'projection-widened'
          ? [
              {
                functionIdentity: item.functionIdentity,
                siteIdentity: item.siteIdentity,
                dataSourceIdentity: item.dataSourceIdentity,
                before: item.before,
                after: item.after,
                addedFields: [...item.addedFields],
              },
            ]
          : [],
      );
      const remaining = new Map<string, number>();
      for (const label of example.labels.widened) {
        const key = labelKey(label);
        remaining.set(key, (remaining.get(key) ?? 0) + 1);
      }
      for (const item of observed) {
        const key = labelKey(item);
        const count = remaining.get(key) ?? 0;
        if (count > 0) {
          truePositives++;
          if (count === 1) remaining.delete(key);
          else remaining.set(key, count - 1);
        } else falsePositives++;
      }
      falseNegatives += [...remaining.values()].reduce((sum, count) => sum + count, 0);
    }

    const positive = corpus.cases.find(({ id }) => id === 'multiple-sources-relocated-sites')!;
    const observation = compareLoopProjectionWidth(positive).diagnostics.flatMap((item) =>
      item.code === 'projection-widened'
        ? [
            {
              functionIdentity: item.functionIdentity,
              siteIdentity: item.siteIdentity,
              dataSourceIdentity: 'deliberately-wrong-source',
              before: item.before,
              after: item.after,
              addedFields: [...item.addedFields],
            },
          ]
        : [],
    );
    expect(oneToOneMatch(positive.labels.widened, observation)).toBe(false);
    expect({
      precision: truePositives / (truePositives + falsePositives),
      recall: truePositives / (truePositives + falseNegatives),
      truePositives,
      falsePositives,
      falseNegatives,
      unavailableCases: uncertain.map(({ id }) => id),
    }).toEqual({
      precision: 1,
      recall: 1,
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      unavailableCases: [
        'incomplete-snapshot',
        'unresolved-dynamic-projection',
        'incomplete-field-inventory',
      ],
    });
    for (const example of uncertain) {
      expect(
        compareLoopProjectionWidth(example).diagnostics.some(
          (item) => item.code === 'projection-widened',
        ),
      ).toBe(false);
    }
  });
});
