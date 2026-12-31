import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { correlateScenarioTagTrace } from '../src/scenario-tag-trace.js';

type TraceInput = Parameters<typeof correlateScenarioTagTrace>[0];
type TraceOutput = ReturnType<typeof correlateScenarioTagTrace>;

interface ExpectedOutput {
  trace: Omit<TraceOutput['trace'], 'version'>;
  unmapped: TraceOutput['unmapped'];
  ambiguousMappings: TraceOutput['ambiguousMappings'];
}

interface Case {
  id: string;
  input: TraceInput;
  expected: ExpectedOutput;
}

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/gherkin-tag-scope-corpus-v1/corpus.json', import.meta.url),
);
const expectedIds = [
  'scoped-inheritance-and-reused-names',
  'ambiguous-tag-two-authorized-targets',
  'incomplete-inventory-unknown-targets',
  'complete-inventory-missing-target',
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

function loadCases(): Case[] {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as {
    version: number;
    cases: Case[];
  };
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...expectedIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus.cases;
}

describe('SpecTrace Gherkin tag-scope corpus v1', () => {
  it('scores independent labels one to one across scope, ambiguity and unknown coverage', () => {
    const totals = {
      resolved: { actual: [] as object[], expected: [] as object[] },
      unmapped: { actual: [] as object[], expected: [] as object[] },
      ambiguousMappings: { actual: [] as object[], expected: [] as object[] },
      confirmedMissing: { actual: [] as object[], expected: [] as object[] },
      unknownCoverage: { actual: [] as object[], expected: [] as object[] },
      ambiguousTargets: { actual: [] as object[], expected: [] as object[] },
    };

    for (const item of loadCases()) {
      const observed = correlateScenarioTagTrace(item.input);

      for (const [label, actual, expected] of [
        ['resolved', observed.trace.resolved, item.expected.trace.resolved],
        ['ambiguousTargets', observed.trace.ambiguous, item.expected.trace.ambiguous],
        ['unmapped', observed.unmapped, item.expected.unmapped],
        ['ambiguousMappings', observed.ambiguousMappings, item.expected.ambiguousMappings],
      ] as const) {
        const result = score(actual, expected);
        expect(result.falsePositives, `${item.id}: extra ${label}`).toBe(0);
        expect(result.misses, `${item.id}: missing ${label}`).toBe(0);
        totals[label].actual.push(...actual);
        totals[label].expected.push(...expected);
      }

      const missingResult = score(observed.trace.missing, item.expected.trace.missing);
      expect(missingResult.falsePositives, `${item.id}: extra missing or unknown links`).toBe(0);
      expect(missingResult.misses, `${item.id}: missing missing or unknown labels`).toBe(0);
      for (const status of ['missing', 'unknown'] as const) {
        const key = status === 'missing' ? 'confirmedMissing' : 'unknownCoverage';
        totals[key].actual.push(
          ...observed.trace.missing.filter((entry) => entry.status === status),
        );
        totals[key].expected.push(
          ...item.expected.trace.missing.filter((entry) => entry.status === status),
        );
      }
    }

    const expectedCounts = {
      resolved: 11,
      unmapped: 2,
      ambiguousMappings: 1,
      confirmedMissing: 1,
      unknownCoverage: 1,
    } as const;

    for (const [name, count] of Object.entries(expectedCounts)) {
      const group = totals[name as keyof typeof expectedCounts];
      const result = score(group.actual, group.expected);
      console.info(`${name}: ${JSON.stringify(result)}`);
      expect(result).toEqual({
        truePositives: count,
        falsePositives: 0,
        misses: 0,
        precision: 1,
        recall: 1,
      });
    }

    const unavailable = score(totals.ambiguousTargets.actual, totals.ambiguousTargets.expected);
    console.info(`ambiguousTargets: ${JSON.stringify(unavailable)}`);
    expect(unavailable).toEqual({
      truePositives: 0,
      falsePositives: 0,
      misses: 0,
      precision: null,
      recall: null,
    });
  });

  it('keeps unknown targets separate from evidence of coverage and isolates branch tags', () => {
    const cases = loadCases();
    const incomplete = cases.find((item) => item.id === 'incomplete-inventory-unknown-targets')!;
    const incompleteObserved = correlateScenarioTagTrace(incomplete.input);
    expect(incompleteObserved.trace.resolved.map((entry) => entry.identifier)).toEqual([
      'north/billing#30',
    ]);
    expect(incompleteObserved.trace.missing).toEqual([
      {
        path: 'features/retention.feature',
        line: 5,
        scenario: 'archives closed accounts',
        kind: 'project_requirement',
        identifier: 'north/roadmap/REQ-303',
        status: 'unknown',
      },
    ]);

    const scoped = cases.find((item) => item.id === 'scoped-inheritance-and-reused-names')!;
    const scopedObserved = correlateScenarioTagTrace(scoped.input);
    const examplesOnly = scopedObserved.trace.resolved.filter(
      (entry) => entry.identifier === 'north/billing#12',
    );
    expect(examplesOnly.map((entry) => [entry.path, entry.line])).toEqual([
      ['features/billing.feature', 8],
    ]);
    const siblingRule = scopedObserved.trace.resolved.filter(
      (entry) => entry.path === 'features/billing.feature' && entry.line === 15,
    );
    expect(siblingRule.map((entry) => entry.identifier)).toEqual(['north/billing#10']);
    const otherFile = scopedObserved.trace.resolved.filter(
      (entry) => entry.path === 'features/audit.feature',
    );
    expect(otherFile.map((entry) => entry.identifier)).toEqual(['north/roadmap/REQ-102']);
  });

  it('rejects a deliberately wrong label and consumes duplicate labels only once', () => {
    const scoped = loadCases().find((item) => item.id === 'scoped-inheritance-and-reused-names')!;
    const observed = correlateScenarioTagTrace(scoped.input);
    const target = observed.trace.resolved[0]!;
    const wrongLabel = [{ ...target, identifier: 'north/billing#999' }];
    expect(score([target], wrongLabel)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(score([target, target], [target])).toEqual({
      truePositives: 1,
      falsePositives: 1,
      misses: 0,
      precision: 0.5,
      recall: 1,
    });

    const unmapped = observed.unmapped[0]!;
    const wrongOrigin = [{ ...unmapped, tagLocation: { ...unmapped.tagLocation, line: 99 } }];
    expect(score([unmapped], wrongOrigin)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
  });
});
