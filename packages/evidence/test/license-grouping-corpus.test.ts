import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import {
  compareSpdxExpressionGroupings,
  type SpdxExpressionInventory,
} from '../src/spdx-expression-grouping.js';
import { normalizeLicenseObservations } from '../src/license-expression-normalization.js';

interface CorpusCase {
  id: string;
  name: string;
  version: string;
  before: string;
  after: string;
  label: 'affected' | 'unaffected';
  beforeCanonical?: string;
  afterCanonical?: string;
  beforeNormalized?: string;
  afterNormalized?: string;
  identifiers: string[];
}

const corpus = JSON.parse(
  await readFile(
    new URL('../../../fixtures/evaluation/license-grouping-corpus-v1/corpus.json', import.meta.url),
    'utf8',
  ),
) as {
  version: number;
  scope: string;
  knownLicenses: string[];
  knownExceptions: string[];
  provenance: SpdxExpressionInventory['provenance'];
  cases: CorpusCase[];
  excluded: {
    id: string;
    name: string;
    version: string;
    before: string;
    after: string;
    reason: string;
  }[];
  wrongLabelControl: { name: string; version: string };
};

function inventory(side: 'before' | 'after'): SpdxExpressionInventory {
  return {
    observations: corpus.cases.map((item) => ({
      name: item.name,
      version: item.version,
      expression: item[side],
    })),
    knownLicenses: corpus.knownLicenses,
    knownExceptions: corpus.knownExceptions,
    provenance: corpus.provenance,
  };
}

function identity(name: string, version: string): string {
  return `${name}\0${version}`;
}

function identifiers(node: unknown): string[] {
  if (!node || typeof node !== 'object') return [];
  const value = node as {
    type?: string;
    id?: string;
    license?: unknown;
    exception?: string;
    operands?: unknown[];
    left?: unknown;
    right?: unknown;
  };
  if (value.type === 'license') return [value.id!];
  if (value.type === 'with')
    return [
      ...(typeof value.license === 'string' ? [value.license] : identifiers(value.license)),
      value.exception!,
    ];
  if (value.left || value.right) return [...identifiers(value.left), ...identifiers(value.right)];
  return (value.operands ?? []).flatMap(identifiers);
}

function score(predicted: readonly string[], labelled: readonly string[]) {
  const remaining = new Set(labelled);
  let truePositives = 0;
  for (const label of predicted) {
    if (remaining.delete(label)) truePositives++;
  }
  return {
    truePositives,
    falsePositives: predicted.length - truePositives,
    falseNegatives: remaining.size,
    precision: truePositives / predicted.length,
    recall: truePositives / labelled.length,
  };
}

describe('license grouping corpus v1', () => {
  it('replays structural labels and separately checks normalized evidence and identifier inventories', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.scope).toBe('structural-change-only');

    const result = compareSpdxExpressionGroupings({
      before: inventory('before'),
      after: inventory('after'),
    });
    const changes = new Map(
      result.changes.map((change) => [identity(change.name, change.version), change]),
    );
    const labels = corpus.cases
      .filter((item) => item.label === 'affected')
      .map((item) => identity(item.name, item.version));
    const predicted = [...changes.keys()];

    expect(result.status).toBe('compared');
    expect(new Set(predicted).size).toBe(predicted.length);
    expect(new Set(labels).size).toBe(labels.length);
    expect(score(predicted, labels)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(result.summary).toMatchObject({
      comparedCount: 6,
      changedCount: 4,
      unchangedCount: 2,
      inconclusiveCount: 0,
    });

    const normalizedBefore = normalizeLicenseObservations({ ...inventory('before') });
    const normalizedAfter = normalizeLicenseObservations({ ...inventory('after') });
    for (const item of corpus.cases) {
      const key = identity(item.name, item.version);
      const before = normalizedBefore.packages.find(
        (entry) => identity(entry.name, entry.version) === key,
      )!;
      const after = normalizedAfter.packages.find(
        (entry) => identity(entry.name, entry.version) === key,
      )!;
      expect(before.status, `${item.id} before parses`).toBe('normalized');
      expect(after.status, `${item.id} after parses`).toBe('normalized');
      expect(
        [...new Set(identifiers(before.tree))].sort(),
        `${item.id} before identifier inventory`,
      ).toEqual([...item.identifiers].sort());
      expect(
        [...new Set(identifiers(after.tree))].sort(),
        `${item.id} after identifier inventory`,
      ).toEqual([...item.identifiers].sort());
      expect(new Set(identifiers(before.tree)), `${item.id} inventory unchanged`).toEqual(
        new Set(identifiers(after.tree)),
      );

      if (item.label === 'affected') {
        const change = changes.get(key)!;
        expect(change.before.canonical, `${item.id} before canonical evidence`).toBe(
          item.beforeCanonical,
        );
        expect(change.after.canonical, `${item.id} after canonical evidence`).toBe(
          item.afterCanonical,
        );
        expect(change.before.canonical).not.toBe(change.after.canonical);
      } else {
        expect(changes.has(key), `${item.id} is a clean negative`).toBe(false);
        expect(before.normalized, `${item.id} normalized before evidence`).toBe(
          item.beforeNormalized,
        );
        expect(after.normalized, `${item.id} normalized after evidence`).toBe(item.afterNormalized);
      }
    }

    const sameNameVersions = corpus.cases.filter((item) => item.name === 'versioned-shared-name');
    expect(sameNameVersions.map((item) => item.version)).toEqual(['1.0.0', '2.0.0']);
    expect(changes.has(identity('versioned-shared-name', '1.0.0'))).toBe(false);
    expect(changes.has(identity('versioned-shared-name', '2.0.0'))).toBe(true);
  });

  it('keeps malformed and unresolved catalog examples out of measured negatives', () => {
    const excluded = compareSpdxExpressionGroupings({
      before: {
        observations: corpus.excluded.map(({ name, version, before }) => ({
          name,
          version,
          expression: before,
        })),
        knownLicenses: corpus.knownLicenses,
        knownExceptions: corpus.knownExceptions,
        provenance: corpus.provenance,
      },
      after: {
        observations: corpus.excluded.map(({ name, version, after }) => ({
          name,
          version,
          expression: after,
        })),
        knownLicenses: corpus.knownLicenses,
        knownExceptions: corpus.knownExceptions,
        provenance: corpus.provenance,
      },
    });
    expect(excluded.changes).toEqual([]);
    expect(excluded.inconclusive.map((item) => item.name)).toEqual(
      corpus.excluded.map((item) => item.name),
    );
    expect(
      corpus.excluded.every((item) => !corpus.cases.some((candidate) => candidate.id === item.id)),
    ).toBe(true);
  });

  it('uses exact one-to-one labels and catches a deliberately wrong label', () => {
    const correct = corpus.cases
      .filter((item) => item.label === 'affected')
      .map((item) => identity(item.name, item.version));
    const wrong = identity(corpus.wrongLabelControl.name, corpus.wrongLabelControl.version);
    const measured = score([...correct, wrong], correct);
    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.8,
      recall: 1,
    });
  });
});
