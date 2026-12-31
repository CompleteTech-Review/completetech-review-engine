import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import { compareModelOutputEnumNullMembership } from '../src/model-output-enum-null-membership.js';

interface Label {
  code: string;
  path: readonly string[];
}

type Observation = Label & { caseId: string };
type CorpusCase = { id: string; before: unknown; after: unknown } & (
  { kind: 'seeded' | 'clean'; expected: Label[] } | { kind: 'inconclusive' }
);

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/enum-null-admission-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { version: number; cases: CorpusCase[] };

function score(actual: Observation[], expected: Observation[]) {
  const unmatched = [...expected];
  let truePositives = 0;
  for (const finding of actual) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, finding));
    if (index === -1) continue;
    unmatched.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: unmatched.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function replay() {
  const actual: Observation[] = [];
  const expected: Observation[] = [];
  for (const item of corpus.cases) {
    const result = compareModelOutputEnumNullMembership(item.before, item.after);
    expect(result.evidenceLevel, item.id).toBe('model_inferred');
    if (item.kind === 'inconclusive') {
      expect(result.status, item.id).toBe('inconclusive');
      expect(result.diagnostics, item.id).toEqual([
        { code: 'inconclusive', evidenceLevel: 'model_inferred' },
      ]);
      continue;
    }

    expect(result.status, item.id).toBe('complete');
    for (const diagnostic of result.diagnostics) {
      expect(diagnostic.evidenceLevel, item.id).toBe('model_inferred');
      if (!('path' in diagnostic)) throw new Error(`Missing path in ${item.id}`);
      actual.push({ caseId: item.id, code: diagnostic.code, path: diagnostic.path });
    }
    for (const label of item.expected) expected.push({ caseId: item.id, ...label });
  }
  return { actual, expected };
}

describe('ModelGuard enum null admission corpus v1', () => {
  it('covers isolated and coordinated edits, clean controls and unsupported shapes', () => {
    expect(corpus.version).toBe(1);
    const ids = (kind: CorpusCase['kind']) =>
      corpus.cases.filter((item) => item.kind === kind).map((item) => item.id);
    expect(ids('seeded')).toEqual([
      'enum-adds-null',
      'restrictive-enum-removed',
      'type-adds-null',
      'both-add-null',
      'nested-versus-dotted',
      'sibling-admissions',
    ]);
    expect(ids('clean')).toEqual([
      'restrictive-enum-blocks-type-edit',
      'type-blocks-enum-edit',
      'literal-null-string',
      'swap-blocking-constraint',
      'both-preserve-admission',
      'null-withdrawn',
      'property-presence-only',
      'unchanged',
    ]);
    expect(ids('inconclusive')).toEqual(['unsupported-composition', 'nonprimitive-enum']);
    for (const item of corpus.cases) {
      if (item.kind === 'seeded') expect(item.expected.length, item.id).toBeGreaterThan(0);
      if (item.kind === 'clean') expect(item.expected, item.id).toEqual([]);
    }
  });

  it('matches supported findings once by case, direction and exact path segments', () => {
    const { actual, expected } = replay();
    expect(score(actual, expected)).toEqual({
      truePositives: 7,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('counts a wrong property or reversed direction as both an extra and a miss', () => {
    const { actual, expected } = replay();
    const caseId = 'nested-versus-dotted';
    const findings = actual.filter((item) => item.caseId === caseId);
    const label = expected.find((item) => item.caseId === caseId)!;
    for (const wrong of [
      { ...label, path: ['result.status'] },
      { ...label, code: 'ceased-admitting-null' },
    ]) {
      expect(score(findings, [wrong])).toEqual({
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 1,
        precision: 0,
        recall: 0,
      });
    }
  });
});
