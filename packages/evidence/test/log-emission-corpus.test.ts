import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  compareStructuredLogEmissionRegressions,
  type StructuredLogEmissionRegressionResult,
} from '../src/structured-log-emission-regressions.js';
import type { StructuredLogDiagnostic } from '../src/structured-log-contract.js';

interface Fixture {
  schemaVersion: number;
  id: string;
  before: Parameters<typeof compareStructuredLogEmissionRegressions>[0]['before'];
  after: Parameters<typeof compareStructuredLogEmissionRegressions>[0]['after'];
  events: Parameters<typeof compareStructuredLogEmissionRegressions>[0]['events'];
  expected: {
    newFailures: StructuredLogDiagnostic[];
    persistentFailures: StructuredLogDiagnostic[];
    inconclusive: StructuredLogDiagnostic[];
  };
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/log-emission-corpus-v1/', import.meta.url),
);
const requiredIds = [
  'seeded-regression',
  'corrected-revision',
  'independent-clean-changes',
  'partial-inventory',
];
const canary = 'LOG_EMISSION_CANARY_7c42';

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

// Consume each expected label once so duplicate actual diagnostics count as extras.
function score(
  actual: readonly StructuredLogDiagnostic[],
  expected: readonly StructuredLogDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index === -1) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length === 0 ? null : truePositives / actual.length,
    recall: expected.length === 0 ? null : truePositives / expected.length,
  };
}

function readFixtures(): Fixture[] {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort();
  expect(files).toEqual([
    '01-seeded-regression.json',
    '02-corrected-revision.json',
    '03-independent-clean-changes.json',
    '04-partial-inventory.json',
  ]);
  return files.map((name) => JSON.parse(readFileSync(`${directory}/${name}`, 'utf8')) as Fixture);
}

function run(fixture: Fixture): StructuredLogEmissionRegressionResult {
  return compareStructuredLogEmissionRegressions({
    before: fixture.before,
    after: fixture.after,
    events: fixture.events,
  });
}

describe('SignalWatch structured log emission corpus v1', () => {
  it('runs the comparator on every versioned fixture and scores new failures by full identity', () => {
    const fixtures = readFixtures();
    const ids = fixtures.map(({ id }) => id);
    expect([...ids].sort()).toEqual([...requiredIds].sort());
    expect(new Set(ids).size).toBe(ids.length);

    const computed = fixtures.map((fixture) => ({ fixture, result: run(fixture) }));
    const seeded = computed.find(({ fixture }) => fixture.id === 'seeded-regression')!;
    expect(seeded.result.status).toBe('complete');
    expect(seeded.result.evidenceCeiling).toBe('static_tool');
    expect(seeded.result.newFailures).toEqual(seeded.fixture.expected.newFailures);
    expect(seeded.result.persistentFailures).toEqual(seeded.fixture.expected.persistentFailures);
    expect(seeded.result.inconclusive).toEqual(seeded.fixture.expected.inconclusive);
    expect(seeded.result.newFailures).toHaveLength(2);
    expect(seeded.result.persistentFailures).toHaveLength(2);

    const workerValid = seeded.fixture.events.find((event) => event.type === 'worker')!;
    expect(seeded.result.newFailures).not.toContainEqual(
      expect.objectContaining({ event: 'worker', field: 'status', location: workerValid.location }),
    );

    const partial = computed.find(({ fixture }) => fixture.id === 'partial-inventory')!;
    expect(partial.result.status).toBe('inconclusive');
    expect(partial.result.newFailures).toEqual(partial.fixture.expected.newFailures);
    expect(partial.result.persistentFailures).toEqual(partial.fixture.expected.persistentFailures);
    expect(partial.result.inconclusive).toEqual(partial.fixture.expected.inconclusive);

    const scored = computed.filter(({ result }) => result.status === 'complete');
    const actualNew = scored.flatMap(({ result }) => result.newFailures);
    const expectedNew = scored.flatMap(({ fixture }) => fixture.expected.newFailures);
    const newFailureScores = score(actualNew, expectedNew);
    const unscoredCaseIds = computed
      .filter(({ result }) => result.status === 'inconclusive')
      .map(({ fixture }) => fixture.id);

    console.info('new failure scores', newFailureScores);
    console.info('unscored cases', unscoredCaseIds);
    expect(newFailureScores).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unscoredCaseIds).toEqual(['partial-inventory']);
    for (const { fixture, result } of computed) {
      expect(result.newFailures, fixture.id).toEqual(fixture.expected.newFailures);
      expect(result.persistentFailures, fixture.id).toEqual(fixture.expected.persistentFailures);
      expect(result.inconclusive, fixture.id).toEqual(fixture.expected.inconclusive);
    }
    expect(JSON.stringify(computed)).not.toContain(canary);
  });

  it('rejects missing or repeated case IDs and detects an incorrect expected label', () => {
    const fixtures = readFixtures();
    expect(() => {
      const missing = fixtures.filter(({ id }) => id !== 'corrected-revision');
      expect(missing.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
    }).toThrow();
    expect(() => {
      const repeated = [...fixtures, { ...fixtures[0]!, id: fixtures[1]!.id }];
      expect(new Set(repeated.map(({ id }) => id)).size).toBe(repeated.length);
    }).toThrow();

    const seeded = fixtures.find(({ id }) => id === 'seeded-regression')!;
    const actual = run(seeded).newFailures;
    const wrongLabels = seeded.expected.newFailures.map((label, index) =>
      index === 0 ? { ...label, field: 'wrongField' } : label,
    );
    expect(score(actual, wrongLabels)).toMatchObject({ extras: 1, misses: 1 });

    const sanitized = run({
      ...seeded,
      events: [
        ...seeded.events,
        {
          type: 'request',
          location: { path: 'src/canary.ts', line: 99 },
          fields: [{ name: 'status', value: { kind: 'known', value: canary } }],
        },
      ],
    });
    expect(JSON.stringify(sanitized)).not.toContain(canary);
  });
});
