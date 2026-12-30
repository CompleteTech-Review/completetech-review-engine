import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  PROMETHEUS_ALERT_LABELS_VERSION,
  comparePrometheusAlertLabels,
  type PrometheusAlertLabelsDiagnostic,
  type PrometheusAlertLabelsInput,
} from '../src/prometheus-alert-labels.js';
import {
  PROMETHEUS_ALERT_LOSS_VERSION,
  comparePrometheusAlertLoss,
  type PrometheusRuleInventory,
} from '../src/prometheus-alert-loss.js';

type Observation = {
  caseId: string;
  source: 'loss' | 'labels';
  code: string;
  ruleset?: string;
  file?: string;
  group: string;
  alert: string;
  label?: string;
};
type ExpectedObservation = Omit<Observation, 'caseId'>;
type CorpusCase = {
  id: string;
  loss: { base: PrometheusRuleInventory; head: PrometheusRuleInventory };
  labels: PrometheusAlertLabelsInput;
  expected: ExpectedObservation[];
  uncertainty?: boolean;
};
type Corpus = {
  schemaVersion: number;
  corpusId: string;
  lossCheckerVersion: string;
  labelCheckerVersion: string;
  scope: string;
  cases: CorpusCase[];
};
type Score = {
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  precisionDenominator: number;
  recallDenominator: number;
  precision: number | null;
  recall: number | null;
};

const corpusPath = fileURLToPath(
  new URL('./fixtures/evaluation/alert-routing-label-corpus-v1/corpus.json', import.meta.url),
);

function key(observation: Observation): string {
  return JSON.stringify([
    observation.caseId,
    observation.source,
    observation.code,
    observation.ruleset ?? null,
    observation.file ?? null,
    observation.group,
    observation.alert,
    observation.label ?? null,
  ]);
}

function scoreOneToOne(expected: readonly Observation[], actual: readonly Observation[]): Score {
  const remaining = expected.map(key);
  let truePositives = 0;
  for (const observation of actual) {
    const index = remaining.indexOf(key(observation));
    if (index < 0) continue;
    truePositives += 1;
    remaining.splice(index, 1);
  }
  const falsePositives = actual.length - truePositives;
  const falseNegatives = remaining.length;
  const precisionDenominator = truePositives + falsePositives;
  const recallDenominator = truePositives + falseNegatives;
  return {
    truePositives,
    falsePositives,
    falseNegatives,
    precisionDenominator,
    recallDenominator,
    precision: precisionDenominator ? truePositives / precisionDenominator : null,
    recall: recallDenominator ? truePositives / recallDenominator : null,
  };
}

function labelObservation(
  caseId: string,
  diagnostic: PrometheusAlertLabelsDiagnostic,
): Observation | undefined {
  if (diagnostic.code !== 'removed-routing-label' && diagnostic.code !== 'changed-routing-label')
    return undefined;
  return {
    caseId,
    source: 'labels',
    code: diagnostic.code,
    file: diagnostic.file,
    group: diagnostic.group,
    alert: diagnostic.alert,
    label: diagnostic.label,
  };
}

function replay(entry: CorpusCase): {
  lossStatus: string;
  labelStatus: string;
  observations: Observation[];
  diagnosticJson: string;
} {
  const loss = comparePrometheusAlertLoss(entry.loss);
  const labels = comparePrometheusAlertLabels(entry.labels);
  const observations: Observation[] = [
    ...loss.disappeared.map((item) => ({
      caseId: entry.id,
      source: 'loss' as const,
      code: 'disappeared-alert',
      ruleset: item.ruleset,
      group: item.group,
      alert: item.alert,
    })),
    ...labels.diagnostics.flatMap((item) => {
      const observation = labelObservation(entry.id, item);
      return observation ? [observation] : [];
    }),
  ];
  return {
    lossStatus: loss.status,
    labelStatus: labels.status,
    observations,
    diagnosticJson: JSON.stringify({ loss: loss.disappeared, labels: labels.diagnostics }),
  };
}

function loadCorpus(): Corpus {
  const corpus = JSON.parse(readFileSync(corpusPath, 'utf8')) as Corpus;
  expect(corpus.schemaVersion).toBe(1);
  expect(corpus.corpusId).toBe('alert-routing-label-corpus-v1');
  expect(corpus.lossCheckerVersion).toBe(PROMETHEUS_ALERT_LOSS_VERSION);
  expect(corpus.labelCheckerVersion).toBe(PROMETHEUS_ALERT_LABELS_VERSION);
  expect(corpus.scope).toMatch(/static declaration evidence only/i);
  expect(new Set(corpus.cases.map(({ id }) => id)).size).toBe(corpus.cases.length);
  return corpus;
}

describe('Prometheus alert routing and loss corpus v1', () => {
  it('replays independent expected labels and scores complete cases one to one', () => {
    const corpus = loadCorpus();
    const expectedKnown: Observation[] = [];
    const actualKnown: Observation[] = [];
    const unavailableCaseIds: string[] = [];
    const cleanCaseIds: string[] = [];

    for (const entry of corpus.cases) {
      const result = replay(entry);
      const expected = entry.expected.map((observation) => ({ caseId: entry.id, ...observation }));
      if (entry.uncertainty) {
        unavailableCaseIds.push(entry.id);
        expect(result.lossStatus).toBe('incomplete');
        expect(result.labelStatus).toBe('inconclusive');
        expect(result.observations).toEqual([]);
        continue;
      }
      expect(result.lossStatus, `${entry.id}: unexpected loss uncertainty`).toBe('compared');
      expect(result.labelStatus, `${entry.id}: unexpected label uncertainty`).toBe('complete');
      const caseScore = scoreOneToOne(expected, result.observations);
      expect(caseScore.falsePositives, `${entry.id}: unexpected observation`).toBe(0);
      expect(caseScore.falseNegatives, `${entry.id}: missing observation`).toBe(0);
      if (expected.length === 0) cleanCaseIds.push(entry.id);
      expectedKnown.push(...expected);
      actualKnown.push(...result.observations);
      const rawLabelValues = [
        ...entry.labels.before.rules.flatMap(({ labels }) => labels.map(({ value }) => value)),
        ...entry.labels.after.rules.flatMap(({ labels }) => labels.map(({ value }) => value)),
      ];
      for (const value of new Set(rawLabelValues)) {
        expect(result.diagnosticJson).not.toContain(value);
        expect(JSON.stringify(result.observations)).not.toContain(value);
      }
    }

    expect(unavailableCaseIds).toEqual(['unavailable-inventory']);
    expect(cleanCaseIds).toEqual(['annotation-and-order-control', 'repaired-revision']);
    expect(scoreOneToOne(expectedKnown, actualKnown)).toEqual({
      truePositives: 4,
      falsePositives: 0,
      falseNegatives: 0,
      precisionDenominator: 4,
      recallDenominator: 4,
      precision: 1,
      recall: 1,
    });
  });

  it('counts an extra and a miss after an identity perturbation', () => {
    const expected: Observation[] = [
      {
        caseId: 'perturbation',
        source: 'labels',
        code: 'removed-routing-label',
        file: 'rules/api.yml',
        group: 'api',
        alert: 'LatencyHigh',
        label: 'team',
      },
    ];
    const perturbedActual = [{ ...expected[0]!, label: 'severity' }];
    expect(scoreOneToOne(expected, perturbedActual)).toEqual({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
      precisionDenominator: 1,
      recallDenominator: 1,
      precision: 0,
      recall: 0,
    });
  });
});
