import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinExampleBindings,
  GHERKIN_EXAMPLE_BINDINGS_VERSION,
  type GherkinExampleBindingDiagnosticCode,
  type GherkinExampleBindingOutline,
} from '../src/gherkin-example-bindings.js';
import type { AuthorizedRequirementTraceTarget } from '../src/requirement-trace-links.js';

type CorpusInput = {
  outlines: GherkinExampleBindingOutline[];
  authorizedTargets: AuthorizedRequirementTraceTarget[];
  inventoryComplete: boolean;
};

type CorpusCase = {
  id: string;
  kind: 'seeded_defect' | 'corrected_revision' | 'clean_change' | 'unscored';
  description: string;
  input: CorpusInput;
};

type CasesDocument = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  scope: string;
  cases: CorpusCase[];
};

type TargetLabel = {
  kind: 'issue' | 'project_requirement';
  identifier: string;
  status: 'referenced' | 'uninstantiable' | 'unreferenced' | 'unknown' | 'ambiguous';
};

type DiagnosticLabel = {
  code: GherkinExampleBindingDiagnosticCode;
  path: string;
  outlineLine: number;
  examplesLine: number | null;
  rowLine: number | null;
  placeholder?: string;
  column?: string;
  columnIndices?: number[];
  stepLines?: number[];
  expectedColumns?: number;
  actualColumns?: number;
};

type ExpectedCase = {
  caseId: string;
  scored: boolean;
  unscoredReason?: string;
  usableRowCount: number;
  targets: TargetLabel[];
  diagnostics: DiagnosticLabel[];
};

type ExpectedDocument = {
  schemaVersion: number;
  corpusId: string;
  agentId: string;
  checkerVersion: string;
  cases: ExpectedCase[];
};

type ExactScore = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precision: number | null;
  recall: number | null;
};

const casesPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/outline-binding-corpus-v1/cases.json', import.meta.url),
);
const expectedPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/outline-binding-corpus-v1/expected.json', import.meta.url),
);

const REQUIRED_CASE_IDS = [
  'overlapping-blocks-missing-header-and-ragged-row',
  'overlapping-blocks-corrected-revision',
  'empty-examples-with-valid-sibling',
  'clean-invoice-tax-outline',
  'clean-subscription-proration-outline',
  'ambiguous-target-resolution',
] as const;

function assertExactCaseIds(
  label: string,
  ids: readonly string[],
  required: readonly string[],
): void {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) duplicates.add(id);
    seen.add(id);
  }
  if (duplicates.size > 0) {
    throw new Error(`${label}: repeated case ID(s): ${[...duplicates].sort().join(', ')}`);
  }

  const requiredSet = new Set(required);
  const missing = required.filter((id) => !seen.has(id)).sort();
  if (missing.length > 0) {
    throw new Error(`${label}: missing case ID(s): ${missing.join(', ')}`);
  }

  const unexpected = [...seen].filter((id) => !requiredSet.has(id)).sort();
  if (unexpected.length > 0) {
    throw new Error(`${label}: unexpected case ID(s): ${unexpected.join(', ')}`);
  }
}

function validateCorpus(
  casesDoc: CasesDocument,
  expectedDoc: ExpectedDocument,
  requiredIds: readonly string[] = REQUIRED_CASE_IDS,
): { casesById: Map<string, CorpusCase>; expectedById: Map<string, ExpectedCase> } {
  expect(casesDoc.schemaVersion).toBe(1);
  expect(expectedDoc.schemaVersion).toBe(1);
  expect(casesDoc.corpusId).toBe('outline-binding-corpus-v1');
  expect(expectedDoc.corpusId).toBe('outline-binding-corpus-v1');
  expect(casesDoc.agentId).toBe('spectrace');
  expect(expectedDoc.agentId).toBe('spectrace');
  expect(casesDoc.checkerVersion).toBe(GHERKIN_EXAMPLE_BINDINGS_VERSION);
  expect(expectedDoc.checkerVersion).toBe(GHERKIN_EXAMPLE_BINDINGS_VERSION);
  expect(casesDoc.scope).toMatch(/cannot establish|do not establish/i);

  assertExactCaseIds(
    'cases.json',
    casesDoc.cases.map((entry) => entry.id),
    requiredIds,
  );
  assertExactCaseIds(
    'expected.json',
    expectedDoc.cases.map((entry) => entry.caseId),
    requiredIds,
  );

  const casesById = new Map<string, CorpusCase>();
  for (const entry of casesDoc.cases) {
    expect('expected' in entry).toBe(false);
    casesById.set(entry.id, entry);
  }

  const expectedById = new Map<string, ExpectedCase>();
  for (const entry of expectedDoc.cases) {
    expectedById.set(entry.caseId, entry);
  }

  return { casesById, expectedById };
}

