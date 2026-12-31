import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { joinPromtoolRuleTestEvidence } from '../src/promtool-rule-test-join.js';

type CorpusCase = {
  id: string;
  revision: string;
  rules: { file: string; group: string; alert: string; labels: Record<string, string> }[];
  ruleFiles: string[];
  ruleResults: { path: string; diagnostics: { rule: string; message: string }[] }[];
  testRevision: string;
  testFiles: string[];
  observations: {
    id: string;
    file: string;
    group: string;
    alert: string;
    outcome: 'passed' | 'failed';
    expectation: 'firing' | 'no_alert';
    expectedLabels?: Record<string, string>;
  }[];
  expected: {
    status: string;
    ruleFiles: { path: string; status: string }[];
    alerts: {
      file: string;
      group: string;
      alert: string;
      ruleFileStatus: string;
      testStatus: string;
      passingFiring?: readonly string[];
      passingNoAlert?: readonly string[];
      labelMismatches?: readonly string[];
    }[];
  };
};

const corpus = JSON.parse(
  readFileSync(
    new URL(
      '../../../fixtures/evaluation/rule-validation-test-corpus-v1/corpus.json',
      import.meta.url,
    ),
    'utf8',
  ),
) as { cases: CorpusCase[] };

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

function replay(item: CorpusCase) {
  const result = joinPromtoolRuleTestEvidence({
    ruleEvidence: {
      headSha: item.revision,
      inventory: { headSha: item.revision, complete: true, paths: item.ruleFiles },
      invocation: {
        headSha: item.revision,
        status: 'executed',
        toolVersion: '2.54.0',
        files: item.ruleResults,
      },
    },
    changed: { status: 'complete', revision: item.revision, rules: item.rules },
    observations: {
      status: 'available',
      revision: item.testRevision,
      ruleFiles: item.testFiles,
      cases: item.observations,
    },
  });
  return {
    status: result.status,
    ruleFiles: result.ruleFiles.map(({ path, status }) => ({ path, status })),
    alerts: result.alerts.map(
      ({
        file,
        group,
        alert,
        ruleFileStatus,
        testStatus,
        passingFiring,
        passingNoAlert,
        labelMismatches,
      }) => ({
        file,
        group,
        alert,
        ruleFileStatus,
        testStatus,
        ...(passingFiring.length ? { passingFiring } : {}),
        ...(passingNoAlert.length ? { passingNoAlert } : {}),
        ...(labelMismatches.length ? { labelMismatches } : {}),
      }),
    ),
    evidenceCeiling: result.evidenceCeiling,
  };
}

describe('rule validation and alert test evaluation corpus', () => {
  it('replays independently labeled file and per-alert statuses', () => {
    for (const item of corpus.cases) {
      const actual = replay(item);
      expect(actual.status, item.id).toBe(item.expected.status);
      expect(actual.ruleFiles, item.id).toEqual(item.expected.ruleFiles);
      expect(actual.alerts, item.id).toEqual(item.expected.alerts);
      expect(actual.evidenceCeiling, item.id).toBe('static_tool');
    }
  });

  it('measures exact file attribution and alert coverage on comparable cases', () => {
    const comparable = corpus.cases.filter((item) => item.expected.status !== 'revision-mismatch');
    const expectedFiles = comparable.flatMap((item) => item.expected.ruleFiles);
    const actualFiles = comparable.flatMap((item) => replay(item).ruleFiles);
    const expectedAlerts = comparable.flatMap((item) => item.expected.alerts);
    const actualAlerts = comparable.flatMap((item) => replay(item).alerts);

    expect(score(expectedFiles, actualFiles)).toEqual({
      truePositives: 5,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(score(expectedAlerts, actualAlerts)).toEqual({
      truePositives: 6,
      falsePositives: 0,
      misses: 0,
      precision: 1,
      recall: 1,
    });
    expect(
      corpus.cases.filter((item) => item.expected.status === 'revision-mismatch'),
    ).toHaveLength(1);

    const wrongLabel = expectedAlerts.map((alert) =>
      alert.testStatus === 'label_mismatch' ? { ...alert, testStatus: 'covered' } : alert,
    );
    expect(score(wrongLabel, actualAlerts)).toMatchObject({
      truePositives: 5,
      falsePositives: 1,
      misses: 1,
      precision: 5 / 6,
      recall: 5 / 6,
    });
  });

  it('keeps same-name mismatched observations unattributed and unavailable revisions separate', () => {
    const wrongGroup = corpus.cases.find(
      (item) => item.id === 'same-name-wrong-group-does-not-cover',
    );
    const otherRevision = corpus.cases.find((item) => item.id === 'different-test-revision');
    expect(wrongGroup && replay(wrongGroup).alerts[0]).toMatchObject({ testStatus: 'untested' });
    expect(otherRevision && replay(otherRevision)).toMatchObject({
      status: 'revision-mismatch',
      alerts: [{ testStatus: 'unavailable' }],
    });
  });
});
