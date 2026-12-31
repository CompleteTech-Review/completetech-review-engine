import { readFileSync } from 'node:fs';
import { assert, describe, expect, it } from 'vitest';
import {
  compareGoInternalImportBoundaries,
  type GoInternalBoundaryViolation,
  type GoInternalImportRevision,
} from '../src/go-internal-import-boundary.js';

type Pair = { id: string; before: string; after: string };
type Label = GoInternalBoundaryViolation & { caseId: string };

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/go-nested-boundary-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  schemaVersion: number;
  corpusId: string;
  revisions: Record<string, GoInternalImportRevision>;
  cases: (Pair & { labels: GoInternalBoundaryViolation[] })[];
  unavailable: Pair[];
};

function revision(name: string) {
  const value = corpus.revisions[name];
  assert.isDefined(value, name);
  return value;
}

function input({ before, after }: Pair) {
  return { before: revision(before), after: revision(after) };
}

function identity({ caseId, importer, target, boundary, status }: Label) {
  return JSON.stringify([caseId, importer, target, boundary, status]);
}

function score(expected: readonly Label[], actual: readonly Label[]) {
  const unmatched = expected.map(identity);
  let matches = 0;
  for (const observation of actual) {
    const index = unmatched.indexOf(identity(observation));
    if (index === -1) continue;
    unmatched.splice(index, 1);
    matches++;
  }
  return {
    matches,
    extras: actual.length - matches,
    misses: unmatched.length,
    precision: actual.length ? matches / actual.length : null,
    recall: expected.length ? matches / expected.length : null,
  };
}

function replay() {
  const expected: Label[] = [];
  const actual: Label[] = [];
  for (const entry of corpus.cases) {
    const result = compareGoInternalImportBoundaries(input(entry));
    assert(result.status === 'complete', entry.id);
    expect(result.evidenceCeiling).toBe('static_tool');
    for (const label of entry.labels) expected.push({ ...label, caseId: entry.id });
    for (const violation of result.violations) actual.push({ ...violation, caseId: entry.id });
  }
  return { expected, actual };
}

describe('ArchGuard nested Go internal boundary corpus v1', () => {
  it('tracks the direct codec import across both scopes, including its duplicate', () => {
    expect(corpus.schemaVersion).toBe(1);
    expect(corpus.corpusId).toBe('go-nested-boundary-corpus-v1');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'both-to-outer-only',
      'outer-only-to-outside',
      'outside-retained',
      'return-inside-both',
    ]);
    const codecImporters = (name: string) =>
      revision(name).inventory.packages.flatMap(({ importPath, imports }) =>
        imports
          .filter((target) => target === 'example.org/shop/pay/internal/card/internal/codec')
          .map(() => importPath),
      );
    expect(codecImporters('insideBoth')).toEqual(['example.org/shop/pay/internal/card/api']);
    expect(codecImporters('outerOnly')).toEqual(['example.org/shop/pay/internal/cards/api']);
    expect(codecImporters('outsideBoth')).toEqual([
      'example.org/shop/payout/api',
      'example.org/shop/payout/api',
    ]);
    expect(codecImporters('clean')).toEqual(['example.org/shop/pay/internal/card/api']);
  });

  it('matches each moved and retained boundary once and leaves the repaired case clean', () => {
    const { expected, actual } = replay();
    expect(actual.filter(({ caseId }) => caseId === 'return-inside-both')).toEqual([]);
    expect(actual.map(identity).sort()).toEqual(expected.map(identity).sort());
    expect(score(expected, actual)).toEqual({
      matches: 8,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it.each([
    { importer: 'example.org/shop/pay/internal/cards/api' },
    { target: 'example.org/shop/pay/internal/card/internal/schema' },
    { boundary: 'example.org/shop/pay/internal/card' },
    { status: 'persistent' as const },
  ])('counts one miss and one extra for a corrupted label %j', (change) => {
    const { expected, actual } = replay();
    // Changing the outer boundary to the inner one duplicates a real label.
    const wrong = expected.map((label) =>
      label.caseId === 'outer-only-to-outside' && label.boundary === 'example.org/shop/pay'
        ? { ...label, ...change }
        : label,
    );
    expect(score(wrong, actual)).toEqual({
      matches: 7,
      extras: 1,
      misses: 1,
      precision: 7 / 8,
      recall: 7 / 8,
    });
  });

  it('counts an extra copy of an observation only against precision', () => {
    const { expected, actual } = replay();
    expect(score(expected, [...actual, actual[0]!])).toEqual({
      matches: 8,
      extras: 1,
      misses: 0,
      precision: 8 / 9,
      recall: 1,
    });
  });

  it('withholds a verdict for unconfirmed imports and incomplete inventories in either revision', () => {
    expect(corpus.unavailable.map(({ id }) => id)).toEqual([
      'unconfirmed-target',
      'incomplete-list',
    ]);
    for (const entry of corpus.unavailable) {
      const { before, after } = input(entry);
      for (const pair of [
        { before, after },
        { before: after, after: before },
      ]) {
        expect(compareGoInternalImportBoundaries(pair), entry.id).toStrictEqual({
          status: 'inconclusive',
          diagnostics: [{ code: 'inconclusive' }],
          evidenceCeiling: 'static_tool',
        });
      }
    }
  });
});
