import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  comparePrometheusAlertTemplateValues,
  type PrometheusAlertTemplateRule,
  type PrometheusAlertTemplateValuesDiagnostic as Diagnostic,
} from '../src/prometheus-alert-template-values.js';

type Input = {
  id: string;
  before: PrometheusAlertTemplateRule[];
  after: PrometheusAlertTemplateRule[];
};
type Loss = Extract<Diagnostic, { code: 'lost-value-reference' }>;
type Unsupported = Extract<Diagnostic, { code: 'unsupported-template' }>;
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/alert-value-reference-loss-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  version: number;
  cases: (Input & { expected: Loss[] })[];
  unsupported: (Input & { expected: Unsupported[] })[];
};

function replay({ id, before, after }: Input) {
  const result = comparePrometheusAlertTemplateValues({
    before: { complete: true, rules: before },
    after: { complete: true, rules: after },
  });
  expect(result.evidenceCeiling, id).toBe('static_tool');
  const serialized = JSON.stringify(result.diagnostics);
  for (const rule of [...before, ...after]) {
    for (const { parts } of rule.annotations) {
      for (const part of parts) {
        if (part.kind === 'literal') expect(serialized, id).not.toContain(part.text);
      }
    }
  }
  expect(serialized, id).not.toMatch(/\$|\{\{|FICTIONAL_/);
  return result;
}

type Observation = { id: string; diagnostic: Diagnostic };

function score(actual: Observation[], expected: Observation[]) {
  const remaining = [...expected];
  for (const observation of actual) {
    const index = remaining.findIndex((label) => isDeepStrictEqual(label, observation));
    if (index >= 0) remaining.splice(index, 1);
  }
  const truePositives = expected.length - remaining.length;
  return {
    truePositives,
    extras: actual.length - truePositives,
    misses: remaining.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

function observations() {
  const actual: Observation[] = [];
  const expected: Observation[] = [];
  for (const item of corpus.cases) {
    const result = replay(item);
    expect(result.status, item.id).toBe('complete');
    for (const diagnostic of result.diagnostics) actual.push({ id: item.id, diagnostic });
    for (const diagnostic of item.expected) expected.push({ id: item.id, diagnostic });
  }
  return { actual, expected };
}

describe('Prometheus alert value reference loss corpus v1', () => {
  it('pins positive and clean cases and conserves explicit references across each move', () => {
    expect(corpus.version).toBe(1);
    function counts(rules: PrometheusAlertTemplateRule[]) {
      const target = rules.find(
        ({ file, group, alert }) =>
          file === 'rules/harbor.yml' && group === 'tides' && alert === 'HighWater',
      )!;
      return Object.fromEntries(
        target.annotations.map(({ key, parts }) => [
          key,
          parts.filter(({ kind }) => kind === 'value').length,
        ]),
      );
    }

    expect(
      corpus.cases.map(({ id, before, after, expected }) => [
        id,
        counts(before),
        counts(after),
        expected.length,
      ]),
    ).toEqual([
      ['move-summary', { summary: 1, description: 1 }, { summary: 0, description: 2 }, 1],
      ['move-both-copies', { summary: 0, description: 2 }, { summary: 2, description: 0 }, 1],
      ['keep-one-copy', { summary: 2, description: 1 }, { summary: 1, description: 2 }, 0],
      ['literal-and-label-only', { summary: 0, description: 0 }, { summary: 0, description: 0 }, 0],
    ]);
  });

  it('matches each loss once by case, full identity and both source locations', () => {
    const { actual, expected } = observations();
    expect(score(actual, expected)).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('penalizes a label moved to the receiving annotation and unmatched duplicates', () => {
    const { actual, expected } = observations();
    const changed = expected.map(({ id, diagnostic }) => ({
      id,
      diagnostic: id === 'move-summary' ? { ...diagnostic, annotation: 'description' } : diagnostic,
    }));
    expect(score(actual, changed)).toEqual({
      truePositives: 1,
      extras: 1,
      misses: 1,
      precision: 0.5,
      recall: 0.5,
    });
    expect(score([...actual, actual[0]!], expected)).toEqual({
      truePositives: 2,
      extras: 1,
      misses: 0,
      precision: 2 / 3,
      recall: 1,
    });
    expect(score(actual, [...expected, expected[0]!])).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 1,
      precision: 1,
      recall: 2 / 3,
    });
  });

  it('keeps unsupported templates on either side inconclusive and outside scoring', () => {
    expect(corpus.unsupported.map(({ id }) => id)).toEqual([
      'unsupported-before',
      'unsupported-after',
    ]);
    for (const item of corpus.unsupported) {
      const result = replay(item);
      expect(result.status, item.id).toBe('inconclusive');
      expect(result.diagnostics, item.id).toStrictEqual(item.expected);
      expect(result.diagnostics.map(({ code }) => code)).toEqual(['unsupported-template']);
    }
  });
});
