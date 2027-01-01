import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { assessRetryDelayFloors } from '../src/retry-delay-floor.js';

type Label = {
  policyId: string;
  errorClass: string;
  ordinal?: number;
  certainty: string;
};
type Corpus = {
  version: number;
  cases: { id: string; input: unknown; expected: Label[] }[];
};
const corpusPath = fileURLToPath(
  new URL(
    '../../../fixtures/evaluation/shared-schedule-delay-floors-v1/corpus.json',
    import.meta.url,
  ),
);
const requiredIds = ['shared-schedule-class-specific-floors'];

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
}

function score(actual: readonly Label[], expected: readonly Label[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const label of actual) {
    const index = remaining.findIndex((candidate) => canonical(candidate) === canonical(label));
    if (index >= 0) {
      truePositives++;
      remaining.splice(index, 1);
    }
  }
  return { truePositives, extras: actual.length - truePositives, misses: remaining.length };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.version).toBe(1);
  expect(corpus.cases.map(({ id }) => id).sort()).toEqual([...requiredIds].sort());
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

function replay(input: unknown): Label[] {
  const result = assessRetryDelayFloors(input as Parameters<typeof assessRetryDelayFloors>[0]);
  return result.checks.map((check) => ({
    policyId: check.policyId!,
    errorClass: check.errorClass!,
    ...(check.ordinal !== undefined ? { ordinal: check.ordinal } : {}),
    certainty: check.status,
  }));
}

describe('shared retry schedule delay floor corpus v1', () => {
  it('matches policy, error class, retry ordinal, and certainty one to one', () => {
    const item = loadCorpus().cases[0]!;
    const actual = replay(item.input);
    const determinate = (labels: Label[]) =>
      labels.filter(({ certainty }) => certainty !== 'unknown');
    const indeterminate = (labels: Label[]) =>
      labels.filter(({ certainty }) => certainty === 'unknown');
    const measured = score(determinate(actual), determinate(item.expected));
    expect(measured).toEqual({ truePositives: 10, extras: 0, misses: 0 });
    expect(score(indeterminate(actual), indeterminate(item.expected))).toEqual({
      truePositives: 6,
      extras: 0,
      misses: 0,
    });

    const precisionDenominator = measured.truePositives + measured.extras;
    const recallDenominator = measured.truePositives + measured.misses;
    expect({
      precision: measured.truePositives / precisionDenominator,
      recall: measured.truePositives / recallDenominator,
    }).toEqual({ precision: 1, recall: 1 });
    expect(actual.filter(({ certainty }) => certainty === 'terminal')).toHaveLength(1);
    expect(actual).toContainEqual({
      policyId: 'webhook',
      errorClass: 'quota',
      ordinal: 3,
      certainty: 'may-retry-too-early',
    });
  });

  it('rejects an attribution swap even when certainty totals stay unchanged', () => {
    const item = loadCorpus().cases[0]!;
    const actual = replay(item.input);
    const first = actual.findIndex(
      (label) =>
        label.policyId === 'checkout' && label.errorClass === 'rate_limit' && label.ordinal === 1,
    );
    const second = actual.findIndex(
      (label) =>
        label.policyId === 'checkout' &&
        label.errorClass === 'upstream_timeout' &&
        label.ordinal === 1,
    );
    expect(first).toBeGreaterThanOrEqual(0);
    expect(second).toBeGreaterThanOrEqual(0);
    const swapped = actual.map((label, index) => {
      if (index === first) return { ...label, errorClass: 'upstream_timeout' };
      if (index === second) return { ...label, errorClass: 'rate_limit' };
      return label;
    });
    expect(swapped.map(({ certainty }) => certainty).sort()).toEqual(
      actual.map(({ certainty }) => certainty).sort(),
    );
    expect(score(determinateOnly(swapped), determinateOnly(item.expected))).toEqual({
      truePositives: 8,
      extras: 2,
      misses: 2,
    });
  });
});

function determinateOnly(labels: Label[]) {
  return labels.filter(({ certainty }) => certainty !== 'unknown');
}
