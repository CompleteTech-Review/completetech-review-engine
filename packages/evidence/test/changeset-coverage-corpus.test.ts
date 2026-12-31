import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  projectChangesetPackageCoverage,
  type ChangesetCoverageFinding,
} from '../src/changeset-package-coverage.js';
import type { PublicEntryPoint } from '../src/public-export-delta.js';

type Case = {
  id: string;
  input: {
    before: PublicEntryPoint[];
    after: PublicEntryPoint[];
    changesetPackages: string[];
    changesetInventoryComplete: boolean;
  };
  expected: ChangesetCoverageFinding[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/changeset-coverage-corpus-v1/corpus.json', import.meta.url),
);
const expectedIds = [
  'scoped-multi-entry-multi-package-sibling',
  'repaired-head-restores-export',
  'incomplete-discovery-with-wildcard-uncertainty',
];
const key = (item: ChangesetCoverageFinding) => JSON.stringify(item);

function score(
  expected: readonly ChangesetCoverageFinding[],
  actual: readonly ChangesetCoverageFinding[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const definite = (items: readonly ChangesetCoverageFinding[]) =>
  items.filter((item) => item.code !== 'unresolved-star');
const uncertain = (items: readonly ChangesetCoverageFinding[]) =>
  items.filter((item) => item.code === 'unresolved-star');

describe('Changeset package coverage corpus v1', () => {
  it('scores independently labeled omissions and wildcard uncertainty one to one', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);

    const expectedDefinite: ChangesetCoverageFinding[] = [];
    const actualDefinite: ChangesetCoverageFinding[] = [];
    const expectedUncertain: ChangesetCoverageFinding[] = [];
    const actualUncertain: ChangesetCoverageFinding[] = [];
    for (const item of corpus.cases) {
      const actual = projectChangesetPackageCoverage(item.input).findings;
      expect(score(item.expected, actual).extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(score(item.expected, actual).misses, `${item.id}: missing diagnostics`).toBe(0);
      expectedDefinite.push(...definite(item.expected));
      actualDefinite.push(...definite(actual));
      expectedUncertain.push(...uncertain(item.expected));
      actualUncertain.push(...uncertain(actual));
    }

    const definiteScore = score(expectedDefinite, actualDefinite);
    const uncertaintyScore = score(expectedUncertain, actualUncertain);
    expect(definiteScore).toEqual({
      truePositives: 5,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(uncertaintyScore).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const labeled = expectedDefinite[0]!;
    const changedLabel = [{ ...labeled, name: 'changedLabel' } as ChangesetCoverageFinding];
    expect(score(changedLabel, [labeled])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });

  it('preserves findings when declarations and normalized entries are shuffled', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as { cases: Case[] };
    const item = corpus.cases.find((candidate) => candidate.id === expectedIds[0])!;
    const original = projectChangesetPackageCoverage(item.input);
    const shuffled = projectChangesetPackageCoverage({
      ...item.input,
      before: [...item.input.before].reverse().map((entry) => ({
        ...entry,
        exports: [...entry.exports].reverse(),
      })),
      after: [...item.input.after].reverse(),
      changesetPackages: [...item.input.changesetPackages].reverse(),
    });
    expect(shuffled).toEqual(original);
    expect(score(item.expected, shuffled.findings)).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });
});
