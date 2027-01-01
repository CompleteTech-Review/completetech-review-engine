import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { AriaExecutionProvenance, AriaRuleMapping } from '../src/aria-rule-evidence.js';
import {
  ARIA_VALUE_CONTRACTS_VERSION,
  checkAriaValueContracts,
  type AriaValueDiagnostic,
  type AriaValueInventory,
  type AriaValueObservation,
} from '../src/aria-value-contracts.js';

interface CorpusCase {
  readonly id: string;
  readonly description: string;
  readonly provenance: AriaExecutionProvenance;
  readonly inventoryVersion: string;
  readonly inventory: AriaValueInventory;
  readonly mappings: { readonly version: string; readonly rules: readonly AriaRuleMapping[] };
  readonly observations: readonly AriaValueObservation[];
  readonly expected: readonly AriaValueDiagnostic[];
}

interface Corpus {
  readonly version: string;
  readonly target: string;
  readonly validatorVersion: string;
  readonly cases: readonly CorpusCase[];
}

interface LabeledDiagnostic {
  readonly caseId: string;
  readonly diagnostic: AriaValueDiagnostic;
}

interface Score {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly misses: number;
  readonly precisionDenominator: number;
  readonly recallDenominator: number;
  readonly precision: number | null;
  readonly recall: number | null;
}

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/aria-token-corpus-v1/corpus.json', import.meta.url),
);

const requiredCaseIds = [
  'invalid-literal-button-haspopup',
  'invalid-member-in-token-list',
  'token-permitted-on-other-role',
  'dynamic-value-inconclusive',
  'unresolved-role-inconclusive',
  'unknown-contract-inconclusive',
  'unmapped-tool-version-mismatch',
  'unmapped-missing-rule',
  'inventory-version-mismatch',
  'corrected-controls',
];

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe('1.0.0');
  expect(corpus.target).toBe('checkAriaValueContracts');
  expect(corpus.validatorVersion).toBe(ARIA_VALUE_CONTRACTS_VERSION);
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  return corpus;
}

function diagnosticKey(entry: LabeledDiagnostic): string {
  const { diagnostic } = entry;
  return JSON.stringify([
    entry.caseId,
    diagnostic.attribute,
    diagnostic.role,
    diagnostic.location,
    diagnostic.status,
    diagnostic.reason ?? null,
    diagnostic.invalidTokens ?? null,
    diagnostic.mapping ?? null,
    diagnostic.findingType ?? null,
    diagnostic.wcag ?? null,
    diagnostic.evidenceLevel,
    diagnostic.evidence,
  ]);
}

function mappingKey(entry: LabeledDiagnostic): string {
  const { diagnostic } = entry;
  return JSON.stringify([
    entry.caseId,
    diagnostic.attribute,
    diagnostic.role,
    diagnostic.location,
    diagnostic.mapping ?? 'unmapped',
    diagnostic.findingType ?? null,
    diagnostic.wcag ?? [],
    diagnostic.reason ?? null,
  ]);
}

