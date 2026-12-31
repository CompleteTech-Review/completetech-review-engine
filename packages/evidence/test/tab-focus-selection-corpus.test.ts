import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { assert, describe, expect, it } from 'vitest';
import {
  ARIA_TAB_STOP_SELECTION_FIT_VERSION,
  inspectAriaTabStopSelectionFit,
  type AriaTabStopSelectionFitInput,
  type AriaTabStopSelectionFitObservation as Observation,
  type AriaTabStopSelectionFitResult,
} from '../src/aria-tab-stop-selection-fit.js';

interface CorpusCase {
  id: string;
  category: 'scored' | 'unavailable';
  input: AriaTabStopSelectionFitInput;
  expectedResults: AriaTabStopSelectionFitResult[];
  expectedObservations: Observation[];
}

const corpusPath = new URL(
  '../../../fixtures/evaluation/tab-focus-selection-corpus-v1/corpus.json',
  import.meta.url,
);
const expectedIds = [
  'reused-ids-across-documents',
  'disabled-before-disagreement',
  'disabled-before-match',
  'disabled-selection',
  'manual-activation',
  'missing-focus-order',
  'incomplete-membership',
];

function loadCases() {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: CorpusCase[];
  };
  expect(corpus.version).toBe(1);
  const ids = corpus.cases.map(({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.sort()).toEqual([...expectedIds].sort());
  return corpus.cases;
}

function score(expected: readonly Observation[], actual: readonly Observation[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

describe('AccessFirst tab focus and selection corpus v1', () => {
  it('scores disagreements within each case and accounts for unknown results separately', () => {
    const totals = { truePositives: 0, extras: 0, misses: 0 };
    const unavailable = [];
    let scoredCases = 0;
    let matching = 0;
    for (const item of loadCases()) {
      const snapshot = structuredClone(item.input);
      const actual = inspectAriaTabStopSelectionFit(item.input);
      expect(item.input, item.id).toStrictEqual(snapshot);
      expect(actual.validatorVersion, item.id).toBe(ARIA_TAB_STOP_SELECTION_FIT_VERSION);
      expect(actual.mappingVersion, item.id).toBe(item.input.mapping.version);
      expect(actual.evidenceCeiling, item.id).toBe('static_tool');
      expect(actual.results, item.id).toStrictEqual(item.expectedResults);
      expect(actual.results.length, item.id).toBeGreaterThan(0);

      if (item.category === 'unavailable') {
        expect(item.expectedObservations, item.id).toEqual([]);
        expect(actual.observations, item.id).toEqual([]);
        for (const result of actual.results) {
          expect(result.status, item.id).toBe('unknown');
          unavailable.push(result.reason);
        }
        continue;
      }

      expect(item.category).toBe('scored');
      scoredCases++;
      for (const result of actual.results) {
        expect(result.status, item.id).not.toBe('unknown');
        if (result.status === 'matching') matching++;
      }
      for (const observation of actual.observations) {
        expect(observation.wcag, item.id).toEqual(item.input.mapping.disagreement);
      }
      const measured = score(item.expectedObservations, actual.observations);
      expect(measured.extras, item.id).toBe(0);
      expect(measured.misses, item.id).toBe(0);
      totals.truePositives += measured.truePositives;
      totals.extras += measured.extras;
      totals.misses += measured.misses;
    }

    const { truePositives, extras, misses } = totals;
    const precision = truePositives / (truePositives + extras);
    const recall = truePositives / (truePositives + misses);
    expect({ scoredCases, matching, ...totals, precision, recall }).toEqual({
      scoredCases: 3,
      matching: 3,
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unavailable.sort()).toEqual([
      'incomplete_membership',
      'manual_activation',
      'missing_focus_evidence',
      'unresolved_state',
    ]);
  });

  it('preserves all outcomes when documents, tablists and tabs are reversed', () => {
    for (const { id, input } of loadCases()) {
      const reordered = {
        mapping: input.mapping,
        documents: input.documents.toReversed().map((doc) => ({
          ...doc,
          tablists: doc.tablists.toReversed().map((list) => ({
            ...list,
            tabs: list.tabs.toReversed(),
          })),
        })),
      };
      expect(inspectAriaTabStopSelectionFit(reordered), id).toStrictEqual(
        inspectAriaTabStopSelectionFit(input),
      );
    }
  });

  it('counts each wrong document as a miss and an extra even with equal totals', () => {
    const item = loadCases().find(({ id }) => id === 'reused-ids-across-documents')!;
    const actual = inspectAriaTabStopSelectionFit(item.input).observations;
    const [first, second] = item.expectedObservations;
    assert.isDefined(first);
    assert.isDefined(second);
    expect(first.document).not.toBe(second.document);
    expect(first.tablist).not.toBe(second.tablist);
    const moved = { ...first, document: second.document };
    const swapped = [moved, { ...second, document: first.document }];
    expect(swapped).toHaveLength(actual.length);
    expect(score([second, first], actual)).toEqual({ truePositives: 2, extras: 0, misses: 0 });
    expect(score([moved, second], actual)).toEqual({ truePositives: 1, extras: 1, misses: 1 });
    expect(score(swapped, actual)).toEqual({ truePositives: 0, extras: 2, misses: 2 });
  });

  it('cannot reuse a label for a duplicate observation', () => {
    const item = loadCases().find(({ id }) => id === 'reused-ids-across-documents')!;
    const first = inspectAriaTabStopSelectionFit(item.input).observations[0]!;
    expect(score(item.expectedObservations, [first, first])).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
    });
  });
});
