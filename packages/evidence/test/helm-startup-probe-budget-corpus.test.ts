import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  compareHelmProbeTimingBudgets,
  type HelmProbeTimingDiagnostic,
  type HelmProbeTimingObservation,
  type HelmProbeTimingReductionFinding,
} from '../src/helm-probe-timing-budget.js';

interface CorpusCase {
  id: string;
  outcome: 'seeded' | 'clean' | 'unavailable';
  input: Parameters<typeof compareHelmProbeTimingBudgets>[0];
  expected: {
    observations: HelmProbeTimingObservation[];
    findings: HelmProbeTimingReductionFinding[];
    diagnostics: HelmProbeTimingDiagnostic[];
  };
}

const fixture = new URL(
  '../../../fixtures/evaluation/helm-startup-probe-budget-corpus-v1/corpus.json',
  import.meta.url,
);
const corpus = JSON.parse(readFileSync(fixture, 'utf8')) as {
  version: number;
  cases: CorpusCase[];
};
const replay = corpus.cases.map((item) => ({
  ...item,
  actual: compareHelmProbeTimingBudgets(item.input),
}));

function matchOneToOne<T>(actual: readonly T[], expected: readonly T[]) {
  const misses = [...expected];
  const extras: T[] = [];
  for (const observation of actual) {
    const index = misses.findIndex((label) => isDeepStrictEqual(observation, label));
    if (index === -1) extras.push(observation);
    else misses.splice(index, 1);
  }
  return { extras, misses };
}

function score<T>(actual: readonly T[], expected: readonly T[]) {
  const { extras, misses } = matchOneToOne(actual, expected);
  const truePositives = actual.length - extras.length;
  return {
    truePositives,
    falsePositives: extras.length,
    falseNegatives: misses.length,
    precision: actual.length ? truePositives / actual.length : null,
    recall: expected.length ? truePositives / expected.length : null,
  };
}

const measured = replay.filter(({ outcome }) => outcome !== 'unavailable');
const findings = (side: 'expected' | 'actual') =>
  measured.flatMap((item) => item[side].findings.map((finding) => ({ id: item.id, ...finding })));
const reductions = (side: 'expected' | 'actual') =>
  measured.flatMap((item) =>
    item[side].observations
      .filter(({ comparison }) => comparison === 'reduced')
      .map((row) => ({ id: item.id, ...row })),
  );

