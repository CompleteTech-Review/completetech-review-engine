import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  validateStructuredLogContract,
  type NormalizedLogEvent,
  type StructuredLogContract,
  type StructuredLogDiagnostic,
} from '../src/structured-log-contract.js';

interface Case {
  id: string;
  events: NormalizedLogEvent[];
  expected: StructuredLogDiagnostic[];
}
interface Corpus {
  version: number;
  contract: StructuredLogContract;
  cases: Case[];
}

const directory = fileURLToPath(
  new URL('../../../fixtures/evaluation/signal-watch-baseline-v1/', import.meta.url),
);
const requiredCaseIds = [
  'seeded-head',
  'optional-omission-clean',
  'revision-missing-required',
  'revision-corrected',
];
const canary = 'SIGNAL_WATCH_CANARY_8f31';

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

// Consume each independent label at most once, so duplicate actuals become extras.
function score(
  actual: readonly StructuredLogDiagnostic[],
  expected: readonly StructuredLogDiagnostic[],
) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const diagnostic of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(diagnostic));
    if (index < 0) continue;
    truePositives++;
    remaining.splice(index, 1);
  }
  const extras = actual.length - truePositives;
  const misses = remaining.length;
  return {
    truePositives,
    extras,
    misses,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function loadCorpus(): Corpus {
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.json'))
    .sort();
  expect(files).toEqual(['corpus.json']);
  const corpus = JSON.parse(readFileSync(`${directory}/corpus.json`, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map((item) => item.id).sort()).toEqual([...requiredCaseIds].sort());
  expect(new Set(corpus.cases.map((item) => item.id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('SignalWatch structured log baseline corpus v1', () => {
  it('runs every labeled synthetic head against the pinned contract', () => {
    const corpus = loadCorpus();
    const allActual: StructuredLogDiagnostic[] = [];
    const allExpected: StructuredLogDiagnostic[] = [];
    for (const item of corpus.cases) {
      const actual = validateStructuredLogContract(corpus.contract, item.events).diagnostics;
      const result = score(actual, item.expected);
      expect(result.extras, `${item.id}: unexpected diagnostics`).toBe(0);
      expect(result.misses, `${item.id}: missing labels`).toBe(0);
      allActual.push(...actual);
      allExpected.push(...item.expected);
    }

    const confirmed = (item: StructuredLogDiagnostic) => item.code !== 'unknown-value';
    const confirmedScores = score(allActual.filter(confirmed), allExpected.filter(confirmed));
    const dynamicUnknownScores = score(
      allActual.filter((item) => item.code === 'unknown-value'),
      allExpected.filter((item) => item.code === 'unknown-value'),
    );
    const unknownEvents = allActual.filter((item) => item.code === 'unknown-event').length;
    console.info('confirmed diagnostics', confirmedScores);
    console.info('dynamic unknown values', dynamicUnknownScores);
    console.info('unknown event diagnostics', unknownEvents);
    expect(confirmedScores).toEqual({
      truePositives: 6,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(dynamicUnknownScores).toEqual({
      truePositives: 1,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(unknownEvents).toBe(1);
    expect(JSON.stringify(allActual)).not.toContain(canary);
  });

  it('rejects a changed label and keeps canary values out of validation errors', () => {
    const corpus = loadCorpus();
    const item = corpus.cases.find((candidate) => candidate.id === 'seeded-head')!;
    const actual = validateStructuredLogContract(corpus.contract, item.events).diagnostics;
    const changed = item.expected.map((label) =>
      label.code === 'type-mismatch' ? { ...label, field: 'wrongField' } : label,
    );
    expect(score(actual, changed)).toMatchObject({ extras: 1, misses: 1 });

    let message = '';
    try {
      validateStructuredLogContract(corpus.contract, [
        {
          type: 'request',
          location: { path: `src/${canary} private.ts`, line: 1 },
          fields: [],
        },
      ]);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toBe('invalid input');
    expect(message).not.toContain(canary);
    expect(JSON.stringify(actual)).not.toContain(canary);
  });
});
