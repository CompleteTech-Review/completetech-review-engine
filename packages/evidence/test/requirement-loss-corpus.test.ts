import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compareRequirementScenarioCoverage } from '../src/scenario-coverage-loss.js';
import type {
  AuthorizedRequirementTraceTarget,
  RequirementTraceScenario,
} from '../src/requirement-trace-links.js';

interface Label {
  kind: AuthorizedRequirementTraceTarget['kind'];
  identifier: string;
  source?: string;
  reason: 'removed-from-authorized-inventory' | 'last-scenario-reference-lost';
  previousScenarios: readonly {
    path: string;
    line: number;
    scenario: string;
    evidenceLevel: 'model_inferred';
  }[];
  evidenceLevel: 'model_inferred';
}

interface Snapshot {
  inventoryComplete: boolean;
  authorizedTargets: AuthorizedRequirementTraceTarget[];
  scenarios: RequirementTraceScenario[];
}

interface CorpusCase {
  id: string;
  previous: Snapshot;
  head: Snapshot;
  availability: { status: 'available' } | { status: 'unavailable'; reason: string };
  expected: Label[];
}

interface Corpus {
  version: number;
  cases: CorpusCase[];
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/requirement-loss-corpus-v1/', import.meta.url),
);
const requiredCaseIds = [
  'one-of-two-references-removed',
  'last-reference-lost',
  'removed-from-authorized-inventory',
  'moved-scenario-keeps-coverage',
  'ambiguous-previous-target-sources',
  'ambiguous-head-target-sources',
  'incomplete-head-snapshot',
  'incomplete-previous-snapshot',
  'scenario-tag-does-not-authorize-target',
];
const requiredUnavailableIds = [
  'ambiguous-head-target-sources',
  'ambiguous-previous-target-sources',
  'incomplete-head-snapshot',
  'incomplete-previous-snapshot',
];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

// Consume each independent expected label once; duplicate actuals remain extras.
function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(observation));
    if (index === -1) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  expect(
    readdirSync(directory)
      .filter((name) => name.endsWith('.json'))
      .sort(),
  ).toEqual(['corpus.json']);
  const corpus = JSON.parse(readFileSync(`${directory}/corpus.json`, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('SpecTrace requirement coverage loss corpus v1', () => {
  it('matches independently labeled exact observations for every available paired snapshot', () => {
    const corpus = loadCorpus();
    const available = corpus.cases.filter(
      ({ availability }) => availability.status === 'available',
    );
    const allActual: Label[] = [];
    const allExpected: Label[] = [];
    for (const item of available) {
      const actual = compareRequirementScenarioCoverage(item).losses;
      const result = score(actual, item.expected);
      expect(result.extras, `${item.id}: unexpected or incorrectly labeled observation`).toBe(0);
      expect(result.misses, `${item.id}: missing labeled observation`).toBe(0);
      allActual.push(...actual);
      allExpected.push(...item.expected);
    }

    const unavailable = corpus.cases
      .filter(({ availability }) => availability.status === 'unavailable')
      .map(({ id }) => id)
      .sort();
    expect(unavailable).toEqual([...requiredUnavailableIds].sort());
    expect(allActual).toHaveLength(2);
    expect(allExpected).toHaveLength(2);
    const metrics = score(allActual, allExpected);
    console.info('available observation metrics', metrics);
    console.info('unavailable cases', unavailable);
    expect(metrics).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('rejects a wrong source, location, or loss reason as a label mismatch', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find(({ id }) => id === 'last-reference-lost')!;
    const actual = compareRequirementScenarioCoverage(item).losses;
    const wrong = item.expected.map((label) => ({
      ...label,
      reason: 'removed-from-authorized-inventory' as const,
      previousScenarios: label.previousScenarios.map((location) => ({ ...location, line: 23 })),
    }));
    expect(score(actual, wrong)).toMatchObject({ truePositives: 0, extras: 1, misses: 1 });
  });
});
