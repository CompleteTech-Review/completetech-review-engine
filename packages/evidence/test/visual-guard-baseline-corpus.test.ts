import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  validateDesignTokenReferences,
  type DesignTokenDiagnostic,
  type DesignTokenInput,
} from '../src/design-token-references.js';

interface Case {
  id: string;
  input: DesignTokenInput;
  expected: DesignTokenDiagnostic[];
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/visual-guard-baseline-v1/', import.meta.url),
);
const caseFiles = [
  'alias-cycle.json',
  'clean-multi-theme.json',
  'incomplete-theme.json',
  'incomplete-with-cycle.json',
  'multi-theme-change.json',
  'repaired-alias.json',
];

const isProvenDefect = (d: DesignTokenDiagnostic) =>
  d.code === 'missing-reference' || d.code === 'alias-cycle';
const isUncertainty = (d: DesignTokenDiagnostic) =>
  d.code === 'unknown-reference' || d.code === 'unknown-theme';

function canonical(diagnostic: DesignTokenDiagnostic): string {
  return JSON.stringify(
    Object.entries(diagnostic).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
  );
}

// Match complete diagnostics one to one, consuming each label at most once.
function score(
  actual: readonly DesignTokenDiagnostic[],
  expected: readonly DesignTokenDiagnostic[],
) {
  const remaining = expected.map(canonical);
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.indexOf(canonical(diagnostic));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: truePositives + extras ? truePositives / (truePositives + extras) : null,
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

describe('VisualGuard baseline corpus v1', () => {
  it('matches every case one to one against independent labels and separates uncertainty', () => {
    const cases = loadCases();
    const actual: DesignTokenDiagnostic[] = [];
    const expected: DesignTokenDiagnostic[] = [];
    for (const item of cases) {
      const observed = validateDesignTokenReferences(item.input).diagnostics;
      const result = score(observed, item.expected);
      expect(result.extras, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(result.misses, `${item.id}: missing diagnostics`).toBe(0);
      actual.push(...observed);
      expected.push(...item.expected);
    }

    // Uncertainty diagnostics must never inflate proven defect counts.
    const provenActual = actual.filter(isProvenDefect);
    const provenExpected = expected.filter(isProvenDefect);
    const uncertaintyActual = actual.filter(isUncertainty);
    const uncertaintyExpected = expected.filter(isUncertainty);
    expect(provenActual.some(isUncertainty)).toBe(false);
    expect(provenActual.length + uncertaintyActual.length).toBe(actual.length);
    expect(provenExpected.length + uncertaintyExpected.length).toBe(expected.length);

    for (const [name, predicate] of [
      ['proven defects', isProvenDefect],
      ['missing-reference', (d: DesignTokenDiagnostic) => d.code === 'missing-reference'],
      ['alias-cycle', (d: DesignTokenDiagnostic) => d.code === 'alias-cycle'],
      ['unknown-reference', (d: DesignTokenDiagnostic) => d.code === 'unknown-reference'],
      ['unknown-theme', (d: DesignTokenDiagnostic) => d.code === 'unknown-theme'],
    ] as const) {
      const result = score(actual.filter(predicate), expected.filter(predicate));
      console.info(`${name}: ${JSON.stringify(result)}`);
      expect(result.truePositives, name).toBeGreaterThan(0);
      expect(result.extras, name).toBe(0);
      expect(result.misses, name).toBe(0);
      expect(result.precision, name).toBe(1);
      expect(result.recall, name).toBe(1);
    }

    // Multi-theme repeated usage must remain distinct per usage location.
    const multiTheme = cases.find((item) => item.id === 'multi-theme-change');
    expect(multiTheme).toBeDefined();
    const multiThemeActual = validateDesignTokenReferences(multiTheme!.input).diagnostics;
    expect(multiThemeActual.map((d) => `${d.theme}:${d.file}:${d.line}`).sort()).toEqual([
      'dark:src/card.css:12',
      'dark:src/modal.css:27',
    ]);

    // Clean and repaired cases must emit no diagnostics.
    for (const cleanId of ['repaired-alias', 'clean-multi-theme']) {
      const cleanCase = cases.find((item) => item.id === cleanId);
      expect(cleanCase).toBeDefined();
      expect(validateDesignTokenReferences(cleanCase!.input).diagnostics).toEqual([]);
    }
  });

  it('proves uncertainty cannot increase proven defect counts', () => {
    const cases = loadCases();
    const incomplete = cases.find((item) => item.id === 'incomplete-theme');
    expect(incomplete).toBeDefined();
    const observed = validateDesignTokenReferences(incomplete!.input).diagnostics;
    expect(observed.filter(isUncertainty)).toHaveLength(3);
    expect(observed.filter(isProvenDefect)).toHaveLength(0);

    const mixed = cases.find((item) => item.id === 'incomplete-with-cycle');
    expect(mixed).toBeDefined();
    const mixedObserved = validateDesignTokenReferences(mixed!.input).diagnostics;
    expect(mixedObserved.filter(isProvenDefect)).toHaveLength(1);
    expect(mixedObserved.filter(isUncertainty)).toHaveLength(1);
  });

  it('fails when a label changes and consumes duplicate diagnostics only once', () => {
    const item = loadCases().find((candidate) => candidate.id === 'alias-cycle');
    expect(item).toBeDefined();
    const observed = validateDesignTokenReferences(item!.input).diagnostics;
    expect(observed).toHaveLength(1);

    const changed = [{ ...item!.expected[0]!, line: item!.expected[0]!.line + 1 }];
    expect(score(observed, changed)).toEqual({
      truePositives: 0,
      extras: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([...observed, ...observed], item!.expected)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });

  it('rejects a missing case file from the required inventory', () => {
    const present = readdirSync(directory)
      .filter((name) => name.endsWith('.json'))
      .sort();
    expect(present).toEqual([...caseFiles].sort());
    const withoutOne = present.filter((name) => name !== 'repaired-alias.json');
    expect(withoutOne).not.toEqual([...caseFiles].sort());
  });
});
