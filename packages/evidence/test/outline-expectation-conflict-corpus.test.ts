import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinConflictingExampleOutcomes,
  GHERKIN_CONFLICTING_EXAMPLE_OUTCOMES_VERSION,
  type GherkinConflictingExampleOutcome,
  type GherkinConflictingExampleOutline,
  type GherkinExampleRowLocation,
} from '../src/gherkin-conflicting-example-outcomes.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceTargetKind,
} from '../src/requirement-trace-links.js';

interface ConflictLabel {
  readonly path: string;
  readonly outlineLine: number;
  readonly scenario: string;
  readonly kind: RequirementTraceTargetKind;
  readonly identifier: string;
  readonly variants: readonly (readonly GherkinExampleRowLocation[])[];
}

interface Corpus {
  readonly schemaVersion: number;
  readonly corpusId: string;
  readonly helperVersion: string;
  readonly scope: string;
  readonly input: {
    readonly inventoryComplete: boolean;
    readonly authorizedTargets: readonly AuthorizedRequirementTraceTarget[];
    readonly outlines: readonly GherkinConflictingExampleOutline[];
  };
  readonly expectedConflicts: readonly ConflictLabel[];
  readonly expectedCleanTargets: readonly string[];
  readonly expectedBindingDiagnosticCodes: readonly string[];
}

interface Score {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/outline-expectation-conflict-corpus-v1/corpus.json',
    import.meta.url,
  ),
);

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function canonicalLocation(loc: GherkinExampleRowLocation): string {
  return JSON.stringify([
    loc.path,
    loc.outlineLine,
    loc.examplesLine,
    loc.rowLine,
    loc.scenario,
    loc.examplesName ?? '',
  ]);
}

function conflictIdentity(label: ConflictLabel): string {
  const canonicalVariants = label.variants
    .map((rows) => rows.map(canonicalLocation).sort(compareStrings))
    .sort((a, b) => compareStrings(JSON.stringify(a), JSON.stringify(b)));

  return JSON.stringify([
    label.kind,
    label.identifier,
    label.path,
    label.outlineLine,
    label.scenario,
    canonicalVariants,
  ]);
}

function toLabel(conflict: GherkinConflictingExampleOutcome): ConflictLabel {
  return {
    path: conflict.path,
    outlineLine: conflict.outlineLine,
    scenario: conflict.scenario,
    kind: conflict.kind,
    identifier: conflict.identifier,
    variants: conflict.variants.map((variant) => variant.rows),
  };
}

function scoreOneToOne(
  expected: readonly ConflictLabel[],
  actual: readonly ConflictLabel[],
): Score {
  const remaining = expected.map(conflictIdentity);
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(conflictIdentity(item));
    if (index < 0) continue;
    truePositives += 1;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('outline-expectation-conflict-corpus-v1');
  expect(corpus.helperVersion).toBe(GHERKIN_CONFLICTING_EXAMPLE_OUTCOMES_VERSION);
  expect(corpus.scope).toMatch(/synthetic/i);
  return corpus;
}

describe('outline expectation conflict corpus v1', () => {
  it('replays seeded contradictions and clean outlines with exact variant-group scoring', () => {
    const corpus = loadCorpus();
    const result = analyzeGherkinConflictingExampleOutcomes(corpus.input);
    const actualLabels = result.conflicts.map(toLabel);

    expect(result.version).toBe(GHERKIN_CONFLICTING_EXAMPLE_OUTCOMES_VERSION);
    expect(result.diagnostics).toEqual([]);
    expect(result.bindingDiagnostics.map((d) => d.code)).toEqual(
      corpus.expectedBindingDiagnosticCodes,
    );
    expect(result.summary).toMatchObject({
      outlineCount: 6,
      usableRowCount: 16,
      analyzedRowCount: 16,
      conflictCount: 3,
      diagnosticCount: 0,
      bindingDiagnosticCount: 1,
      evidenceLevel: 'model_inferred',
    });

    expect(scoreOneToOne(corpus.expectedConflicts, actualLabels)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });

    for (const identifier of corpus.expectedCleanTargets) {
      const target = result.coverage.targets.find((item) => item.identifier === identifier);
      expect(target).toMatchObject({
        identifier,
        status: 'referenced',
        conflictCount: 0,
      });
    }
  });

  it('loses credit when a row is moved to the wrong variant even if conflict counts agree', () => {
    const corpus = loadCorpus();
    const result = analyzeGherkinConflictingExampleOutcomes(corpus.input);
    const actualLabels = result.conflicts.map(toLabel);

    const movedRowExpected = corpus.expectedConflicts.map((label) => {
      if (label.identifier !== 'acme/roadmap/REQ-102') return label;
      const [agreeing, dissenting] = label.variants;
      const kept = agreeing!.filter((row) => row.rowLine !== 24);
      const moved = agreeing!.find((row) => row.rowLine === 24)!;
      return {
        ...label,
        variants: [kept, [...dissenting!, moved]],
      };
    });

    expect(movedRowExpected).toHaveLength(actualLabels.length);
    expect(scoreOneToOne(movedRowExpected, actualLabels)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });

  it('omits all business cell values from serialized outputs', () => {
    const corpus = loadCorpus();
    const result = analyzeGherkinConflictingExampleOutcomes(corpus.input);
    const serialized = JSON.stringify(result);

    const cellValues = new Set<string>();
    for (const outline of corpus.input.outlines) {
      for (const block of outline.examples) {
        for (const row of block.rows) {
          for (const cell of row.cells) {
            cellValues.add(cell);
          }
        }
      }
    }

    expect(cellValues.size).toBeGreaterThan(0);
    for (const cell of cellValues) {
      expect(serialized).not.toContain(cell);
    }
    expect(serialized).not.toMatch(/\b(executed|passed|failed|verified)\b/i);
  });

  it('keeps sibling clean cases separate across different targets and delimiter-containing cells', () => {
    const corpus = loadCorpus();
    const result = analyzeGherkinConflictingExampleOutcomes(corpus.input);
    const conflictIdentifiers = result.conflicts.map((conflict) => conflict.identifier);

    expect(conflictIdentifiers).toEqual([
      'acme/roadmap/REQ-101',
      'acme/roadmap/REQ-102',
      'acme/roadmap/REQ-103',
    ]);
    expect(result.conflicts.find((c) => c.identifier === 'acme/roadmap/REQ-102')).toMatchObject({
      rowCount: 3,
      distinctExpectedCount: 2,
    });
    expect(result.conflicts.find((c) => c.identifier === 'acme/roadmap/REQ-103')).toMatchObject({
      rowCount: 2,
      distinctExpectedCount: 2,
    });
  });
});