describe('Helm startup probe budget corpus v1', () => {
  it('pins the seeded, clean and unavailable cases', () => {
    expect(corpus.version).toBe(1);
    expect(replay.map(({ id, outcome }) => [id, outcome])).toEqual([
      ['threshold-exchange', 'seeded'],
      ['shorter-period', 'seeded'],
      ['compensated-period', 'clean'],
      ['readiness-only', 'clean'],
      ['probe-removed', 'unavailable'],
      ['unresolved-defaults', 'unavailable'],
      ['malformed-fields', 'unavailable'],
      ['incomplete-render', 'unavailable'],
    ]);
  });

  it.each(replay)(
    'matches both timing records and every finding for $id',
    ({ actual, expected, outcome }) => {
      expect(actual.evidenceCeiling).toBe('static_tool');
      expect(actual.diagnostics).toStrictEqual(expected.diagnostics);
      expect(matchOneToOne(actual.observations, expected.observations)).toEqual({
        extras: [],
        misses: [],
      });
      expect(matchOneToOne(actual.findings, expected.findings)).toEqual({ extras: [], misses: [] });
      expect(actual.findings).toHaveLength(outcome === 'seeded' ? 1 : 0);
      for (const { before, after, allowanceDeltaSeconds } of actual.observations) {
        const resolved = before.status === 'resolved' && after.status === 'resolved';
        expect(resolved).toBe(outcome !== 'unavailable');
        if (resolved) {
          const oldSeconds = BigInt(before.failureThreshold!) * BigInt(before.periodSeconds!);
          const newSeconds = BigInt(after.failureThreshold!) * BigInt(after.periodSeconds!);
          expect(before.allowanceSeconds).toBe(oldSeconds.toString());
          expect(after.allowanceSeconds).toBe(newSeconds.toString());
          expect(allowanceDeltaSeconds).toBe((newSeconds - oldSeconds).toString());
        } else {
          expect(allowanceDeltaSeconds).toBeUndefined();
        }
      }
    },
  );

  it('preserves the workload total while only api loses startup time', () => {
    const { actual } = replay.find(({ id }) => id === 'threshold-exchange')!;
    const total = (side: 'before' | 'after') =>
      actual.observations.reduce((sum, row) => sum + BigInt(row[side].allowanceSeconds!), 0n);
    expect([total('before'), total('after')]).toEqual([90n, 90n]);
    expect(actual.findings.map(({ container }) => container)).toEqual(['api']);
  });

  it('compares the shorter period and its correction against the same starting point', () => {
    const exchange = replay.find(({ id }) => id === 'threshold-exchange')!;
    const shorter = replay.find(({ id }) => id === 'shorter-period')!;
    const corrected = replay.find(({ id }) => id === 'compensated-period')!;
    expect(shorter.input.before).toStrictEqual(exchange.input.after);
    expect(corrected.input.before).toStrictEqual(shorter.input.before);
    const sidecar = (item: CorpusCase) =>
      item.input.after.templates[0]!.documents[0]!.workload.containers.find(
        ({ name }) => name === 'sidecar',
      )!.startupProbe;
    expect([sidecar(exchange), sidecar(shorter), sidecar(corrected)]).toEqual([
      { failureThreshold: 7, periodSeconds: 10 },
      { failureThreshold: 7, periodSeconds: 5 },
      { failureThreshold: 14, periodSeconds: 5 },
    ]);
  });

  it('changes only readiness timing in the readiness control', () => {
    const { before, after } = replay.find(({ id }) => id === 'readiness-only')!.input;
    const api = before.templates[0]!.documents[0]!.workload.containers[0]!;
    expect(api.readinessProbe).toEqual({ failureThreshold: 6, periodSeconds: 10 });
    expect(after.templates[0]!.documents[0]!.workload.containers).toStrictEqual([
      { ...api, readinessProbe: { failureThreshold: 1, periodSeconds: 1 } },
    ]);
  });

  it('scores reductions separately from unavailable timing pairs and renders', () => {
    const unavailable = replay.filter(({ outcome }) => outcome === 'unavailable');
    const metrics = score(reductions('actual'), reductions('expected'));
    expect(score(findings('actual'), findings('expected'))).toEqual(metrics);
    const counts = {
      measuredPairs: measured.flatMap(({ actual }) => actual.observations).length,
      unavailablePairs: unavailable.flatMap(({ actual }) => actual.observations).length,
      unavailableRenders: unavailable.flatMap(({ actual }) => actual.diagnostics).length,
      ...metrics,
    };
    console.info('Helm startup probe budget corpus v1', counts);
    expect(counts).toEqual({
      measuredPairs: 7,
      unavailablePairs: 5,
      unavailableRenders: 1,
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
      precision: 1,
      recall: 1,
    });
  });

  it('detects mislabelled timing factors even when their product is unchanged', () => {
    const mislabelled = reductions('expected').map((label) =>
      label.id === 'threshold-exchange'
        ? { ...label, before: { ...label.before, failureThreshold: 10, periodSeconds: 7 } }
        : label,
    );
    expect(score(reductions('actual'), mislabelled)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('counts a reduction attributed to the wrong sibling as one extra and one miss', () => {
    const mislabelled = findings('expected').map((label) =>
      label.id === 'threshold-exchange' ? { ...label, container: 'sidecar' } : label,
    );
    expect(score(findings('actual'), mislabelled)).toEqual({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 1,
      precision: 0.5,
      recall: 0.5,
    });
  });

  it('consumes a matching label only once', () => {
    const actual = findings('actual');
    const expected = findings('expected');
    expect(score([...actual, actual[0]!], expected)).toEqual({
      truePositives: 2,
      falsePositives: 1,
      falseNegatives: 0,
      precision: 2 / 3,
      recall: 1,
    });
  });
});
