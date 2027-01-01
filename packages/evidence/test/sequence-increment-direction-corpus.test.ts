import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareMigrationSequenceSteps,
  type MigrationSequenceStepDiagnostic as Diagnostic,
  type MigrationSequenceStepsInput,
  type SequenceDefinition,
  type SequenceIdentity,
} from '../src/migration-sequence-step.js';

type Metadata = Pick<SequenceDefinition, 'start' | 'minValue' | 'maxValue'>;
interface Change extends SequenceIdentity {
  before: string;
  after: string;
  beforeMetadata?: Metadata;
  afterMetadata?: Metadata;
  label: 'reversal' | 'magnitude' | 'both' | 'clean';
}

interface Case {
  id: string;
  sources: MigrationSequenceStepsInput['sources'];
  sequences: Change[];
}

const path = new URL(
  '../../../fixtures/evaluation/sequence-increment-direction-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
  version: number;
  cases: Case[];
  unsupported: { id: string; input: MigrationSequenceStepsInput }[];
};

function replay(item: Case) {
  function inventory(side: 'before' | 'after') {
    const sequences = item.sequences.map((row): SequenceDefinition => ({
      schema: row.schema,
      name: row.name,
      increment: { kind: 'integer', value: row[side] },
      ...(side === 'before' ? row.beforeMetadata : row.afterMetadata),
    }));
    return { complete: true, sequences };
  }
  const after = inventory('after');
  // Pair the shared names by schema even when inventory order changes.
  after.sequences.reverse();
  return compareMigrationSequenceSteps({
    before: inventory('before'),
    after,
    renames: [],
    sources: item.sources,
  });
}

function snapshot(value: bigint) {
  return {
    increment: value.toString(),
    magnitude: (value < 0n ? -value : value).toString(),
    direction: value < 0n ? 'descending' : 'ascending',
  } as const;
}

function expected(item: Case): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  for (const row of item.sequences) {
    const a = BigInt(row.before);
    const b = BigInt(row.after);
    const reversal = a * b < 0n;
    const magnitude = a !== b && a !== -b;
    const label = reversal ? (magnitude ? 'both' : 'reversal') : magnitude ? 'magnitude' : 'clean';
    const sequence = { schema: row.schema, name: row.name };
    expect(row.label, JSON.stringify([item.id, sequence])).toBe(label);

    const detail = { sequence, before: snapshot(a), after: snapshot(b), sources: item.sources };
    if (reversal) diagnostics.push({ ...detail, code: 'sequence-increment-sign-reversal' });
    if (magnitude) diagnostics.push({ ...detail, code: 'sequence-increment-magnitude-change' });
  }
  return diagnostics;
}

function score(actual: readonly Diagnostic[], labels: readonly Diagnostic[]) {
  const unmatched = [...labels];
  let tp = 0;
  for (const diagnostic of actual) {
    const index = unmatched.findIndex((label) => isDeepStrictEqual(label, diagnostic));
    if (index === -1) continue;
    unmatched.splice(index, 1);
    tp++;
  }
  return { tp, fp: actual.length - tp, fn: unmatched.length };
}

describe('DataGuard sequence increment direction corpus v1', () => {
  it('scores exactly matched diagnostics for known increments', () => {
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'reverse-ascending',
      'reverse-descending',
      'adjacent-ascending',
      'adjacent-descending',
      'reverse-and-shrink',
      'shared-name',
      'unchanged',
      'metadata-only',
    ]);
    const total = { tp: 0, fp: 0, fn: 0, cleanSequences: 0 };
    for (const item of corpus.cases) {
      const labels = expected(item);
      const result = replay(item);
      expect(result.inconclusive, item.id).toEqual([]);
      const counts = score(result.diagnostics, labels);
      expect(counts, item.id).toEqual({ tp: labels.length, fp: 0, fn: 0 });
      total.tp += counts.tp;
      total.fp += counts.fp;
      total.fn += counts.fn;
      total.cleanSequences += item.sequences.filter((row) => row.label === 'clean').length;
    }
    const precision = total.tp / (total.tp + total.fp);
    const recall = total.tp / (total.tp + total.fn);
    console.info('Sequence increment corpus v1', { ...total, precision, recall });
    expect(total).toEqual({ tp: 8, fp: 0, fn: 0, cleanSequences: 3 });
    expect(precision).toBe(1);
    expect(recall).toBe(1);
  });

  it('charges one miss and one extra for a changed schema and consumes duplicates once', () => {
    const item = corpus.cases.find(({ id }) => id === 'shared-name')!;
    const actual = replay(item).diagnostics;
    const labels = expected(item);
    const changed = labels.map((label, index) =>
      index === 0 ? { ...label, sequence: { ...label.sequence, schema: 'archive' } } : label,
    );
    expect(score(actual, changed)).toEqual({ tp: 1, fp: 1, fn: 1 });
    expect(score([...actual, actual[0]!], labels)).toEqual({ tp: 2, fp: 1, fn: 0 });
    expect(score(actual, [...labels, labels[0]!])).toEqual({ tp: 2, fp: 0, fn: 1 });
  });

  it('keeps unknown increments, incomplete inventories and invalid steps outside the score', () => {
    expect(corpus.unsupported.map(({ id }) => id)).toEqual([
      'unknown-increments',
      'incomplete-inventory',
      'zero-increment',
    ]);
    const [unknown, incomplete, zero] = corpus.unsupported;
    const result = compareMigrationSequenceSteps(unknown!.input);
    expect(result.diagnostics).toEqual([]);
    expect(result.inconclusive).toEqual(
      ['archive', 'loans', 'shelves'].map((schema) => ({
        code: 'inconclusive',
        reason: 'unknown-increment',
        sequence: { schema, name: 'ticket_seq' },
      })),
    );
    const partial = compareMigrationSequenceSteps(incomplete!.input);
    expect(partial.diagnostics).toEqual([]);
    expect(partial.inconclusive).toEqual([
      { code: 'inconclusive', reason: 'incomplete-inventory' },
    ]);
    expect(() => compareMigrationSequenceSteps(zero!.input)).toThrow('invalid sequence increment');
  });
});
