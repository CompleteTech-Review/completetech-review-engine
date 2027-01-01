import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareSpdxDocumentReferenceBindings,
  type SpdxDocumentReferenceBindingInput,
  type SpdxDocumentReferenceBindingResult,
} from '../src/spdx-document-reference-binding.js';

type Labels = Pick<SpdxDocumentReferenceBindingResult, 'status' | 'changes' | 'diagnostics'>;

interface CorpusCase {
  id: string;
  input: SpdxDocumentReferenceBindingInput;
  expected: Labels;
}

const fixture = new URL(
  '../../../fixtures/evaluation/spdx-reference-scope-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as { id: string; cases: CorpusCase[] };

function score<T>(actual: readonly T[], expected: readonly T[]) {
  const remaining = [...expected];
  for (const row of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(row, label));
    if (index !== -1) remaining.splice(index, 1);
  }
  const matches = expected.length - remaining.length;
  return {
    matches,
    extras: actual.length - matches,
    misses: remaining.length,
    predicted: actual.length,
    labeled: expected.length,
    precision: actual.length ? matches / actual.length : null,
    recall: expected.length ? matches / expected.length : null,
  };
}

function replay() {
  return corpus.cases.map(({ id, input, expected }) => ({
    id,
    actual: compareSpdxDocumentReferenceBindings(input),
    expected,
  }));
}

describe('PolicyAudit SPDX reference scope corpus v1', () => {
  it('retains the same package versions and exact expressions across all six cases', () => {
    expect(corpus.id).toBe('spdx-reference-scope-corpus-v1');
    expect(corpus.cases.map(({ id }) => id)).toEqual([
      'shared-alias-changes',
      'unchanged-aliases',
      'unused-binding-edit',
      'duplicate-binding',
      'absent-binding',
      'moved-observation',
    ]);
    for (const { id, input } of corpus.cases) {
      const expressions = (side: 'before' | 'after') =>
        input[side].observations.map(({ name, version, expression }) => [
          name,
          version,
          expression,
        ]);
      expect(expressions('before'), id).toEqual(expressions('after'));
    }
  });

  it.each(corpus.cases)(
    '$id matches the complete scoped changes and diagnostics',
    ({ input, expected }) => {
      expect(compareSpdxDocumentReferenceBindings(input)).toStrictEqual({
        validatorVersion: '1.0.0',
        evidenceLevel: 'model_inferred',
        ...expected,
      });
    },
  );

  it('scores changes and inconclusive diagnostics separately within case boundaries', () => {
    const results = replay();
    const changes = (side: 'actual' | 'expected') =>
      results.flatMap((row) => row[side].changes.map((change) => ({ id: row.id, change })));
    const diagnostics = (side: 'actual' | 'expected') =>
      results.flatMap((row) =>
        row[side].diagnostics.map((diagnostic) => ({ id: row.id, diagnostic })),
      );
    const changeScore = score(changes('actual'), changes('expected'));
    const diagnosticScore = score(diagnostics('actual'), diagnostics('expected'));
    console.info('SPDX reference scope v1', { changeScore, diagnosticScore });
    expect(changeScore).toEqual({
      matches: 2,
      extras: 0,
      misses: 0,
      predicted: 2,
      labeled: 2,
      precision: 1,
      recall: 1,
    });
    expect(diagnosticScore).toEqual({
      matches: 3,
      extras: 0,
      misses: 0,
      predicted: 3,
      labeled: 3,
      precision: 1,
      recall: 1,
    });
  });

  it('loses credit when only the source document changes on a shared alias', () => {
    const { actual, expected } = replay()[0]!;
    const [first, second] = actual.changes;
    expect(first).toMatchObject({
      documentRef: second!.documentRef,
      licenseRef: second!.licenseRef,
      namespaceChanged: true,
      checksumIdentityChanged: false,
    });
    expect(second).toMatchObject({ namespaceChanged: false, checksumIdentityChanged: true });
    expect(first!.sourceDocument).not.toBe(second!.sourceDocument);
    const misplaced = [{ ...first!, sourceDocument: second!.sourceDocument }, second!];
    expect(score(misplaced, expected.changes)).toEqual({
      matches: 1,
      extras: 1,
      misses: 1,
      predicted: 2,
      labeled: 2,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('cannot use a duplicate prediction to cover a missed change', () => {
    const { actual, expected } = replay()[0]!;
    const first = actual.changes[0]!;
    expect(score([first, first], expected.changes)).toMatchObject({
      matches: 1,
      extras: 1,
      misses: 1,
    });
  });
});
