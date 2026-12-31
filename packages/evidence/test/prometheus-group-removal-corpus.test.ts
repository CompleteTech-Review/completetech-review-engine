import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { comparePrometheusAlertLoss } from '../src/prometheus-alert-loss.js';
import { comparePrometheusRecordingRuleLoss } from '../src/prometheus-recording-rule-loss.js';

type Rule = {
  ruleset: string;
  group: string;
  kind: 'alert' | 'recording';
  name: string;
  labels?: readonly { name: string; value: string }[];
  file: string;
  line: number;
};
type ExpectedAlert = {
  ruleset: string;
  group: string;
  alert: string;
  previousLocations: { file: string; line: number }[];
};
type ExpectedRecording = {
  ruleset: string;
  group: string;
  series: string;
  labels: { name: string; value: string }[];
  previousLocations: { file: string; line: number }[];
};
const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/prometheus-group-removal-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as {
  base: Rule[];
  head: Rule[];
  expected: { alerts: ExpectedAlert[]; recordings: ExpectedRecording[] };
};
const complete = <T>(rules: readonly T[]) => ({ status: 'complete' as const, rules });
const alertProjection = (rules: readonly Rule[]) =>
  rules
    .filter((rule) => rule.kind === 'alert')
    .map(({ ruleset, group, kind, name, file, line }) => ({
      ruleset,
      group,
      kind,
      name,
      file,
      line,
    }));
const recordingProjection = (rules: readonly Rule[]) =>
  rules
    .filter((rule) => rule.kind === 'recording')
    .map((rule) => ({
      ruleset: rule.ruleset,
      group: rule.group,
      series: rule.name,
      labels: rule.labels ?? [],
      file: rule.file,
      line: rule.line,
    }));
const stable = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(',')}}`;
  }
  return JSON.stringify(value);
};

function score<T>(expected: readonly T[], actual: readonly T[]) {
  const remaining = [...actual];
  let truePositives = 0;
  for (const label of expected) {
    const index = remaining.findIndex((observation) => stable(observation) === stable(label));
    if (index !== -1) {
      truePositives += 1;
      remaining.splice(index, 1);
    }
  }
  const falsePositives = remaining.length;
  const misses = expected.length - truePositives;
  return {
    truePositives,
    falsePositives,
    misses,
    precision: truePositives / (truePositives + falsePositives),
    recall: truePositives / (truePositives + misses),
  };
}

function observations(base: Rule[], head: Rule[]) {
  const alertResult = comparePrometheusAlertLoss({
    base: complete(alertProjection(base)),
    head: complete(alertProjection(head)),
  });
  const recordingResult = comparePrometheusRecordingRuleLoss({
    base: complete(recordingProjection(base)),
    head: complete(recordingProjection(head)),
  });
  expect(alertResult.status).toBe('compared');
  expect(recordingResult.status).toBe('compared');
  if (alertResult.status !== 'compared' || recordingResult.status !== 'compared') {
    throw new Error('complete fixture inventories must be compared');
  }
  const recordings = recordingResult.removed.map((removed) => ({
    ...removed,
    labels: removed.previousLocations.map((location) => {
      const declaration = base.find(
        (rule) =>
          rule.kind === 'recording' &&
          rule.ruleset === removed.ruleset &&
          rule.group === removed.group &&
          rule.name === removed.series &&
          rule.file === location.file &&
          rule.line === location.line,
      );
      if (!declaration) throw new Error('removed recording location must exist in base');
      return declaration.labels ?? [];
    })[0],
  }));
  return { alerts: alertResult.disappeared, recordings };
}

describe('Prometheus group removal evaluation corpus', () => {
  it('scores independent alert and recording labels with exact prior locations', () => {
    const actual = observations(corpus.base, corpus.head);
    expect(actual.alerts.map(stable).sort()).toEqual(corpus.expected.alerts.map(stable).sort());
    expect(actual.recordings.map(stable).sort()).toEqual(
      corpus.expected.recordings.map(stable).sort(),
    );
    expect(score(corpus.expected.alerts, actual.alerts)).toEqual({
      truePositives: 2,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(corpus.expected.recordings, actual.recordings)).toEqual({
      truePositives: 3,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    const wrongLabel = corpus.expected.recordings.map((label, index) =>
      index === 0 ? { ...label, labels: [{ name: 'region', value: 'east' }] } : label,
    );
    expect(score(wrongLabel, actual.recordings)).toMatchObject({
      truePositives: 2,
      falsePositives: 1,
      misses: 1,
      precision: 2 / 3,
      recall: 2 / 3,
    });
  });

  it('keeps expected scores under permutations of both inventories', () => {
    for (const base of [corpus.base, [...corpus.base].reverse()]) {
      for (const head of [corpus.head, [...corpus.head].reverse()]) {
        const actual = observations(base, head);
        expect(score(corpus.expected.alerts, actual.alerts)).toMatchObject({
          truePositives: 2,
          falsePositives: 0,
          misses: 0,
        });
        expect(score(corpus.expected.recordings, actual.recordings)).toMatchObject({
          truePositives: 3,
          falsePositives: 0,
          misses: 0,
        });
      }
    }
  });

  it('does not treat omitted or parse-failed inventories as a clean comparison', () => {
    const unavailable = [{ status: 'omitted' as const }, { status: 'parse_failed' as const }];
    for (const inventory of unavailable) {
      for (const side of ['base', 'head'] as const) {
        const alertInput = {
          base: side === 'base' ? inventory : complete(alertProjection(corpus.base)),
          head: side === 'head' ? inventory : complete(alertProjection(corpus.head)),
        };
        const recordingInput = {
          base: side === 'base' ? inventory : complete(recordingProjection(corpus.base)),
          head: side === 'head' ? inventory : complete(recordingProjection(corpus.head)),
        };
        expect(comparePrometheusAlertLoss(alertInput)).toMatchObject({
          status: 'incomplete',
          disappeared: [],
        });
        expect(comparePrometheusRecordingRuleLoss(recordingInput)).toMatchObject({
          status: 'incomplete',
          removed: [],
        });
      }
    }
  });
});
