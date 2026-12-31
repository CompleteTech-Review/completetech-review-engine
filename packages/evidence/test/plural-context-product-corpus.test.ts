import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkI18nextContextPluralMatrix,
  I18NEXT_CONTEXT_PLURAL_MATRIX_VERSION,
  type I18nextContextPluralMatrixDiagnostic as Diagnostic,
  type I18nextContextPluralMatrixInput,
  type I18nextContextPluralMatrixResult,
  type I18nextPluralNamespaceInventory,
} from '../src/i18next-context-plural-matrix.js';

interface Case {
  id: string;
  families: {
    locale: string;
    namespace: string;
    baseKey: string;
    mappings: [context: string, category: string, resourceKey: string][];
  }[];
  target: I18nextPluralNamespaceInventory[];
  expected: Pick<I18nextContextPluralMatrixResult, 'status' | 'diagnostics'>;
}

const path = new URL(
  '../../../fixtures/evaluation/plural-context-product-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(path, 'utf8')) as {
  corpusId: string;
  checkerVersion: string;
  contexts: string[];
  categories: Record<string, string[]>;
  cases: Case[];
};

// Requirements come only from the local product, even when a mapping is missing.
function inputFor({ id, families, target }: Case): I18nextContextPluralMatrixInput {
  return {
    file: `locales/${id}.json`,
    requiredCombinations: families.flatMap(({ mappings: _, ...family }) =>
      corpus.contexts.flatMap((context) =>
        corpus.categories[family.locale]!.map((category) => ({ ...family, context, category })),
      ),
    ),
    combinations: families.flatMap(({ mappings, ...family }) =>
      mappings.map(([context, category, resourceKey]) => ({
        ...family,
        context,
        category,
        resourceKey,
      })),
    ),
    target,
  };
}

type Observation = Diagnostic & { caseId: string };

function identity({ caseId, code, locale, namespace, baseKey, context, category }: Observation) {
  return JSON.stringify([caseId, code, locale, namespace, baseKey, context, category]);
}

function score(expected: Observation[], actual: Observation[]) {
  const remaining = expected.map(identity);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(identity(observation));
    if (index === -1) continue;
    remaining.splice(index, 1);
    truePositives++;
  }
  return {
    truePositives,
    falsePositives: actual.length - truePositives,
    falseNegatives: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function observations(cases: Case[], source: (entry: Case) => readonly Diagnostic[]) {
  return cases.flatMap((entry) => source(entry).map((item) => ({ ...item, caseId: entry.id })));
}

const labels = observations(corpus.cases, (entry) => entry.expected.diagnostics);
const replay = (entry: Case) => checkI18nextContextPluralMatrix(inputFor(entry)).diagnostics;
const missing = (item: Diagnostic) => item.code === 'missing-plural-combination';

describe('i18next plural context product corpus v1', () => {
  it('pins the case inventory, category sets and checker', () => {
    expect(corpus.corpusId).toBe('plural-context-product-corpus-v1');
    expect(corpus.checkerVersion).toBe(I18NEXT_CONTEXT_PLURAL_MATRIX_VERSION);
    expect(corpus.contexts).toEqual(['owner', 'guest']);
    expect(corpus.categories).toEqual({
      en: ['one', 'other'],
      ar: ['zero', 'one', 'two', 'few', 'many', 'other'],
    });
    expect(corpus.cases.map(({ id }) => id).sort()).toEqual([
      'absent-namespace',
      'conflicting-keys',
      'guest-gap',
      'partial-inventory',
      'repaired',
      'shared-key',
      'two-families',
      'unresolved',
      'zero-gap',
    ]);
  });

  it.each(corpus.cases)('checks $id against literal status and diagnostics', (entry) => {
    const input = inputFor(entry);
    expect(checkI18nextContextPluralMatrix(input)).toStrictEqual({
      file: input.file,
      validatorVersion: corpus.checkerVersion,
      evidenceLevel: 'static_tool',
      ...entry.expected,
    });
  });

  it('scores confirmed gaps, unknowns, unresolved mappings and conflicts separately', () => {
    const actual = observations(corpus.cases, replay);
    for (const [code, count] of [
      ['missing-plural-combination', 2],
      ['unknown-plural-combination', 5],
      ['unresolved-plural-combination', 1],
      ['ambiguous-key-mapping', 2],
    ] as const) {
      const matches = (item: Diagnostic) => item.code === code;
      const result = score(labels.filter(matches), actual.filter(matches));
      console.info(code, result);
      expect(result, code).toEqual({
        truePositives: count,
        falsePositives: 0,
        falseNegatives: 0,
        precision: 1,
        recall: 1,
      });
    }
  });

  it('repairs one cell and penalizes moving the gap from guest to owner', () => {
    const gap = corpus.cases.find(({ id }) => id === 'guest-gap')!;
    const repaired = corpus.cases.find(({ id }) => id === 'repaired')!;
    const inbox = gap.target.find((item) => item.locale === 'en' && item.namespace === 'inbox')!;
    expect(inbox.complete).toBe(true);
    expect(inbox.keys).toEqual(['reply_owner_one', 'reply_owner_other', 'reply_guest_one']);
    expect(gap.families.map(({ locale, namespace }) => [locale, namespace]).sort()).toEqual([
      ['ar', 'archive'],
      ['ar', 'inbox'],
      ['en', 'archive'],
      ['en', 'inbox'],
    ]);
    for (const control of gap.target.filter((item) => item !== inbox)) {
      expect(control.keys).toContain('reply_guest_other');
    }

    const withInboxKeys = (keys: string[]) =>
      gap.target.map((item) => (item === inbox ? { ...item, keys } : item));
    const complete = [...inbox.keys, 'reply_guest_other'];
    expect(repaired.families).toEqual(gap.families);
    expect(repaired.target).toEqual(withInboxKeys(complete));
    expect(repaired.expected).toEqual({ status: 'checked', diagnostics: [] });

    const moved = withInboxKeys(complete.filter((key) => key !== 'reply_owner_other'));
    const actual = observations(corpus.cases, (entry) =>
      replay(entry === gap ? { ...gap, target: moved } : entry),
    ).filter(missing);
    expect(actual).toContainEqual({
      ...gap.expected.diagnostics[0],
      caseId: gap.id,
      context: 'owner',
      resourceKey: 'reply_owner_other',
    });
    expect(score(labels.filter(missing), actual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('requires every coordinate and consumes a label only once', () => {
    const cell = labels.find(missing)!;
    for (const field of ['caseId', 'locale', 'namespace', 'baseKey', 'context', 'category']) {
      expect(score([cell], [{ ...cell, [field]: 'different' }]), field).toMatchObject({
        truePositives: 0,
        falsePositives: 1,
        falseNegatives: 1,
      });
    }
    expect(score([cell], [cell, cell])).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
    });
  });
});
