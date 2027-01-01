import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareFormatJsTranslationKeyDrift,
  type FormatJsTranslationKeyDriftDiagnostic,
  type FormatJsTranslationKeyDriftInput,
} from '../src/formatjs-translation-key-drift.js';

interface Case {
  id: string;
  revision: string;
  input: FormatJsTranslationKeyDriftInput;
  expected: FormatJsTranslationKeyDriftDiagnostic[];
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/translation-provenance-corpus-v1/', import.meta.url),
);
const caseFiles = [
  'corrected-french-only.json',
  'independent-clean-revision.json',
  'seeded-two-locale-revisions.json',
];

function diagnosticKey(value: FormatJsTranslationKeyDriftDiagnostic): string {
  return JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
}

function score(
  actual: readonly FormatJsTranslationKeyDriftDiagnostic[],
  expected: readonly FormatJsTranslationKeyDriftDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex(
      (label) => diagnosticKey(label) === diagnosticKey(diagnostic),
    );
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    falsePositives,
    misses,
    precision:
      truePositives + falsePositives ? truePositives / (truePositives + falsePositives) : null,
    recall: truePositives + misses ? truePositives / (truePositives + misses) : null,
  };
}

function loadCases(): Case[] {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort();
  expect(files).toEqual([...caseFiles].sort());
  const cases = files.map(
    (name) => JSON.parse(readFileSync(`${directory}/${name}`, 'utf8')) as Case,
  );
  expect(new Set(cases.map(({ id }) => id)).size).toBe(cases.length);
  expect(new Set(cases.map(({ revision }) => revision)).size).toBe(cases.length);
  return cases;
}

describe('FormatJS translation provenance corpus v1', () => {
  it('replays fixed revisions against independent one-to-one labels', () => {
    const cases = loadCases();
    const actual: FormatJsTranslationKeyDriftDiagnostic[] = [];
    const expected: FormatJsTranslationKeyDriftDiagnostic[] = [];
    let unscored = 0;
    for (const item of cases) {
      const observed = compareFormatJsTranslationKeyDrift(item.input).diagnostics;
      const result = score(observed, item.expected);
      expect(result.falsePositives, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(result.misses, `${item.id}: missing diagnostics`).toBe(0);
      actual.push(...observed);
      expected.push(...item.expected);
      unscored += observed.filter((diagnostic) =>
        ['missing-source-digest', 'incomplete-source-digest'].includes(diagnostic.code),
      ).length;
    }
    const freshness = (items: readonly FormatJsTranslationKeyDriftDiagnostic[]) =>
      items.filter(({ code }) => code === 'stale-translation');
    const result = score(freshness(actual), freshness(expected));
    console.info(`stale provenance: ${JSON.stringify({ ...result, unscored })}`);
    expect(result.truePositives).toBeGreaterThan(0);
    expect(result.precision).toBe(1);
    expect(result.recall).toBe(1);
    expect(unscored).toBe(2);
  });

  it('proves exact label matching rejects a perturbed label and duplicate observations', () => {
    const item = loadCases().find(({ id }) => id === 'seeded-two-locale-revisions');
    expect(item).toBeDefined();
    const observed = compareFormatJsTranslationKeyDrift(item!.input).diagnostics;
    const stale = item!.expected.find(({ code }) => code === 'stale-translation')!;
    const changed = [{ ...stale, locale: 'it' }];
    expect(
      score([observed.find(({ messageId }) => messageId === stale.messageId)!], changed),
    ).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([...observed, ...observed], item!.expected)).toMatchObject({
      truePositives: item!.expected.length,
      falsePositives: observed.length,
      misses: 0,
    });
  });

  it('serializes diagnostics without synthetic source or translation text', () => {
    const item = loadCases().find(({ id }) => id === 'seeded-two-locale-revisions')!;
    const serialized = JSON.stringify(compareFormatJsTranslationKeyDrift(item.input));
    for (const text of [
      'Hello, {name}',
      'Welcome, {name}',
      'Bienvenue, {name}',
      'Willkommen, {name}',
    ]) {
      expect(serialized).not.toContain(text);
    }
  });
});