// Match observations to expected labels one to one as multisets.
function scoreKeys(actual: readonly string[], expected: readonly string[]): Score {
  const remaining = [...expected];
  let truePositives = 0;
  for (const item of actual) {
    const index = remaining.indexOf(item);
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const misses = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + misses;
  return {
    truePositives,
    falsePositives,
    misses,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

describe('AccessFirst ARIA token corpus v1', () => {
  it('scores invalid, valid, inconclusive and rule-mapping coverage separately', () => {
    const corpus = loadCorpus();
    const actual: LabeledDiagnostic[] = [];
    const expected: LabeledDiagnostic[] = [];

    for (const item of corpus.cases) {
      const result = checkAriaValueContracts({
        provenance: item.provenance,
        inventoryVersion: item.inventoryVersion,
        inventory: item.inventory,
        mappings: item.mappings,
        observations: item.observations,
      });
      expect(result.validatorVersion, item.id).toBe(ARIA_VALUE_CONTRACTS_VERSION);
      expect(result.inventoryVersion, item.id).toBe(item.inventory.version);
      expect(result.mappingVersion, item.id).toBe(item.mappings.version);
      expect(result.diagnostics, item.id).toEqual(item.expected);

      actual.push(...result.diagnostics.map((diagnostic) => ({ caseId: item.id, diagnostic })));
      expected.push(...item.expected.map((diagnostic) => ({ caseId: item.id, diagnostic })));
    }

    // Score invalid observations, clean (valid) controls, and unknown (inconclusive) cases separately.
    const invalidScore = scoreKeys(
      actual.filter((e) => e.diagnostic.status === 'invalid').map(diagnosticKey),
      expected.filter((e) => e.diagnostic.status === 'invalid').map(diagnosticKey),
    );
    const validScore = scoreKeys(
      actual.filter((e) => e.diagnostic.status === 'valid').map(diagnosticKey),
      expected.filter((e) => e.diagnostic.status === 'valid').map(diagnosticKey),
    );
    const inconclusiveScore = scoreKeys(
      actual.filter((e) => e.diagnostic.status === 'inconclusive').map(diagnosticKey),
      expected.filter((e) => e.diagnostic.status === 'inconclusive').map(diagnosticKey),
    );

    // Score rule mapping coverage separately from invalid observations.
    const mappedCoverageScore = scoreKeys(
      actual.filter((e) => e.diagnostic.mapping === 'mapped').map(mappingKey),
      expected.filter((e) => e.diagnostic.mapping === 'mapped').map(mappingKey),
    );
    const unmappedVisibilityScore = scoreKeys(
      actual.filter((e) => e.diagnostic.reason === 'missing_wcag_mapping').map(mappingKey),
      expected.filter((e) => e.diagnostic.reason === 'missing_wcag_mapping').map(mappingKey),
    );

    console.info('aria-token-corpus-v1 scores', {
      invalid: invalidScore,
      valid: validScore,
      inconclusive: inconclusiveScore,
      mappedCoverage: mappedCoverageScore,
      unmappedVisibility: unmappedVisibilityScore,
    });

    expect(invalidScore).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 1,
      recall: 1,
    });
    expect(validScore).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 5,
      recallDenominator: 5,
      precision: 1,
      recall: 1,
    });
    expect(inconclusiveScore).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 6,
      recallDenominator: 6,
      precision: 1,
      recall: 1,
    });
    expect(mappedCoverageScore).toEqual({
      truePositives: 8,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 8,
      recallDenominator: 8,
      precision: 1,
      recall: 1,
    });
    expect(unmappedVisibilityScore).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precisionDenominator: 2,
      recallDenominator: 2,
      precision: 1,
      recall: 1,
    });

    // Unmapped findings stay visible without invented criteria, finding types, or invalidTokens.
    const unmapped = actual.filter((e) => e.diagnostic.reason === 'missing_wcag_mapping');
    expect(unmapped).toHaveLength(2);
    for (const entry of unmapped) {
      expect(entry.diagnostic.status).toBe('inconclusive');
      expect(entry.diagnostic.mapping).toBeUndefined();
      expect(entry.diagnostic.findingType).toBeUndefined();
      expect(entry.diagnostic.wcag).toBeUndefined();
      expect(entry.diagnostic.invalidTokens).toBeUndefined();
    }

    // Distractor mappings from another tool or tool version are ignored.
    const distractorCase = actual.find((e) => e.caseId === 'invalid-literal-button-haspopup');
    expect(distractorCase?.diagnostic).toMatchObject({
      status: 'invalid',
      invalidTokens: ['window'],
      mapping: 'mapped',
      findingType: 'aria',
      wcag: ['4.1.2'],
    });
  });

  it('detects both extras and misses when a label is perturbed and matches duplicates one to one', () => {
    const corpus = loadCorpus();
    const invalidActual: LabeledDiagnostic[] = [];
    const invalidExpected: LabeledDiagnostic[] = [];

    for (const item of corpus.cases) {
      const result = checkAriaValueContracts({
        provenance: item.provenance,
        inventoryVersion: item.inventoryVersion,
        inventory: item.inventory,
        mappings: item.mappings,
        observations: item.observations,
      });
      invalidActual.push(
        ...result.diagnostics
          .filter((d) => d.status === 'invalid')
          .map((diagnostic) => ({ caseId: item.id, diagnostic })),
      );
      invalidExpected.push(
        ...item.expected
          .filter((d) => d.status === 'invalid')
          .map((diagnostic) => ({ caseId: item.id, diagnostic })),
      );
    }

    // Perturb one expected label's WCAG criterion and location line.
    const perturbedExpected = invalidExpected.map((entry, index) =>
      index === 0
        ? {
            ...entry,
            diagnostic: {
              ...entry.diagnostic,
              wcag: ['2.4.6'],
              location: { ...entry.diagnostic.location, line: 99 },
            },
          }
        : entry,
    );
    expect(
      scoreKeys(invalidActual.map(diagnosticKey), perturbedExpected.map(diagnosticKey)),
    ).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 2 / 3,
      recall: 2 / 3,
    });

    // Duplicate observation cannot match the same expected label twice.
    const duplicatedActual = [...invalidActual, invalidActual[0]!];
    expect(
      scoreKeys(duplicatedActual.map(diagnosticKey), invalidExpected.map(diagnosticKey)),
    ).toEqual({
      truePositives: 3,
      falsePositives: 1,
      misses: 0,
      precisionDenominator: 4,
      recallDenominator: 3,
      precision: 0.75,
      recall: 1,
    });

    // Perturb a rule mapping label on the mapped coverage scorer separately.
    const perturbedMappings = invalidExpected.map((entry, index) =>
      index === 1 ? { ...entry, diagnostic: { ...entry.diagnostic, wcag: ['1.3.1'] } } : entry,
    );
    expect(scoreKeys(invalidActual.map(mappingKey), perturbedMappings.map(mappingKey))).toEqual({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precisionDenominator: 3,
      recallDenominator: 3,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });
});
