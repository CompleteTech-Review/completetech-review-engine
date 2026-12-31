import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertTestTiming } from '../src/prometheus-alert-test-timing.js';

type Finding = { file: string; group: string; alert: string; caseId: string };
type Corpus = {
  version: number;
  rules: Parameters<typeof comparePrometheusAlertTestTiming>[0]['rules'];
  cases: Parameters<typeof comparePrometheusAlertTestTiming>[0]['cases'];
  expected: ReturnType<typeof comparePrometheusAlertTestTiming>;
  findingLabels: Finding[];
  unresolvedCaseIds: string[];
};

const corpusPath = fileURLToPath(
  new URL('../../../fixtures/evaluation/alert-hold-phase-corpus-v1/corpus.json', import.meta.url),
);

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

function score(actual: readonly Finding[], expected: readonly Finding[]) {
  const remaining = [...expected];
  let truePositives = 0;
  for (const finding of actual) {
    const index = remaining.findIndex((label) => canonical(label) === canonical(finding));
    if (index !== -1) {
      truePositives++;
      remaining.splice(index, 1);
    }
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

function replay(corpus: Corpus) {
  return comparePrometheusAlertTestTiming({ rules: corpus.rules, cases: corpus.cases });
}

function findings(result: ReturnType<typeof comparePrometheusAlertTestTiming>): Finding[] {
  return result.alerts.flatMap((alert) =>
    alert.unreachableExpectations.map((caseId) => ({
      file: alert.file,
      group: alert.group,
      alert: alert.alert,
      caseId,
    })),
  );
}

describe('Prometheus alert hold phase corpus v1', () => {
  it('replays exact alert results and scores complete finding labels one to one', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    expect(corpus.version).toBe(1);
    expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);

    const actual = replay(corpus);
    expect(actual).toEqual(corpus.expected);

    const clean = actual.alerts.filter(({ status }) => status === 'complete');
    const measured = score(findings({ ...actual, alerts: clean }), corpus.findingLabels);
    expect(measured).toEqual({
      truePositives: 2,
      extras: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });

    const unresolved = actual.alerts.filter(({ status }) => status === 'inconclusive');
    expect(unresolved.map(({ file }) => file).sort()).toEqual([
      'rules/api.yml',
      'rules/unknown.yml',
      'rules/worker.yml',
    ]);
    expect(corpus.unresolvedCaseIds).toEqual([
      'missing-cadence-is-unresolved',
      'ambiguous-shared-alert-name',
    ]);
  });

  it('keeps exact group and case attribution and excludes both aligned boundary ticks', () => {
    const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
    const result = replay(corpus);
    const actual = findings(result);
    expect(score(actual, corpus.findingLabels)).toMatchObject({
      truePositives: 2,
      extras: 0,
      misses: 0,
    });
    expect(actual).not.toContainEqual({
      file: 'rules/timing.yml',
      group: 'timing',
      alert: 'QueueDelayed',
      caseId: 'timing-at-first-new-eligible-tick',
    });
    expect(actual).not.toContainEqual({
      file: 'rules/timing.yml',
      group: 'timing',
      alert: 'QueueDelayed',
      caseId: 'timing-after-first-new-eligible-tick',
    });
    expect(
      score(
        actual,
        corpus.findingLabels.map((label) => ({ ...label, group: 'worker' })),
      ),
    ).toMatchObject({
      truePositives: 0,
      extras: 2,
      misses: 2,
    });
  });
});
