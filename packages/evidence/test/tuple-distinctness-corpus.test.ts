import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareModelOutputTupleUniqueConflicts,
  type ModelOutputTupleUniqueConflictsDiagnostic,
  type ModelOutputTupleUniqueConflictsResult,
} from '../src/model-output-tuple-unique-conflicts.js';

interface SimpleSlot {
  readonly type: string | readonly string[];
  readonly enum: readonly (string | number | boolean | null)[];
}

interface SimpleTuple {
  readonly type: 'array';
  readonly prefixItems: readonly SimpleSlot[];
  readonly minItems: number;
  readonly uniqueItems: boolean;
}

interface SimpleSchema {
  readonly type: 'object';
  readonly properties: Readonly<Record<string, SimpleTuple>>;
  readonly required?: readonly string[];
}

interface CorpusCase {
  readonly id: string;
  readonly before: unknown;
  readonly after: unknown;
  readonly expected: ModelOutputTupleUniqueConflictsResult;
}

interface PositiveWitness {
  readonly caseId: string;
  readonly property: string;
  readonly positions: readonly number[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/tuple-distinctness-v1/corpus.json', import.meta.url),
);

function valueIdentity(value: string | number | boolean | null): string {
  const type = value === null ? 'null' : typeof value === 'number' ? 'number' : typeof value;
  return `${type}:${JSON.stringify(value === 0 ? 0 : value)}`;
}

function compatibleValues(slot: SimpleSlot): string[] {
  const types = new Set(typeof slot.type === 'string' ? [slot.type] : slot.type);
  return slot.enum
    .filter((entry) => {
      const type =
        entry === null
          ? 'null'
          : typeof entry === 'number'
            ? Number.isInteger(entry)
              ? 'integer'
              : 'number'
            : typeof entry;
      return types.has(type) || (type === 'integer' && types.has('number'));
    })
    .map(valueIdentity);
}

/** Brute-force enumerator for tiny supported tuple prefixes to cross-check hand labels. */
function hasDistinctMandatoryAssignment(tuple: SimpleTuple): boolean {
  const domains = tuple.prefixItems.slice(0, tuple.minItems).map(compatibleValues);
  const used = new Set<string>();
  function search(index: number): boolean {
    if (index === domains.length) return true;
    for (const candidate of domains[index]!) {
      if (used.has(candidate)) continue;
      used.add(candidate);
      if (search(index + 1)) return true;
      used.delete(candidate);
    }
    return false;
  }
  return search(0);
}

function witnessKey(witness: PositiveWitness): string {
  return JSON.stringify([witness.caseId, witness.property, witness.positions]);
}

function extractWitnesses(
  caseId: string,
  diagnostics: readonly ModelOutputTupleUniqueConflictsDiagnostic[],
): PositiveWitness[] {
  const witnesses: PositiveWitness[] = [];
  for (const diagnostic of diagnostics) {
    if (diagnostic.code === 'newly-impossible-required-tuple-prefix') {
      witnesses.push({
        caseId,
        property: diagnostic.property,
        positions: diagnostic.positions,
      });
    }
  }
  return witnesses;
}

/** Scores positive witnesses one to one; duplicate actual witnesses match at most once. */
function scoreWitnesses(expected: readonly PositiveWitness[], actual: readonly PositiveWitness[]) {
  const remaining = new Map<string, number>();
  for (const item of expected) {
    const k = witnessKey(item);
    remaining.set(k, (remaining.get(k) ?? 0) + 1);
  }
  let truePositives = 0;
  let falsePositives = 0;
  for (const item of actual) {
    const k = witnessKey(item);
    const count = remaining.get(k) ?? 0;
    if (count > 0) {
      truePositives++;
      remaining.set(k, count - 1);
    } else {
      falsePositives++;
    }
  }
  const misses = [...remaining.values()].reduce((sum, count) => sum + count, 0);
  return {
    truePositives,
    falsePositives,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

describe('ModelGuard tuple distinctness corpus v1', () => {
  it('matches independent exact outputs, cross-checks tiny domains, and separates unsupported inputs', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
      version: number;
      cases: CorpusCase[];
    };
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map((item) => item.id)).toEqual([
      'mandatory-subset-conflict',
      'nonadjacent-subset-conflict',
      'reassignment-succeeds',
      'optional-suffix-ignored',
      'typed-primitives-distinct',
      'typed-integer-number-conflict',
      'removed-uniqueness-constraint',
      'unsupported-items-keyword',
      'duplicate-enum-entry',
    ]);

    const expectedWitnesses: PositiveWitness[] = [];
    const actualWitnesses: PositiveWitness[] = [];
    const unsupportedIds: string[] = [];

    for (const item of corpus.cases) {
      const actual = compareModelOutputTupleUniqueConflicts(item.before, item.after);
      expect(actual, item.id).toEqual(item.expected);

      if (item.expected.status === 'inconclusive') {
        unsupportedIds.push(item.id);
        continue;
      }

      const beforeSchema = item.before as SimpleSchema;
      const afterSchema = item.after as SimpleSchema;
      const afterRequired = new Set(afterSchema.required ?? []);
      const beforeRequired = new Set(beforeSchema.required ?? []);
      const enumeratedConflicts: string[] = [];
      for (const [property, afterTuple] of Object.entries(afterSchema.properties)) {
        if (!afterRequired.has(property) || !afterTuple.uniqueItems || afterTuple.minItems === 0) {
          continue;
        }
        const afterFeasible = hasDistinctMandatoryAssignment(afterTuple);
        const beforeTuple = beforeSchema.properties[property];
        const beforeAlreadyConflict =
          beforeTuple !== undefined &&
          beforeRequired.has(property) &&
          beforeTuple.uniqueItems &&
          !hasDistinctMandatoryAssignment(beforeTuple);
        if (!afterFeasible && beforeTuple !== undefined && !beforeAlreadyConflict) {
          enumeratedConflicts.push(property);
        }
      }

      const caseExpected = extractWitnesses(item.id, item.expected.diagnostics);
      const caseActual = extractWitnesses(item.id, actual.diagnostics);
      expect(
        caseExpected.map((w) => w.property),
        item.id,
      ).toEqual(enumeratedConflicts);

      for (const witness of caseExpected) {
        const tuple = afterSchema.properties[witness.property]!;
        const union = new Set<string>();
        for (const position of witness.positions) {
          for (const value of compatibleValues(tuple.prefixItems[position]!)) {
            union.add(value);
          }
        }
        expect(union.size, `${item.id}:${witness.property}`).toBeLessThan(witness.positions.length);
      }

      expectedWitnesses.push(...caseExpected);
      actualWitnesses.push(...caseActual);
    }

    expect(unsupportedIds).toEqual(['unsupported-items-keyword', 'duplicate-enum-entry']);

    const score = scoreWitnesses(expectedWitnesses, actualWitnesses);
    console.info('Tuple distinctness witness scores', score);
    expect(score).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    // Duplicate actual witness must be counted only once as a true positive.
    const duplicated = [...actualWitnesses, actualWitnesses[0]!];
    expect(scoreWitnesses(expectedWitnesses, duplicated)).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precision: 0.75,
      recall: 1,
    });

    // Negative control: alter one witness and confirm both a miss and an extra.
    const altered = actualWitnesses.map((witness) =>
      witness.caseId === 'nonadjacent-subset-conflict'
        ? { ...witness, positions: [0, 1] }
        : witness,
    );
    expect(scoreWitnesses(expectedWitnesses, altered)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
