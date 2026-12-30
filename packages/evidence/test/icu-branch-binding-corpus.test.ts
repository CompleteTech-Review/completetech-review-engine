import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareIcuBranchArguments,
  type IcuBranchArgumentDiagnostic,
} from '../src/icu-branch-arguments.js';
import type { FormatJsMessageObservation } from '../src/formatjs-placeholder-parity.js';

interface Case {
  id: string;
  source: FormatJsMessageObservation;
  target: FormatJsMessageObservation;
  expected: IcuBranchArgumentDiagnostic[];
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/icu-branch-binding-corpus-v1/', import.meta.url),
);
const caseFiles = [
  'corrected.json',
  'independent-clean.json',
  'kind-swap.json',
  'seeded.json',
  'unavailable.json',
  'unsupported.json',
];
const unscoredIds = new Set(['syntax-unavailable-revision-2405', 'unsupported-revision-2406']);

function sameDiagnostic(a: IcuBranchArgumentDiagnostic, b: IcuBranchArgumentDiagnostic): boolean {
  return JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
}

function score(
  actual: readonly IcuBranchArgumentDiagnostic[],
  expected: readonly IcuBranchArgumentDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => sameDiagnostic(label, diagnostic));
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
    expect(JSON.stringify(item)).not.toMatch(/"rawMessage"|"messageText"/);
  }
  return cases;
}

describe('ICU branch binding corpus v1', () => {
  it('replays fixed revisions against independent full diagnostic labels', () => {
    const cases = loadCases();
    const scoredActual: IcuBranchArgumentDiagnostic[] = [];
    const scoredExpected: IcuBranchArgumentDiagnostic[] = [];
    for (const item of cases) {
      const result = compareIcuBranchArguments({ source: item.source, target: item.target });
      expect(JSON.stringify(result)).not.toMatch(/"rawMessage"|"messageText"/);
      if (unscoredIds.has(item.id)) {
        expect(result.status).toBe('inconclusive');
        expect(result.diagnostics).toHaveLength(1);
        expect(result.diagnostics[0]?.code).toMatch(/^(syntax-unavailable|unsupported-syntax)$/);
        expect(item.expected).toEqual([]);
        continue;
      }
      const measured = score(result.diagnostics, item.expected);
      expect(measured.falsePositives, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing labels`).toBe(0);
      scoredActual.push(...result.diagnostics);
      scoredExpected.push(...item.expected);
    }

    const measured = score(scoredActual, scoredExpected);
    console.info(`scored findings: ${JSON.stringify(measured)}`);
    console.info(`unscored cases: ${unscoredIds.size}`);
    expect(measured).toEqual({
      truePositives: 4,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('makes a perturbed branch or argument label fail one-to-one matching', () => {
    const item = loadCases().find((candidate) => candidate.id === 'seeded-revision-2401');
    expect(item).toBeDefined();
    const actual = compareIcuBranchArguments({
      source: item!.source,
      target: item!.target,
    }).diagnostics;
    const perturbed = item!.expected.map((label, index) =>
      index === 0 ? { ...label, targetSelector: 'wrong-branch' } : label,
    );
    expect(score(actual, perturbed)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });
});
