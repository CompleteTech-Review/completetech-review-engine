import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  diffProtobufFieldPresence,
  type ProtobufPresenceDiagnostic,
} from '../src/protobuf-field-presence.js';

type Label = { code: 'lost-explicit-scalar-presence'; fullName: string; fieldNumber: number };
type Case = {
  id: string;
  input: Parameters<typeof diffProtobufFieldPresence>[0];
  expected: Label[];
  measured: boolean;
  coverage?: Array<'unavailable-syntax' | 'incomplete-message'>;
};
type Corpus = { version: number; cases: Case[] };

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/scalar-presence-corpus-v1/corpus.json', import.meta.url),
);
const key = (item: unknown) => JSON.stringify(item);
const label = (item: ProtobufPresenceDiagnostic): Label | undefined =>
  item.code === 'lost-explicit-scalar-presence'
    ? { code: item.code, fullName: item.fullName, fieldNumber: item.fieldNumber }
    : undefined;

function score(expected: readonly Label[], actual: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.findIndex((candidate) => key(candidate) === key(item));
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

describe('protobuf scalar presence corpus v1', () => {
  it('replays exact labels and scores coverage independently from measured accuracy', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'incomplete-message-coverage-only',
      'message-field-and-scalar-type-change-excluded',
      'optional-scalar-loses-synthetic-oneof',
      'pure-field-rename-retains-label-by-number',
      'repeated-scalar-excluded',
      'same-field-number-in-distinct-packages',
      'syntax-unavailable-coverage-only',
    ]);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const expected: Label[] = [];
    const actual: Label[] = [];
    const coverage: string[] = [];
    for (const item of corpus.cases) {
      const result = diffProtobufFieldPresence(item.input);
      const labels = result.diagnostics.flatMap((diagnostic) => {
        const found = label(diagnostic);
        return found ? [found] : [];
      });
      const uncertainty = result.diagnostics.flatMap((diagnostic) =>
        item.coverage?.includes(diagnostic.code as (typeof item.coverage)[number])
          ? [diagnostic.code]
          : [],
      );
      if (item.measured) {
        expect(result.status, `${item.id}: measured status`).toBe('compared');
        expect(score(item.expected, labels), `${item.id}: exact labels`).toEqual({
          truePositives: item.expected.length,
          extras: 0,
          misses: 0,
          precision: item.expected.length ? 1 : null,
          recall: item.expected.length ? 1 : null,
        });
        expected.push(...item.expected);
        actual.push(...labels);
      } else {
        expect(result.status, `${item.id}: coverage status`).toBe('inconclusive');
        expect(labels, `${item.id}: excluded from measured labels`).toEqual([]);
        expect(uncertainty.sort(), `${item.id}: uncertainty`).toEqual(item.coverage?.sort());
        coverage.push(item.id);
      }
    }

    expect(score(expected, actual)).toEqual({
      truePositives: 3,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(coverage.sort()).toEqual([
      'incomplete-message-coverage-only',
      'syntax-unavailable-coverage-only',
    ]);

    const wrongLabel: Label = { ...expected[0]!, fieldNumber: 999 };
    expect(score([wrongLabel], [expected[0]!])).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
