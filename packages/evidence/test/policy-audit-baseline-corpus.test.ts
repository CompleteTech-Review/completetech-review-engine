import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  normalizeLicenseObservations,
  type LicenseNormalizationInput,
} from '../src/license-expression-normalization.js';

interface Label {
  observation: number;
  packageName: string;
  packageVersion: string;
  code: string;
  identifier?: string;
}
interface Case {
  id: string;
  head: string;
  input: LicenseNormalizationInput;
  expected: Label[];
}
type AttributedDiagnostic = Label;

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/policy-audit-baseline-v1/', import.meta.url),
);
const caseFiles = ['clean-head.json', 'corrected-head.json', 'seeded-head.json'];

function diagnostics(item: Case): AttributedDiagnostic[] {
  return normalizeLicenseObservations(item.input).packages.flatMap((pkg, observation) =>
    pkg.diagnostics.map((diagnostic) => ({
      observation,
      packageName: pkg.name,
      packageVersion: pkg.version,
      ...diagnostic,
    })),
  );
}

function sameLabel(left: Label, right: Label): boolean {
  return (
    JSON.stringify(Object.entries(left).sort()) === JSON.stringify(Object.entries(right).sort())
  );
}

function score(actual: readonly AttributedDiagnostic[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => sameLabel(label, diagnostic));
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
    expect(item.head).toBeTruthy();
    expect(Array.isArray(item.expected)).toBe(true);
  }
  return cases;
}

describe('PolicyAudit baseline corpus v1', () => {
  it('includes every corpus fixture in the evidence test cache inputs', () => {
    const configuration = JSON.parse(
      readFileSync(fileURLToPath(new URL('../../../turbo.json', import.meta.url)), 'utf8'),
    ) as { tasks: { '@ctr/evidence#test': { inputs: string[] } } };
    expect(configuration.tasks['@ctr/evidence#test'].inputs).toContain(
      '$TURBO_ROOT$/fixtures/evaluation/policy-audit-baseline-v1/**',
    );
  });

  it('matches every independent attribution label and reports corpus scores', () => {
    const cases = loadCases();
    const actual: AttributedDiagnostic[] = [];
    const expected: Label[] = [];
    for (const item of cases) {
      const observed = diagnostics(item);
      const result = score(observed, item.expected);
      expect(result.extras, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(result.misses, `${item.id}: missing labels`).toBe(0);
      actual.push(...observed);
      expected.push(...item.expected);
    }
    const result = score(actual, expected);
    console.info(`all diagnostics: ${JSON.stringify(result)}`);
    expect(result).toEqual({ truePositives: 3, extras: 0, misses: 0, precision: 1, recall: 1 });
  });

  it('preserves valid expression meaning and keeps each package revision separate', () => {
    const cases = loadCases();
    const seeded = cases.find((item) => item.id === 'seeded-head')!;
    const corrected = cases.find((item) => item.id === 'corrected-head')!;
    const clean = cases.find((item) => item.id === 'clean-head')!;
    const seededResult = normalizeLicenseObservations(seeded.input);
    expect(seededResult.packages[0]).toMatchObject({
      status: 'normalized',
      expression: '(MIT OR Apache-2.0) AND BSD-3-Clause',
      normalized: '(MIT OR Apache-2.0) AND BSD-3-Clause',
    });
    expect(seededResult.packages[0]?.tree).toEqual({
      type: 'and',
      left: {
        type: 'or',
        left: { type: 'license', id: 'MIT' },
        right: { type: 'license', id: 'Apache-2.0' },
      },
      right: { type: 'license', id: 'BSD-3-Clause' },
    });
    expect(diagnostics(corrected)).toEqual([]);
    const cleanResult = normalizeLicenseObservations(clean.input);
    expect(cleanResult.packages.slice(0, 2).map(({ name, version }) => [name, version])).toEqual([
      ['willow-io', '1.2.0'],
      ['willow-io', '2.0.0'],
    ]);
    expect(cleanResult.packages[0]?.tree).toEqual({
      type: 'or',
      left: { type: 'license', id: 'MIT' },
      right: {
        type: 'and',
        left: { type: 'license', id: 'Apache-2.0' },
        right: { type: 'license', id: 'BSD-3-Clause' },
      },
    });
    expect(cleanResult.packages[1]?.tree).toEqual({
      type: 'and',
      left: {
        type: 'or',
        left: { type: 'license', id: 'MIT' },
        right: { type: 'license', id: 'Apache-2.0' },
      },
      right: { type: 'license', id: 'BSD-3-Clause' },
    });
    expect(cleanResult.packages[0]?.normalized).toBe('MIT OR Apache-2.0 AND BSD-3-Clause');
    expect(cleanResult.packages[1]?.normalized).toBe('(MIT OR Apache-2.0) AND BSD-3-Clause');
  });

  it('makes a changed attribution label fail and consumes labels only once', () => {
    const item = loadCases().find((candidate) => candidate.id === 'seeded-head')!;
    const observed = diagnostics(item);
    const changed = item.expected.map((label, index) =>
      index === 0 ? { ...label, identifier: 'Different-exception' } : label,
    );
    expect(score(observed, changed)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
    expect(score([...observed, ...observed], item.expected)).toMatchObject({
      truePositives: 3,
      extras: 3,
      misses: 0,
    });
  });
});
