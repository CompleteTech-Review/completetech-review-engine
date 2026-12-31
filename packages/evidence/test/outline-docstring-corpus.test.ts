import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  analyzeGherkinDocStringBindings,
  type GherkinDocStringBindingOutline,
} from '../src/gherkin-docstring-bindings.js';

type AnalyzerInput = Parameters<typeof analyzeGherkinDocStringBindings>[0];
type AnalyzerOutput = ReturnType<typeof analyzeGherkinDocStringBindings>;

interface UnboundReferenceLabel {
  path: string;
  outlineLine: number;
  examplesLine: number;
  scenario: string;
  examplesName?: string;
  placeholder: string;
}

interface SourceAttributionLabel extends UnboundReferenceLabel {
  stepLines: number[];
  docStringLines: number[];
  sources: Array<'step' | 'doc_string'>;
}

interface UnavailableDiagnosticLabel {
  code: 'doc_string_parse_unavailable';
  path: string;
  outlineLine: number;
  examplesLine: null;
  rowLine: null;
  scenario: string;
  stepLines: number[];
  docStringLine?: number;
  reason?: string;
  evidenceLevel: 'model_inferred';
}

interface UsableRowLocation {
  path: string;
  outlineLine: number;
  examplesLine: number;
  rowLine: number;
}

interface TargetStatusLabel {
  kind: 'issue' | 'project_requirement';
  identifier: string;
  status: string;
}

interface CorpusCase {
  id: string;
  kind: 'defect' | 'clean' | 'unavailable';
  input: AnalyzerInput;
  expected: {
    bindingStatus: AnalyzerOutput['bindingStatus'];
    unboundReferences: UnboundReferenceLabel[];
    sourceAttributions: SourceAttributionLabel[];
    unavailableDiagnostics: UnavailableDiagnosticLabel[];
    usableRowLocations: UsableRowLocation[];
    targetStatuses: TargetStatusLabel[];
  };
  forbiddenOutputs: string[];
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/outline-docstring-corpus-v1/corpus.json', import.meta.url),
);

const expectedIds = [
  'single-outline-missing-in-one-block',
  'single-outline-restored-binding',
  'literal-angle-brackets-clean',
  'unavailable-parser-output',
];

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => [k, canonicalize(v)]),
    );
  }
  return value;
}

function sameLabel(left: object, right: object) {
  return JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));
}

