import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareDbtSourceFreshnessFilters } from '../src/dbt-source-freshness-filter.js';

type FindingLabel = { code: string; source_id: string };
type UnavailableLabel = {
  code: string;
  source_id: string;
  side: 'base' | 'head';
  reason: string;
};
type Case = {
  id: string;
  base: Parameters<typeof compareDbtSourceFreshnessFilters>[0]['base']['sources'];
  head: Parameters<typeof compareDbtSourceFreshnessFilters>[0]['head']['sources'];
  expected: FindingLabel[];
  unavailable?: UnavailableLabel[];
  inheritancePaths?: { base: string; head: string };
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = resolve(
  '../../fixtures/evaluation/dbt-source-filter-identity-corpus-v1/corpus.json',
);
const expectedIds = [
  'introduced-filter',
  'changed-filter',
  'removed-filter',
  'equivalent-inherited-filters',
  'same-source-name-two-packages',
  'seeded-revision',
  'corrected-revision',
  'disabled-freshness',
  'unresolved-thresholds',
  'missing-effective-threshold',
  'unknown-filter-state',
];
const labelIdentity = (label: FindingLabel) => JSON.stringify(label);

function score(expected: FindingLabel[], actual: FindingLabel[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  let falsePositives = 0;
  for (const candidate of actual) {
    const index = unmatched.findIndex((label) => labelIdentity(label) === labelIdentity(candidate));
    if (index < 0) falsePositives += 1;
    else {
      truePositives += 1;
      unmatched.splice(index, 1);
    }
  }
  return { truePositives, falsePositives, misses: unmatched.length };
}

const findingLabels = (result: ReturnType<typeof compareDbtSourceFreshnessFilters>) =>
  result.findings.map(({ code, source_id }) => ({ code, source_id }));

describe('dbt source filter identity corpus', () => {
  it('pins independent labels, separates unavailable evidence, and scores active checks one to one', async () => {
    const corpus = JSON.parse(await readFile(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual(expectedIds);

    const scoredExpected: FindingLabel[] = [];
    const scoredActual: FindingLabel[] = [];
    let unavailableCases = 0;
    for (const item of corpus.cases) {
      const result = compareDbtSourceFreshnessFilters({
        base: { sources: item.base },
        head: { sources: item.head },
      });
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      expect(result.findings.every(({ evidenceLevel }) => evidenceLevel === 'model_inferred')).toBe(
        true,
      );
      expect(JSON.stringify(result), item.id).not.toMatch(/\bselect\b/i);
      expect(JSON.stringify(result), item.id).not.toContain('identity');
      for (const record of [...item.base, ...item.head]) {
        if (record.filter?.state === 'resolved') {
          expect(JSON.stringify(result), item.id).not.toContain(record.filter.identity);
        }
      }

      const actual = findingLabels(result);
      if (item.unavailable) {
        unavailableCases += 1;
        expect(actual, item.id).toEqual([]);
        expect(
          result.diagnostics.map(({ code, source_id, side, reason }) => ({
            code,
            source_id,
            side,
            reason,
          })),
          item.id,
        ).toEqual(item.unavailable);
        continue;
      }
      expect(result.diagnostics, item.id).toEqual([]);
      expect(score(item.expected, actual), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
      });
      scoredExpected.push(...item.expected);
      scoredActual.push(...actual);
    }

    expect(unavailableCases).toBe(4);
    expect(score(scoredExpected, scoredActual)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
    });
  });

  it('keeps package-qualified source identities distinct and the corrected revision clean', async () => {
    const corpus = JSON.parse(await readFile(corpusPath, 'utf8')) as Corpus;
    const inherited = corpus.cases.find(({ id }) => id === 'equivalent-inherited-filters');
    expect(inherited?.inheritancePaths).toEqual({
      base: 'root-project defaults',
      head: 'package-level defaults',
    });
    const packages = corpus.cases.find(({ id }) => id === 'same-source-name-two-packages');
    expect(packages?.expected).toEqual([
      { code: 'filter-introduced', source_id: 'source.pkg_beta.raw.orders' },
    ]);
    const corrected = corpus.cases.find(({ id }) => id === 'corrected-revision');
    expect(corrected?.expected).toEqual([]);
    const result = compareDbtSourceFreshnessFilters({
      base: { sources: corrected!.base },
      head: { sources: corrected!.head },
    });
    expect(result.findings).toEqual([]);
  });

  it('counts a deliberately wrong label as both one miss and one extra', () => {
    const expected: FindingLabel[] = [
      { code: 'filter-introduced', source_id: 'source.pkg_alpha.raw.orders' },
    ];
    const actual: FindingLabel[] = [
      { code: 'filter-removed', source_id: 'source.pkg_alpha.raw.orders' },
    ];
    expect(score(expected, actual)).toEqual({ truePositives: 0, falsePositives: 1, misses: 1 });
  });
});
