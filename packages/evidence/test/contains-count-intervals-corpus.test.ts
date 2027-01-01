import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareModelOutputContains,
  type ModelOutputContainsDiagnostic,
} from '../src/model-output-contains.js';

interface Constraints {
  contains?: { type: 'string'; const: string };
  minContains?: number;
  maxContains?: number;
}

interface Pair {
  id: string;
  before: Constraints;
  after: Constraints;
}

type Label = { path: string[] } & (
  | { code: 'removed-contains'; beforeMin?: number; beforeMax?: number }
  | {
      code: 'decreased-min-contains' | 'increased-max-contains';
      beforeLimit?: number;
      afterLimit?: number;
    }
);

interface SupportedCase extends Pair {
  expected: Label[];
  witnesses: { tooFew?: string[]; tooMany?: string[] };
}

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/contains-count-intervals-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  version: number;
  cases: SupportedCase[];
  inconclusive: (Pair & { afterDialect?: string })[];
};

function schema(
  constraints: Constraints,
  dialect = 'https://json-schema.org/draft/2020-12/schema',
) {
  return {
    $schema: dialect,
    type: 'object',
    properties: { badges: { type: 'array', items: { type: 'string' }, ...constraints } },
  };
}

function shortArrays() {
  let layer: string[][] = [[]];
  const arrays = [...layer];
  for (let length = 1; length <= 4; length++) {
    layer = layer.flatMap((items) => [
      [...items, 'sun'],
      [...items, 'moon'],
    ]);
    arrays.push(...layer);
  }
  return arrays;
}

// Decide acceptance from the items themselves, independently of the comparator.
function violation(rule: Constraints, items: string[]) {
  if (!rule.contains) return;
  const matches = items.filter((item) => item === rule.contains?.const).length;
  if (matches < (rule.minContains ?? 1)) return 'tooFew';
  if (rule.maxContains !== undefined && matches > rule.maxContains) return 'tooMany';
}

interface Observation {
  caseId: string;
  diagnostic: ModelOutputContainsDiagnostic;
}

function score(expected: Observation[], actual: Observation[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index !== -1) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ModelGuard contains count intervals corpus v1', () => {
  const arrays = shortArrays();

  it('pins the case inventory and the enumeration domain', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'implicit-to-zero',
      'two-to-implicit',
      'widen-both',
      'drop-zero-maximum',
      'remove-default',
      'remove-upper-only',
      'remove-both',
      'implicit-to-one',
      'zero-to-implicit',
      'tighten-both',
      'remove-vacuous',
      'add-contains',
      'orphaned-bounds',
      'unchanged',
    ]);
    expect(corpus.inconclusive.map(({ id }) => id)).toEqual([
      'dialect-mismatch',
      'changed-predicate',
      'impossible-interval',
    ]);
    expect(new Set(arrays.map((items) => JSON.stringify(items))).size).toBe(31);
  });

  it.each(corpus.cases)(
    'verifies each newly admitted direction and witness for $id',
    ({ before, after, expected, witnesses }) => {
      for (const rule of [before, after]) {
        if (rule.contains) expect(rule.contains).toEqual({ type: 'string', const: 'sun' });
      }
      const admitted: Record<'tooFew' | 'tooMany', string[][]> = { tooFew: [], tooMany: [] };
      for (const items of arrays) {
        const reason = violation(before, items);
        if (reason && !violation(after, items)) admitted[reason].push(items);
      }

      const codes = new Set<string>();
      for (const direction of ['tooFew', 'tooMany'] as const) {
        if (admitted[direction].length === 0) {
          expect(witnesses[direction]).toBeUndefined();
          continue;
        }
        expect(admitted[direction]).toContainEqual(witnesses[direction]);
        // A single removal diagnostic can explain witnesses on both sides.
        if (!after.contains) codes.add('removed-contains');
        else
          codes.add(direction === 'tooFew' ? 'decreased-min-contains' : 'increased-max-contains');
      }
      expect(expected.map(({ code }) => code)).toEqual([...codes]);
    },
  );

  it.each(corpus.inconclusive)(
    'keeps $id out of the clean cases and score',
    ({ before, after, afterDialect }) => {
      const result = compareModelOutputContains(schema(before), schema(after, afterDialect));
      expect(result.status).toBe('inconclusive');
      expect(result.evidenceLevel).toBe('model_inferred');
      expect(result.diagnostics).toEqual([
        { code: 'inconclusive', evidenceLevel: 'model_inferred' },
      ]);
    },
  );

  it('scores exact case, path, code and bound identities one to one', () => {
    const expected: Observation[] = [];
    const actual: Observation[] = [];
    for (const item of corpus.cases) {
      const result = compareModelOutputContains(schema(item.before), schema(item.after));
      expect(result.status, item.id).toBe('complete');
      expect(result.evidenceLevel, item.id).toBe('model_inferred');
      if (!item.expected.length) expect(result.diagnostics, item.id).toEqual([]);
      for (const label of item.expected) {
        expected.push({
          caseId: item.id,
          diagnostic: { ...label, evidenceLevel: 'model_inferred' },
        });
      }
      for (const diagnostic of result.diagnostics) actual.push({ caseId: item.id, diagnostic });
    }

    const measured = score(expected, actual);
    console.info('Supported contains diagnostics', measured);
    expect(measured).toEqual({
      truePositives: 8,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });

    const changed = structuredClone(expected);
    const first = changed[0]!.diagnostic;
    if (first.code !== 'decreased-min-contains') throw new Error('missing minimum label');
    changed[0]!.diagnostic = { ...first, beforeLimit: 1 };
    expect(score(changed, actual)).toEqual({
      truePositives: 7,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 7 / 8,
      recall: 7 / 8,
    });

    expect(score(expected, [...actual, actual[0]!])).toMatchObject({
      truePositives: 8,
      falsePositives: 1,
    });
    expect(score([...expected, expected[0]!], actual)).toMatchObject({
      truePositives: 8,
      falseNegatives: 1,
    });
  });
});