function loadCorpus() {
  const casesDoc = JSON.parse(readFileSync(casesPath, 'utf8')) as CasesDocument;
  const expectedDoc = JSON.parse(readFileSync(expectedPath, 'utf8')) as ExpectedDocument;
  return { casesDoc, expectedDoc, ...validateCorpus(casesDoc, expectedDoc) };
}

function targetKey(caseId: string, label: TargetLabel): string {
  return JSON.stringify([caseId, 'target', label.kind, label.identifier, label.status]);
}

function diagnosticKey(caseId: string, label: DiagnosticLabel): string {
  return JSON.stringify([
    caseId,
    'diagnostic',
    label.code,
    label.path,
    label.outlineLine,
    label.examplesLine,
    label.rowLine,
    label.placeholder ?? null,
    label.column ?? null,
    label.columnIndices ?? null,
    label.stepLines ?? null,
    label.expectedColumns ?? null,
    label.actualColumns ?? null,
  ]);
}

function scoreExactMatches(
  expectedKeys: readonly string[],
  actualKeys: readonly string[],
): ExactScore {
  const remaining = [...expectedKeys];
  let truePositives = 0;

  for (const key of actualKeys) {
    const index = remaining.indexOf(key);
    if (index < 0) continue;
    truePositives += 1;
    remaining.splice(index, 1);
  }

  const falsePositives = actualKeys.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;

  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precision: precisionDenominator > 0 ? truePositives / precisionDenominator : null,
    recall: recallDenominator > 0 ? truePositives / recallDenominator : null,
  };
}

function observeResult(caseId: string, result: ReturnType<typeof analyzeGherkinExampleBindings>) {
  const targets: TargetLabel[] = result.coverage.targets.map((target) => ({
    kind: target.kind,
    identifier: target.identifier,
    status: target.status,
  }));

  const diagnostics: DiagnosticLabel[] = result.diagnostics.map((diagnostic) => ({
    code: diagnostic.code,
    path: diagnostic.path,
    outlineLine: diagnostic.outlineLine,
    examplesLine: diagnostic.examplesLine,
    rowLine: diagnostic.rowLine,
    ...(diagnostic.placeholder !== undefined ? { placeholder: diagnostic.placeholder } : {}),
    ...(diagnostic.column !== undefined ? { column: diagnostic.column } : {}),
    ...(diagnostic.columnIndices !== undefined
      ? { columnIndices: [...diagnostic.columnIndices] }
      : {}),
    ...(diagnostic.stepLines !== undefined ? { stepLines: [...diagnostic.stepLines] } : {}),
    ...(diagnostic.expectedColumns !== undefined
      ? { expectedColumns: diagnostic.expectedColumns }
      : {}),
    ...(diagnostic.actualColumns !== undefined ? { actualColumns: diagnostic.actualColumns } : {}),
  }));

  return {
    caseId,
    usableRowCount: result.usableRows.length,
    targets,
    diagnostics,
  };
}

