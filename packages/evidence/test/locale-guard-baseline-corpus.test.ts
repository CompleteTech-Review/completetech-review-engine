import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareLocaleResources,
  type LocaleDiagnostic,
  type LocaleResourceInput,
} from '../src/locale-resource-validation.js';

interface Case {
  id: string;
  input: LocaleResourceInput;
  expected: LocaleDiagnostic[];
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/locale-guard-baseline-v1/', import.meta.url),
);
const caseFiles = [
  'checkout-dropped.json',
  'checkout-corrected.json',
  'variable-rename.json',
  'exact-path.json',
  'missing-key.json',
  'incomplete-inventory.json',
  'unsupported-format.json',
  'unsupported-delimiters.json',
];

// Match the complete diagnostic, consuming each label at most once.
function score(actual: readonly LocaleDiagnostic[], expected: readonly LocaleDiagnostic[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex(
      (label) =>
        // Stable field order is not assumed; exact path segments and all fields matter.
        JSON.stringify(Object.entries(label).sort()) ===
        JSON.stringify(Object.entries(diagnostic).sort()),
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
  expect(files.length).toBeGreaterThan(0);
  const cases = files.map(
    (name) => JSON.parse(readFileSync(`${directory}/${name}`, 'utf8')) as Case,
  );
  expect(new Set(cases.map((item) => item.id)).size).toBe(cases.length);
  for (const item of cases) {
    expect(item.id).toBeTruthy();
    expect(Array.isArray(item.expected)).toBe(true);
  }
  return cases;
}

describe('LocaleGuard baseline corpus v1', () => {
  it('compares every case to independent literal labels and reports scores', () => {
    const cases = loadCases();
    const actual: LocaleDiagnostic[] = [];
    const expected: LocaleDiagnostic[] = [];
    for (const item of cases) {
      const observed = compareLocaleResources(item.input).diagnostics;
      const result = score(observed, item.expected);
      expect(result.falsePositives, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(result.misses, `${item.id}: missing diagnostics`).toBe(0);
      actual.push(...observed);
      expected.push(...item.expected);
    }
    for (const [name, predicate] of [
      [
        'confirmed mismatches',
        (d: LocaleDiagnostic) => d.code !== 'unsupported-syntax' && d.code !== 'unknown-key',
      ],
      ['unknown inventory', (d: LocaleDiagnostic) => d.code === 'unknown-key'],
      ['unsupported syntax', (d: LocaleDiagnostic) => d.code === 'unsupported-syntax'],
    ] as const) {
      const result = score(actual.filter(predicate), expected.filter(predicate));
      console.info(`${name}: ${JSON.stringify(result)}`);
      expect(result.truePositives).toBeGreaterThan(0);
      expect(result.precision).toBe(1);
      expect(result.recall).toBe(1);
    }
  });

  it('detects a perturbed label and consumes duplicate labels only once', () => {
    const item = loadCases().find((candidate) => candidate.id === 'checkout-dropped');
    expect(item).toBeDefined();
    const observed = compareLocaleResources(item!.input).diagnostics;
    expect(observed).toHaveLength(1);
    const changed = [{ ...item!.expected[0]!, variable: 'wrongVariable' }];
    expect(score(observed, changed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([...observed, ...observed], item!.expected)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
    });
  });
});
