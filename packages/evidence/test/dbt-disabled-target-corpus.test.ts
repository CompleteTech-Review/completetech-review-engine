import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  compareDbtTestDisabledRegressions,
  type DbtTestDisabledTarget,
  type DbtTestRegressionManifest,
} from '../src/dbt-test-disabled-regressions.js';

type Case = {
  id: string;
  before: DbtTestRegressionManifest;
  after: DbtTestRegressionManifest;
  expected: DbtTestDisabledTarget[];
  diagnostics?: unknown[];
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = resolve('../../fixtures/evaluation/dbt-disabled-target-corpus-v1/corpus.json');
const expectedIds = [
  'multi-model-disabled-independent-targets',
  'section-move-and-changed-dependency',
  'source-reference-and-missing-enabled-evidence',
];
const identity = (target: DbtTestDisabledTarget) =>
  JSON.stringify({
    model_id: target.model_id,
    column_name: target.column_name ?? null,
    disabled_test_ids: target.disabled_test_ids,
    enabled_test_ids: target.enabled_test_ids,
    still_covered: target.still_covered,
    model_enabled: target.model_enabled,
    evidenceLevel: target.evidenceLevel,
  });

function score(
  expected: readonly DbtTestDisabledTarget[],
  actual: readonly DbtTestDisabledTarget[],
) {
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

async function loadCorpus() {
  return JSON.parse(await readFile(corpusPath, 'utf8')) as Corpus;
}

describe('dbt disabled target corpus', () => {
  it('replays independently labeled target identities and scores complete results one to one', async () => {
    const corpus = await loadCorpus();
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual(expectedIds);
    const expected: DbtTestDisabledTarget[] = [];
    const actual: DbtTestDisabledTarget[] = [];
    let unavailableCases = 0;

    for (const item of corpus.cases) {
      const result = compareDbtTestDisabledRegressions({ before: item.before, after: item.after });
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      if (item.diagnostics) {
        unavailableCases += 1;
        expect(result.diagnostics, item.id).toEqual(item.diagnostics);
      } else {
        expect(result.diagnostics, item.id).toEqual([]);
      }
      expect(score(item.expected, result.targets), item.id).toEqual({
        truePositives: item.expected.length,
        falsePositives: 0,
        misses: 0,
      });
      expected.push(...item.expected);
      actual.push(...result.targets);
    }

    expect(unavailableCases).toBe(1);
    expect(score(expected, actual)).toEqual({ truePositives: 5, falsePositives: 0, misses: 0 });
  });

  it('keeps model and column targets distinct, retains coverage IDs, and ignores display-name similarity', async () => {
    const corpus = await loadCorpus();
    const item = corpus.cases[0]!;
    const result = compareDbtTestDisabledRegressions({ before: item.before, after: item.after });
    expect(result.targets).toEqual(item.expected);
    expect(
      result.targets.find(
        ({ model_id, column_name }) => model_id === 'model.shop.orders' && column_name === 'status',
      ),
    ).toMatchObject({
      disabled_test_ids: ['test.shop.orders_status_backup'],
      enabled_test_ids: ['test.shop.orders_status'],
      still_covered: true,
    });
    expect(new Set(result.targets.flatMap(({ disabled_test_ids }) => disabled_test_ids)).size).toBe(
      2,
    );
  });

  it('detects a corrupted complete identity as one extra and one miss', () => {
    const expected: DbtTestDisabledTarget[] = [
      {
        model_id: 'model.shop.orders',
        column_name: 'status',
        disabled_test_ids: ['test.shop.disabled'],
        enabled_test_ids: ['test.shop.remaining'],
        still_covered: true,
        model_enabled: true,
        evidenceLevel: 'model_inferred',
      },
    ];
    const corrupted = [{ ...expected[0]!, enabled_test_ids: ['test.shop.wrong'] }];
    expect(score(expected, corrupted)).toEqual({ truePositives: 0, falsePositives: 1, misses: 1 });
  });
});
