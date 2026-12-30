import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { diffPublicExports, type PublicEntryPoint } from '../src/public-export-delta.js';

type Diagnostic = ReturnType<typeof diffPublicExports>['diagnostics'][number];
type Case = {
  id: string;
  input: { before: PublicEntryPoint[]; after: PublicEntryPoint[] };
  expected: Diagnostic[];
};
const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/release-guard-baseline-v1/corpus.json', import.meta.url),
);
const expectedIds = [
  'removed-by-subpath',
  'value-became-type-only',
  'stable-public-alias',
  'restored-export',
  'unresolved-star-is-uncertain',
  'definite-removal-with-uncertainty',
];
const key = (item: Diagnostic) => JSON.stringify(item);

function score(expected: readonly Diagnostic[], actual: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((label) => key(label) === key(item));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const definite = (items: readonly Diagnostic[]) =>
  items.filter((item) => item.code !== 'unresolved-star');
const uncertain = (items: readonly Diagnostic[]) =>
  items.filter((item) => item.code === 'unresolved-star');

describe('ReleaseGuard baseline corpus v1', () => {
  it('runs every labeled case and reports definite and uncertain scores separately', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: Case[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id).sort()).toEqual([...expectedIds].sort());
    expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);

    const expectedDefinite: Diagnostic[] = [];
    const actualDefinite: Diagnostic[] = [];
    const expectedUncertain: Diagnostic[] = [];
    const actualUncertain: Diagnostic[] = [];
    for (const item of corpus.cases) {
      const actual = diffPublicExports(item.input).diagnostics;
      expect(score(item.expected, actual).extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(score(item.expected, actual).misses, `${item.id}: missing diagnostics`).toBe(0);
      expectedDefinite.push(...definite(item.expected));
      actualDefinite.push(...definite(actual));
      expectedUncertain.push(...uncertain(item.expected));
      actualUncertain.push(...uncertain(actual));
    }

    const definiteScore = score(expectedDefinite, actualDefinite);
    const uncertaintyScore = score(expectedUncertain, actualUncertain);
    console.info('definite removal scores', definiteScore);
    console.info('unresolved-star uncertainty scores', uncertaintyScore);
    expect(definiteScore).toEqual({
      truePositives: 4,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(uncertaintyScore).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const labeled = expectedDefinite[0]!;
    const changedLabel = [{ ...labeled, name: 'changedLabel' }];
    expect(score(changedLabel, [labeled])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
