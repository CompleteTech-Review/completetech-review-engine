import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkAriaValueContracts } from '../src/aria-value-contracts.js';

type Diagnostic = { [key: string]: unknown; status: 'valid' | 'invalid' | 'inconclusive' };
interface Case {
  id: string;
  observations: unknown[];
  expected: Diagnostic[];
  mappingRuleUnavailable?: boolean;
}
interface Corpus {
  version: number;
  provenance: Parameters<typeof checkAriaValueContracts>[0]['provenance'];
  inventoryVersion: string;
  inventory: Parameters<typeof checkAriaValueContracts>[0]['inventory'];
  mappings: Parameters<typeof checkAriaValueContracts>[0]['mappings'];
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/aria-value-token-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'seeded-role-accepted-token-disallowed-on-link',
  'seeded-invalid-entry-in-token-list',
  'corrected-token-literal',
  'valid-token-list',
  'dynamic-value',
  'unresolved-role',
  'unavailable-wcag-mapping',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Diagnostic[], expected: readonly Diagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function evaluate(corpus: Corpus, item: Case): readonly Diagnostic[] {
  const mappings = item.mappingRuleUnavailable
    ? { ...corpus.mappings, rules: [] }
    : corpus.mappings;
  return checkAriaValueContracts({
    provenance: corpus.provenance,
    inventoryVersion: corpus.inventoryVersion,
    inventory: corpus.inventory,
    mappings,
    observations: item.observations as Parameters<
      typeof checkAriaValueContracts
    >[0]['observations'],
  }).diagnostics;
}

describe('ARIA value token corpus v1', () => {
  it('replays exact diagnostic identities and reports conclusive counts separately', () => {
    const corpus = loadCorpus();
    const total = { truePositives: 0, extras: 0, misses: 0 };
    let conclusiveObservations = 0;
    let inconclusiveObservations = 0;

    for (const item of corpus.cases) {
      const actual = evaluate(corpus, item);
      expect(actual.length, `${item.id}: one result per observation`).toBe(
        item.observations.length,
      );
      const measured = score(actual, item.expected);
      expect(measured.extras, `${item.id}: extra diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      const expectedInconclusive = item.expected.every(({ status }) => status === 'inconclusive');
      expect(
        actual.every(({ status }) => status === 'inconclusive'),
        item.id,
      ).toBe(expectedInconclusive);
      if (expectedInconclusive) {
        inconclusiveObservations += actual.length;
      } else {
        conclusiveObservations += actual.length;
        total.truePositives += measured.truePositives;
        total.extras += measured.extras;
        total.misses += measured.misses;
      }
    }

    console.info('ARIA value corpus conclusive scores', {
      ...total,
      conclusiveObservations,
      inconclusiveObservations,
    });
    expect(total).toEqual({ truePositives: 4, extras: 0, misses: 0 });
    expect(conclusiveObservations).toBe(4);
    expect(inconclusiveObservations).toBe(3);
  });

  it('counts a mutated diagnostic identity as one extra and one miss', () => {
    const corpus = loadCorpus();
    const seeded = corpus.cases.find(
      ({ id }) => id === 'seeded-role-accepted-token-disallowed-on-link',
    )!;
    const actual = evaluate(corpus, seeded);
    const mutated = [{ ...seeded.expected[0]!, role: 'button' as const }];
    expect(score(actual, mutated)).toEqual({ truePositives: 0, extras: 1, misses: 1 });
  });
});
