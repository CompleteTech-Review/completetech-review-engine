import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  correlateRequirementTraceLinks,
  type AuthorizedRequirementTraceTarget,
  type RequirementTraceScenario,
} from '../src/requirement-trace-links.js';

interface TraceResult {
  resolved: ReturnType<typeof correlateRequirementTraceLinks>['resolved'];
  ambiguous: ReturnType<typeof correlateRequirementTraceLinks>['ambiguous'];
  missing: ReturnType<typeof correlateRequirementTraceLinks>['missing'];
}

interface Case {
  id: string;
  input: {
    scenarios: RequirementTraceScenario[];
    linkedTargets: AuthorizedRequirementTraceTarget[];
    inventoryComplete: boolean;
  };
  expected: TraceResult;
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/spec-trace-baseline-v1/', import.meta.url),
);
const caseFiles = [
  'ambiguous-link.json',
  'corrected-clean-links.json',
  'feature-links-dropped.json',
  'partial-capture.json',
  'renamed-requirement.json',
  'scoped-duplicate-issue-numbers.json',
];

function sameLabel(left: object, right: object) {
  return (
    JSON.stringify(Object.entries(left).sort()) === JSON.stringify(Object.entries(right).sort())
  );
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
    expect(item.expected).toBeDefined();
    expect(item.input).toBeDefined();
  }
  return cases;
}

describe('SpecTrace requirement-link baseline corpus v1', () => {
  it('matches every case to independent labels and reports outcome scores', () => {
    const totals = {
      resolved: { actual: [] as object[], expected: [] as object[] },
      ambiguous: { actual: [] as object[], expected: [] as object[] },
      confirmedMissing: { actual: [] as object[], expected: [] as object[] },
      unknownCoverage: { actual: [] as object[], expected: [] as object[] },
    };

    for (const item of loadCases()) {
      const observed = correlateRequirementTraceLinks(item.input);
      for (const category of ['resolved', 'ambiguous'] as const) {
        const expected = item.expected[category];
        const actual = observed[category];
        const result = score(actual, expected);
        expect(result.falsePositives, `${item.id}: extra ${category}`).toBe(0);
        expect(result.misses, `${item.id}: missing ${category}`).toBe(0);
        totals[category].actual.push(...actual);
        totals[category].expected.push(...expected);
      }
      const missingResult = score(observed.missing, item.expected.missing);
      expect(missingResult.falsePositives, `${item.id}: extra missing or unknown links`).toBe(0);
      expect(missingResult.misses, `${item.id}: missing missing or unknown labels`).toBe(0);
      for (const status of ['missing', 'unknown'] as const) {
        const key = status === 'missing' ? 'confirmedMissing' : 'unknownCoverage';
        totals[key].actual.push(...observed.missing.filter((label) => label.status === status));
        totals[key].expected.push(
          ...item.expected.missing.filter((label) => label.status === status),
        );
      }
    }

    for (const [name, group] of Object.entries(totals)) {
      const result = score(group.actual, group.expected);
      console.info(`${name}: ${JSON.stringify(result)}`);
      expect(result.truePositives, `${name}: corpus must exercise this outcome`).toBeGreaterThan(0);
      expect(result.falsePositives).toBe(0);
      expect(result.misses).toBe(0);
      expect(result.precision).toBe(1);
      expect(result.recall).toBe(1);
    }
  });

  it('rejects a changed label and consumes duplicate labels only once', () => {
    const item = loadCases().find((candidate) => candidate.id === 'feature-links-dropped');
    expect(item).toBeDefined();
    const observed = correlateRequirementTraceLinks(item!.input).missing;
    const changed = [{ ...item!.expected.missing[0]!, identifier: 'north/shop#999' }];
    expect(score(observed.slice(0, 1), changed)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      misses: 1,
      precision: 0,
      recall: 0,
    });
    expect(
      score([...observed.slice(0, 1), ...observed.slice(0, 1)], item!.expected.missing),
    ).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      misses: 1,
    });
  });
});