describe('SpecTrace Scenario Outline binding corpus v1', () => {
  it('replays every versioned fixture, scores exact matches once each, and reports unscored cases', () => {
    const { casesById, expectedById } = loadCorpus();

    const expectedTargetKeys: string[] = [];
    const actualTargetKeys: string[] = [];
    const expectedDiagnosticKeys: string[] = [];
    const actualDiagnosticKeys: string[] = [];
    const unscoredCases: string[] = [];

    for (const caseId of REQUIRED_CASE_IDS) {
      const fixture = casesById.get(caseId)!;
      const expected = expectedById.get(caseId)!;
      const result = analyzeGherkinExampleBindings(fixture.input);

      expect(result.version).toBe(GHERKIN_EXAMPLE_BINDINGS_VERSION);
      expect(result.usableRows.every((row) => row.evidenceLevel === 'model_inferred')).toBe(true);
      expect(result.diagnostics.every((diag) => diag.evidenceLevel === 'model_inferred')).toBe(
        true,
      );
      expect(result.gaps.every((gap) => gap.evidenceLevel === 'model_inferred')).toBe(true);
      expect(JSON.stringify(result)).not.toMatch(/\b(executed|passed|failed|verified)\b/i);

      const observed = observeResult(caseId, result);
      expect(observed.usableRowCount, `${caseId}: usableRowCount`).toBe(expected.usableRowCount);

      if (!expected.scored) {
        expect(expected.unscoredReason).toBeTruthy();
        unscoredCases.push(caseId);
        // Verify ambiguous targets are reported explicitly rather than promoted to referenced.
        expect(observed.targets, `${caseId}: unscored target statuses`).toEqual(expected.targets);
        expect(observed.diagnostics, `${caseId}: unscored diagnostics`).toEqual(
          expected.diagnostics,
        );
        expect(
          result.coverage.targets.every(
            (target) => target.status === 'ambiguous' && (target.candidates?.length ?? 0) === 2,
          ),
        ).toBe(true);
        continue;
      }

      expectedTargetKeys.push(...expected.targets.map((label) => targetKey(caseId, label)));
      actualTargetKeys.push(...observed.targets.map((label) => targetKey(caseId, label)));
      expectedDiagnosticKeys.push(
        ...expected.diagnostics.map((label) => diagnosticKey(caseId, label)),
      );
      actualDiagnosticKeys.push(
        ...observed.diagnostics.map((label) => diagnosticKey(caseId, label)),
      );
    }

    const targetScore = scoreExactMatches(expectedTargetKeys, actualTargetKeys);
    const diagnosticScore = scoreExactMatches(expectedDiagnosticKeys, actualDiagnosticKeys);
    const overallScore = scoreExactMatches(
      [...expectedTargetKeys, ...expectedDiagnosticKeys],
      [...actualTargetKeys, ...actualDiagnosticKeys],
    );

    console.info('SpecTrace outline binding corpus v1 scores', {
      targets: targetScore,
      diagnostics: diagnosticScore,
      overall: overallScore,
      unscoredCases,
    });

    expect(targetScore).toEqual({
      truePositives: 14,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(diagnosticScore).toEqual({
      truePositives: 3,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(overallScore).toEqual({
      truePositives: 17,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
    expect(unscoredCases).toEqual(['ambiguous-target-resolution']);
  });

  it('keeps valid sibling block coverage when a sibling block is defective or empty', () => {
    const { casesById } = loadCorpus();

    const overlapping = analyzeGherkinExampleBindings(
      casesById.get('overlapping-blocks-missing-header-and-ragged-row')!.input,
    );
    const overlappingTargets = new Map(
      overlapping.coverage.targets.map((target) => [target.identifier, target]),
    );
    expect(overlappingTargets.get('acme/shop#101')?.status).toBe('referenced');
    expect(overlappingTargets.get('acme/shop#101')?.scenarios).toHaveLength(2);
    expect(overlappingTargets.get('acme/roadmap/REQ-PRICE-DOMESTIC')?.status).toBe('referenced');
    expect(overlappingTargets.get('acme/roadmap/REQ-PRICE-DOMESTIC')?.scenarios).toHaveLength(2);
    expect(overlappingTargets.get('acme/roadmap/REQ-PRICE-INTL')?.status).toBe('uninstantiable');
    expect(overlappingTargets.get('acme/roadmap/REQ-PRICE-INTL')?.scenarios).toHaveLength(0);

    const emptySibling = analyzeGherkinExampleBindings(
      casesById.get('empty-examples-with-valid-sibling')!.input,
    );
    const emptyTargets = new Map(
      emptySibling.coverage.targets.map((target) => [target.identifier, target]),
    );
    expect(emptyTargets.get('acme/shop#102')?.status).toBe('referenced');
    expect(emptyTargets.get('acme/roadmap/REQ-REFUND-DIGITAL')?.status).toBe('referenced');
    expect(emptyTargets.get('acme/roadmap/REQ-REFUND-PHYSICAL')?.status).toBe('uninstantiable');
  });

  it('rejects missing or repeated case IDs', () => {
    const { casesDoc, expectedDoc } = loadCorpus();

    expect(() =>
      validateCorpus({ ...casesDoc, cases: casesDoc.cases.slice(1) }, expectedDoc),
    ).toThrow(
      /cases\.json: missing case ID\(s\): overlapping-blocks-missing-header-and-ragged-row/,
    );

    expect(() =>
      validateCorpus({ ...casesDoc, cases: [...casesDoc.cases, casesDoc.cases[0]!] }, expectedDoc),
    ).toThrow(
      /cases\.json: repeated case ID\(s\): overlapping-blocks-missing-header-and-ragged-row/,
    );

    expect(() =>
      validateCorpus(casesDoc, { ...expectedDoc, cases: expectedDoc.cases.slice(1) }),
    ).toThrow(
      /expected\.json: missing case ID\(s\): overlapping-blocks-missing-header-and-ragged-row/,
    );

    expect(() =>
      validateCorpus(casesDoc, {
        ...expectedDoc,
        cases: [...expectedDoc.cases, expectedDoc.cases[0]!],
      }),
    ).toThrow(
      /expected\.json: repeated case ID\(s\): overlapping-blocks-missing-header-and-ragged-row/,
    );
  });

  it('detects wrong labels and prevents duplicate observations from inflating true positives', () => {
    const { casesById, expectedById } = loadCorpus();
    const caseId = 'overlapping-blocks-missing-header-and-ragged-row';
    const result = analyzeGherkinExampleBindings(casesById.get(caseId)!.input);
    const observed = observeResult(caseId, result);
    const expected = expectedById.get(caseId)!;

    // Flip an uninstantiable target label to referenced.
    const wrongTargetExpected = expected.targets.map((target) =>
      target.identifier === 'acme/roadmap/REQ-PRICE-INTL'
        ? { ...target, status: 'referenced' as const }
        : target,
    );
    const targetMismatch = scoreExactMatches(
      wrongTargetExpected.map((label) => targetKey(caseId, label)),
      observed.targets.map((label) => targetKey(caseId, label)),
    );
    expect(targetMismatch).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });

    // Change a diagnostic code from missing_placeholder_binding to ragged_row.
    const wrongDiagExpected = expected.diagnostics.map((diag) =>
      diag.code === 'missing_placeholder_binding' ? { ...diag, code: 'ragged_row' as const } : diag,
    );
    const diagMismatch = scoreExactMatches(
      wrongDiagExpected.map((label) => diagnosticKey(caseId, label)),
      observed.diagnostics.map((label) => diagnosticKey(caseId, label)),
    );
    expect(diagMismatch).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });

    // Duplicate computed observation must count as 1 TP + 1 FP, not 2 TP.
    const singleExpected = [diagnosticKey(caseId, expected.diagnostics[0]!)];
    const duplicatedActual = [
      diagnosticKey(caseId, observed.diagnostics[0]!),
      diagnosticKey(caseId, observed.diagnostics[0]!),
    ];
    expect(scoreExactMatches(singleExpected, duplicatedActual)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
