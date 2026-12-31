import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  inspectAriaComboboxPopupRoles,
  type AriaComboboxPopupInput,
  type AriaComboboxPopupObservation,
  type AriaComboboxPopupResult,
} from '../src/aria-combobox-popup-role.js';

interface CorpusCase {
  id: string;
  label: 'positive' | 'clean' | 'unavailable';
  input: AriaComboboxPopupInput;
  expectedResults: AriaComboboxPopupResult[];
  expectedObservations: AriaComboboxPopupObservation[];
}

const fixture = new URL(
  '../../../fixtures/evaluation/combobox-popup-contract-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};

// Each widget in v1 controls one popup and has a unique source location within its case.
function findings(
  caseId: string,
  results: readonly AriaComboboxPopupResult[],
  observations: readonly AriaComboboxPopupObservation[],
) {
  return observations.map((observation) => ({
    caseId,
    observation,
    result: results.find(
      (result) =>
        result.status === 'mismatch' && isDeepStrictEqual(result.location, observation.location),
    ),
  }));
}

type Finding = ReturnType<typeof findings>[number];

function score(actual: Finding[], expected: Finding[]) {
  const remaining = [...expected];
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(finding, label));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('AccessFirst combobox popup contract corpus v1', () => {
  it('checks each owner and target and scores only conclusive cases', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, label }) => [id, label])).toEqual([
      ['original-pair', 'clean'],
      ['swapped-roles', 'positive'],
      ['explicit-only-mismatch', 'positive'],
      ['implicit-only-mismatch', 'positive'],
      ['coordinated-swap', 'clean'],
      ['collapsed-unmounted', 'unavailable'],
      ['expanded-unresolved', 'unavailable'],
      ['dynamic-popup', 'unavailable'],
    ]);

    const actual: Finding[] = [];
    const expected: Finding[] = [];
    const unavailable: string[] = [];
    let matches = 0;
    for (const { id, label, input, expectedResults, expectedObservations } of corpus.cases) {
      const report = inspectAriaComboboxPopupRoles(input);
      expect(report.results, id).toStrictEqual(expectedResults);
      expect(report.diagnostics, id).toEqual([]);
      if (label === 'unavailable') {
        expect(report.results, id).toHaveLength(1);
        expect(report.results[0]!.status, id).toBe('unavailable');
        unavailable.push(report.results[0]!.reason!);
        expect(expectedObservations, id).toEqual([]);
        expect(report.observations, id).toEqual([]);
        continue;
      }

      expect(report.results, id).toHaveLength(2);
      for (const result of report.results) {
        expect(result.targetStatus, id).toBe('resolved');
        expect(result.status, id).not.toBe('unavailable');
        if (result.status === 'match') matches++;
      }
      const labels = findings(id, expectedResults, expectedObservations);
      expect(labels.length > 0, id).toBe(label === 'positive');
      expect(
        labels.map(({ result }) => result),
        id,
      ).toStrictEqual(expectedResults.filter(({ status }) => status === 'mismatch'));
      expected.push(...labels);
      actual.push(...findings(id, report.results, report.observations));
    }

    const metrics = score(actual, expected);
    console.info('Combobox popup corpus v1', { ...metrics, matches, unavailable });
    expect(metrics).toEqual({ truePositives: 4, extras: 0, misses: 0, precision: 1, recall: 1 });
    expect(matches).toBe(6);
    expect(unavailable).toEqual(['collapsed-popup-absent', 'target-absent', 'incomplete-document']);
  });

  it('detects a wrong expected target even with the same rule locations and count', () => {
    const item = corpus.cases.find(({ id }) => id === 'swapped-roles')!;
    const report = inspectAriaComboboxPopupRoles(item.input);
    const actual = findings(item.id, report.results, report.observations);
    const changed = item.expectedResults.map((result, index) =>
      index === 0 ? { ...result, token: item.expectedResults[1]!.token } : result,
    );
    const expected = findings(item.id, changed, item.expectedObservations);
    expect(score(actual, expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('cannot use one expected owner twice when an observation repeats', () => {
    const item = corpus.cases.find(({ id }) => id === 'swapped-roles')!;
    const report = inspectAriaComboboxPopupRoles(item.input);
    const expected = findings(item.id, item.expectedResults, item.expectedObservations);
    const repeated = [report.observations[0]!, report.observations[0]!];
    expect(score(findings(item.id, report.results, repeated), expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
