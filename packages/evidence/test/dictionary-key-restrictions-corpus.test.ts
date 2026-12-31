import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareModelOutputPropertyNames,
  type ModelOutputPropertyNamesDiagnostic,
} from '../src/model-output-property-names.js';

interface PullRequest {
  id: string;
  before: unknown;
  after: unknown;
  expected: ModelOutputPropertyNamesDiagnostic[];
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/dictionary-key-restrictions-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: PullRequest[] };

interface Finding {
  prId: string;
  diagnostic: ModelOutputPropertyNamesDiagnostic;
}

function score(expected: readonly Finding[], actual: readonly Finding[]) {
  const remaining = [...expected];
  for (const finding of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ModelGuard dictionary key restrictions corpus v1', () => {
  const replays = corpus.cases.map(({ id, before, after, expected }) => ({
    id,
    expected,
    result: compareModelOutputPropertyNames(before, after),
  }));
  const labels = replays.flatMap(({ id, expected }) =>
    expected.map((diagnostic) => ({ prId: id, diagnostic })),
  );
  const findings = replays.flatMap(({ id, result }) =>
    result.diagnostics.map((diagnostic) => ({ prId: id, diagnostic })),
  );

  it.each(replays)('matches every diagnostic for $id', ({ expected, result }) => {
    expect(result).toStrictEqual({
      validatorVersion: '1.0.0',
      status: 'complete',
      evidenceLevel: 'model_inferred',
      diagnostics: expected,
    });
  });

  it('scores the full set of seeded and clean PRs one to one', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id, expected }) => [id, expected.length])).toEqual([
      ['remove-all-score-restrictions', 3],
      ['drop-separate-length-limits', 2],
      ['remove-label-enum', 1],
      ['widen-key-domain', 3],
      ['value-type-only', 0],
      ['reorder-and-repeat-names', 0],
      ['narrow-key-limits', 0],
      ['unrelated-output-edits', 0],
    ]);
    const metrics = score(labels, findings);
    console.info('ModelGuard dictionary key restrictions v1', metrics);
    expect(metrics).toEqual({
      truePositives: 9,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects attribution to a dotted sibling and counts duplicate findings only once', () => {
    const expected = labels.filter(({ prId }) => prId === 'remove-all-score-restrictions');
    const actual = findings.filter(({ prId }) => prId === 'remove-all-score-restrictions');
    const first = actual[0]!;
    const sibling = {
      ...first,
      diagnostic: { ...first.diagnostic, path: ['analysis.scores'] },
    };
    expect(score(expected, [sibling, ...actual.slice(1)])).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
    expect(score(expected, [...actual, first])).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 3 / 4,
      recall: 1,
    });
  });

  it('gives no credit for the same dictionary and restriction on a different PR', () => {
    const original = findings.find(({ prId }) => prId === 'remove-label-enum')!;
    const moved = { ...original, prId: 'value-type-only' };
    const pair = labels.filter(({ prId }) => prId === original.prId || prId === moved.prId);
    expect(score(pair, [original]).truePositives).toBe(1);
    expect(score(pair, [moved])).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