function score(actual: readonly object[], expected: readonly object[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.findIndex((candidate) => sameLabel(candidate, label));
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
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function extractUnboundReferences(output: AnalyzerOutput): UnboundReferenceLabel[] {
  const items: UnboundReferenceLabel[] = [];
  for (const block of output.unboundByBlock) {
    for (const placeholder of block.unbound) {
      items.push({
        path: block.path,
        outlineLine: block.outlineLine,
        examplesLine: block.examplesLine,
        scenario: block.scenario,
        ...(block.examplesName === undefined ? {} : { examplesName: block.examplesName }),
        placeholder: placeholder.name,
      });
    }
  }
  return items;
}

function extractSourceAttributions(output: AnalyzerOutput): SourceAttributionLabel[] {
  const items: SourceAttributionLabel[] = [];
  for (const block of output.unboundByBlock) {
    for (const placeholder of block.unbound) {
      items.push({
        path: block.path,
        outlineLine: block.outlineLine,
        examplesLine: block.examplesLine,
        scenario: block.scenario,
        ...(block.examplesName === undefined ? {} : { examplesName: block.examplesName }),
        placeholder: placeholder.name,
        stepLines: [...placeholder.stepLines],
        docStringLines: [...placeholder.docStringLines],
        sources: [...placeholder.sources],
      });
    }
  }
  return items;
}

function extractUnavailableDiagnostics(output: AnalyzerOutput): UnavailableDiagnosticLabel[] {
  return output.diagnostics
    .filter((diag) => diag.code === 'doc_string_parse_unavailable')
    .map((diag) => ({
      code: 'doc_string_parse_unavailable' as const,
      path: diag.path,
      outlineLine: diag.outlineLine,
      examplesLine: null,
      rowLine: null,
      scenario: diag.scenario,
      stepLines: diag.stepLines ? [...diag.stepLines] : [],
      ...(diag.docStringLine === undefined ? {} : { docStringLine: diag.docStringLine }),
      ...(diag.reason === undefined ? {} : { reason: diag.reason }),
      evidenceLevel: diag.evidenceLevel,
    }));
}

/**
 * Naive sibling-borrowing baseline used only as a contrast to demonstrate why
 * pooling Examples headers across sibling blocks masks a real missing binding.
 */
function detectUnboundWithSiblingHeaders(
  outlines: readonly GherkinDocStringBindingOutline[],
): UnboundReferenceLabel[] {
  const items: UnboundReferenceLabel[] = [];
  for (const outline of outlines) {
    const placeholders = new Set<string>();
    for (const step of outline.steps) {
      for (const name of step.placeholders ?? []) placeholders.add(name);
      if (step.docString?.status === 'parsed') {
        for (const p of step.docString.placeholders) placeholders.add(p.name);
      }
    }
    const pooledHeaders = new Set<string>();
    for (const block of outline.examples) {
      for (const header of block.headers) pooledHeaders.add(header);
    }
    for (const block of outline.examples) {
      for (const placeholder of placeholders) {
        if (!pooledHeaders.has(placeholder)) {
          items.push({
            path: outline.path,
            outlineLine: outline.line,
            examplesLine: block.line,
            scenario: outline.name,
            ...(block.name === undefined ? {} : { examplesName: block.name }),
            placeholder,
          });
        }
      }
    }
  }
  return items;
}

function loadCases(): CorpusCase[] {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: CorpusCase[];
  };
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...expectedIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus.cases;
}

describe('outline-docstring-corpus v1', () => {
  it('scores unbound references, source attribution and unavailable parser output independently', () => {
    const totals = {
      unboundReferences: { actual: [] as object[], expected: [] as object[] },
      sourceAttributions: { actual: [] as object[], expected: [] as object[] },
      unavailableDiagnostics: { actual: [] as object[], expected: [] as object[] },
    };

    for (const item of loadCases()) {
      const observed = analyzeGherkinDocStringBindings(item.input);

      expect(observed.bindingStatus, item.id).toBe(item.expected.bindingStatus);

      const actualUnbound = extractUnboundReferences(observed);
      const actualAttribution = extractSourceAttributions(observed);
      const actualUnavailable = extractUnavailableDiagnostics(observed);

      totals.unboundReferences.actual.push(...actualUnbound);
      totals.unboundReferences.expected.push(...item.expected.unboundReferences);
      totals.sourceAttributions.actual.push(...actualAttribution);
      totals.sourceAttributions.expected.push(...item.expected.sourceAttributions);
      totals.unavailableDiagnostics.actual.push(...actualUnavailable);
      totals.unavailableDiagnostics.expected.push(...item.expected.unavailableDiagnostics);

      expect(
        observed.usableRows.map((row) => ({
          path: row.path,
          outlineLine: row.outlineLine,
          examplesLine: row.examplesLine,
          rowLine: row.rowLine,
        })),
        `${item.id}: usable rows`,
      ).toEqual(item.expected.usableRowLocations);

      expect(
        observed.coverage.targets.map((target) => ({
          kind: target.kind,
          identifier: target.identifier,
          status: target.status,
        })),
        `${item.id}: target statuses`,
      ).toEqual(item.expected.targetStatuses);

      const serialized = JSON.stringify(observed);
      for (const forbidden of item.forbiddenOutputs) {
        expect(serialized, `${item.id}: leaked ${forbidden}`).not.toContain(forbidden);
      }
      expect(serialized, `${item.id}: execution claim`).not.toMatch(
        /\b(executed|passed|failed|verified)\b/i,
      );
    }

    for (const [name, group] of Object.entries(totals)) {
      const result = score(group.actual, group.expected);
      console.info(`${name}: ${JSON.stringify(result)}`);
      expect(result).toEqual({
        truePositives: 1,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    }
  });

  it('demonstrates that borrowing a sibling header masks a real missing binding', () => {
    const defect = loadCases().find((item) => item.id === 'single-outline-missing-in-one-block')!;
    const helperScore = score(
      extractUnboundReferences(analyzeGherkinDocStringBindings(defect.input)),
      defect.expected.unboundReferences,
    );
    const naiveScore = score(
      detectUnboundWithSiblingHeaders(defect.input.outlines),
      defect.expected.unboundReferences,
    );

    expect(helperScore).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(naiveScore).toEqual({
      truePositives: 0,
      falsePositives: 0,
      misses: 1,
      precision: null,
      recall: 0,
    });
  });

  it('clears the unbound reference once the binding is restored in the second block', () => {
    const restored = loadCases().find((item) => item.id === 'single-outline-restored-binding')!;
    const observed = analyzeGherkinDocStringBindings(restored.input);

    expect(observed.bindingStatus).toBe('complete');
    expect(observed.diagnostics).toEqual([]);
    expect(observed.unboundByBlock).toEqual([]);
    expect(observed.usableRows).toHaveLength(3);
  });

  it('keeps raw step text, doc string content and target bodies out of reported results', () => {
    const defect = loadCases().find((item) => item.id === 'single-outline-missing-in-one-block')!;
    const rawOutline = defect.input.outlines[0]!;
    const injectedInput = {
      ...defect.input,
      outlines: [
        {
          ...rawOutline,
          steps: rawOutline.steps.map((step, index) => ({
            ...step,
            text: `RAW_STEP_TEXT_${index} <recipient>`,
            docString:
              step.docString?.status === 'parsed'
                ? { ...step.docString, content: `RAW_DOCSTRING_BODY_${index} <recipient>` }
                : step.docString,
          })),
        },
      ],
      authorizedTargets: defect.input.authorizedTargets.map((target, index) => ({
        ...target,
        body: `RAW_TARGET_BODY_${index}`,
      })),
    } as unknown as AnalyzerInput;

    const observed = analyzeGherkinDocStringBindings(injectedInput);
    const serialized = JSON.stringify(observed);

    for (const secret of [
      'RAW_STEP_TEXT_0',
      'RAW_STEP_TEXT_1',
      'RAW_DOCSTRING_BODY_0',
      'RAW_DOCSTRING_BODY_1',
      'RAW_TARGET_BODY_0',
      'RAW_TARGET_BODY_1',
      'RAW_TARGET_BODY_2',
      ...defect.forbiddenOutputs,
    ]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it('scores source attribution separately and rejects wrong or duplicate labels', () => {
    const defect = loadCases().find((item) => item.id === 'single-outline-missing-in-one-block')!;
    const observed = analyzeGherkinDocStringBindings(defect.input);
    const unbound = extractUnboundReferences(observed)[0]!;
    const attribution = extractSourceAttributions(observed)[0]!;

    const wrongSourceLine = [{ ...attribution, docStringLines: [10, 99] }];
    expect(score([unbound], defect.expected.unboundReferences)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(wrongSourceLine, defect.expected.sourceAttributions)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([unbound, unbound], defect.expected.unboundReferences)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });
  });
});
