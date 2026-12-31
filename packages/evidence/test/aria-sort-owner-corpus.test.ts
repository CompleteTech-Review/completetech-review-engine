import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  evaluateAriaSortOwnership,
  type AriaSortHeaderObservation,
} from '../src/aria-sort-ownership.js';
import { indexChangedLines, matchChange, type ChangedFile } from '../src/changed-lines.js';
import type { AriaRuleMapping } from '../src/aria-rule-evidence.js';

type Diagnostic = ReturnType<typeof evaluateAriaSortOwnership>['diagnostics'][number];
interface ExpectedLocation {
  path: string;
  line: number;
  column?: number;
  ownerId: string | null;
  role: 'columnheader' | 'rowheader';
  rule: string;
  mapping: 'mapped' | 'unmapped';
  wcag: string[];
  change: 'changed_line' | 'changed_file' | 'unchanged_file';
  diagnostic: boolean;
}
interface Case {
  id: string;
  changedFiles: ChangedFile[];
  observations: AriaSortHeaderObservation[];
  expectedLocations: ExpectedLocation[];
  expectedUncertain?: number;
}
interface Corpus {
  version: number;
  provenance: Parameters<typeof evaluateAriaSortOwnership>[0];
  mappings: { version: string; rules: AriaRuleMapping[] };
  cases: Case[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/aria-sort-owner-corpus-v1/corpus.json', import.meta.url),
);
const requiredIds = [
  'competing-row-column-sorts-shared-header-and-file',
  'one-active-sort-in-each-of-two-tables-is-clean',
  'explicit-none-is-inactive',
  'dynamic-and-unresolved-owners-remain-uncertain',
  'duplicate-evidence-collapses-by-location',
  'corrected-head-has-one-active-sort',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object')
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

function label(diagnostic: Diagnostic) {
  return {
    path: diagnostic.location.path,
    line: diagnostic.location.line,
    ...(diagnostic.location.column === undefined ? {} : { column: diagnostic.location.column }),
    rule: diagnostic.rule,
    mapping: diagnostic.mapping,
    ...(diagnostic.findingType === undefined ? {} : { findingType: diagnostic.findingType }),
    wcag: diagnostic.wcag,
    evidenceLevel: diagnostic.evidenceLevel,
    evidence: diagnostic.evidence,
  };
}

function expectedDiagnostic(item: ExpectedLocation) {
  return {
    path: item.path,
    line: item.line,
    ...(item.column === undefined ? {} : { column: item.column }),
    rule: item.rule,
    mapping: item.mapping,
    ...(item.mapping === 'mapped' ? { findingType: 'aria' } : {}),
    wcag: item.wcag,
    evidenceLevel: 'static_tool',
    evidence: { source: 'static_tool', tier: 0 },
  };
}

function score(actual: readonly Diagnostic[], expected: readonly ExpectedLocation[]) {
  const remaining = expected.filter((item) => item.diagnostic).map(expectedDiagnostic);
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex(
      (candidate) => canonical(candidate) === canonical(label(diagnostic)),
    );
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  const expectedCount = expected.filter((item) => item.diagnostic).length;
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expectedCount ? truePositives / expectedCount : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('AccessFirst ARIA sort ownership corpus v1', () => {
  it('labels each source location and scores exact diagnostics one to one', () => {
    const corpus = loadCorpus();
    let total = { truePositives: 0, extras: 0, misses: 0 };
    let unresolvedLocations = 0;
    let uncertainObservations = 0;

    for (const item of corpus.cases) {
      const result = evaluateAriaSortOwnership(
        corpus.provenance,
        corpus.mappings,
        item.observations,
        item.changedFiles,
      );
      const changed = indexChangedLines(item.changedFiles);
      expect(
        new Set(item.expectedLocations.map((o) => canonical([o.path, o.line, o.column]))).size,
      ).toBe(item.expectedLocations.length);
      expect(
        new Set(
          item.observations.map((o) =>
            canonical([o.location.path, o.location.line, o.location.column]),
          ),
        ).size,
      ).toBe(item.expectedLocations.length);
      for (const expected of item.expectedLocations) {
        const observation = item.observations.find(
          (o) =>
            o.location.path === expected.path &&
            o.location.line === expected.line &&
            o.location.column === expected.column,
        );
        expect(
          observation,
          `${item.id}: labeled observation ${expected.path}:${expected.line}`,
        ).toBeDefined();
        expect(observation).toMatchObject({
          ownerId: expected.ownerId,
          role: expected.role,
          rule: expected.rule,
        });
        expect(
          matchChange(changed, expected.path, expected.line),
          `${item.id}: change class at ${expected.path}:${expected.line}`,
        ).toBe(expected.change);
        const mapping = corpus.mappings.rules.find(
          (entry) =>
            entry.tool === corpus.provenance.tool &&
            entry.toolVersion === corpus.provenance.toolVersion &&
            entry.rule === expected.rule,
        );
        expect(expected.mapping).toBe(mapping ? 'mapped' : 'unmapped');
        expect(expected.wcag).toEqual(mapping?.wcag ?? []);
        if (expected.ownerId === null || observation?.dynamic) unresolvedLocations++;
      }
      expect(result.uncertain, `${item.id}: uncertainty count`).toBe(item.expectedUncertain ?? 0);
      uncertainObservations += result.uncertain;
      const measured = score(result.diagnostics, item.expectedLocations);
      expect(measured.extras, `${item.id}: extra/mislocated diagnostics`).toBe(0);
      expect(measured.misses, `${item.id}: missing diagnostics`).toBe(0);
      total = {
        truePositives: total.truePositives + measured.truePositives,
        extras: total.extras + measured.extras,
        misses: total.misses + measured.misses,
      };
    }

    const precision = total.truePositives / (total.truePositives + total.extras);
    const recall = total.truePositives / (total.truePositives + total.misses);
    console.info('AccessFirst static ARIA sort ownership scores', {
      ...total,
      precision,
      recall,
      unresolvedLocations,
      uncertainObservations,
    });
    expect(total).toEqual({ truePositives: 5, extras: 0, misses: 0 });
    expect(unresolvedLocations).toBe(2);
    expect(uncertainObservations).toBe(2);
  });

  it('rejects a diagnostic moved to another table even when the diagnostic count is unchanged', () => {
    const corpus = loadCorpus();
    const item = corpus.cases[0]!;
    const result = evaluateAriaSortOwnership(
      corpus.provenance,
      corpus.mappings,
      item.observations,
      item.changedFiles,
    );
    const moved = result.diagnostics.map((diagnostic, index) =>
      index === 0 ? { ...diagnostic, location: { ...diagnostic.location, line: 30 } } : diagnostic,
    );
    expect(moved).toHaveLength(result.diagnostics.length);
    expect(score(moved, item.expectedLocations)).toMatchObject({
      truePositives: 2,
      extras: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
