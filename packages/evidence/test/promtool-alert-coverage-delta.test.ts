import { describe, expect, it } from 'vitest';
import {
  comparePromtoolAlertCoverageDelta,
  PROMTOOL_ALERT_COVERAGE_DELTA_VERSION,
  type PromtoolAlertCorrespondence,
} from '../src/promtool-alert-coverage-delta.js';
import {
  joinPromtoolRuleTestEvidence,
  type PromtoolRuleTestJoinResult,
} from '../src/promtool-rule-test-join.js';

const beforeSha = 'a'.repeat(40);
const afterSha = 'b'.repeat(40);
const otherSha = 'c'.repeat(40);

interface FixtureAlert {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly labels?: Readonly<Record<string, string>>;
}

interface FixtureCase {
  readonly id: string;
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly outcome: 'passed' | 'failed';
  readonly expectation: 'firing' | 'no_alert';
  readonly expectedLabels?: Readonly<Record<string, string>>;
}

function buildJoin(options: {
  readonly revision: string;
  readonly ruleFiles: readonly string[];
  readonly alerts: readonly FixtureAlert[];
  readonly cases: readonly FixtureCase[];
  readonly invocationStatus?: 'executed' | 'skipped' | 'failed';
  readonly inventoryComplete?: boolean;
  readonly omitOutputFor?: readonly string[];
  readonly observationsStatus?: 'available' | 'unavailable';
  readonly observationsRevision?: string;
  readonly changedStatus?: 'complete' | 'unavailable';
  readonly ruleEvidenceRevision?: string;
}): PromtoolRuleTestJoinResult {
  const ruleSha = options.ruleEvidenceRevision ?? options.revision;
  const invocationStatus = options.invocationStatus ?? 'executed';
  const omitted = new Set(options.omitOutputFor ?? []);
  const ruleEvidence = {
    headSha: ruleSha,
    inventory: {
      headSha: ruleSha,
      complete: options.inventoryComplete ?? true,
      paths: options.ruleFiles,
    },
    invocation: {
      headSha: ruleSha,
      status: invocationStatus,
      ...(invocationStatus === 'executed' ? { toolVersion: '2.54.0' } : {}),
      files:
        invocationStatus === 'executed'
          ? options.ruleFiles
              .filter((path) => !omitted.has(path))
              .map((path) => ({ path, diagnostics: [] }))
          : [],
    },
  };
  const changed =
    options.changedStatus === 'unavailable'
      ? { status: 'unavailable' as const }
      : {
          status: 'complete' as const,
          revision: options.revision,
          rules: options.alerts.map((alert) => ({
            file: alert.file,
            group: alert.group,
            alert: alert.alert,
            labels: alert.labels ?? { severity: 'page' },
          })),
        };
  const observations =
    options.observationsStatus === 'unavailable'
      ? { status: 'unavailable' as const }
      : {
          status: 'available' as const,
          revision: options.observationsRevision ?? options.revision,
          ruleFiles: options.ruleFiles,
          cases: options.cases,
        };
  return joinPromtoolRuleTestEvidence({ ruleEvidence, changed, observations });
}

describe('comparePromtoolAlertCoverageDelta', () => {
  it('detects positive coverage lost to negative-only cases while the rule file stays checked', () => {
    const before = buildJoin({
      revision: beforeSha,
      ruleFiles: ['rules/api.yml'],
      alerts: [{ file: 'rules/api.yml', group: 'api', alert: 'HighLatency' }],
      cases: [
        {
          id: 'api-fires-v1',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HighLatency',
          outcome: 'passed',
          expectation: 'firing',
          expectedLabels: { severity: 'page' },
        },
        {
          id: 'api-quiet-v1',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HighLatency',
          outcome: 'passed',
          expectation: 'no_alert',
        },
      ],
    });
    const after = buildJoin({
      revision: afterSha,
      ruleFiles: ['rules/api.yml'],
      alerts: [{ file: 'rules/api.yml', group: 'api', alert: 'HighLatency' }],
      cases: [
        {
          id: 'api-quiet-v2',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'HighLatency',
          outcome: 'passed',
          expectation: 'no_alert',
        },
      ],
    });
    const correspondence: readonly PromtoolAlertCorrespondence[] = [
      {
        prior: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
        current: { file: 'rules/api.yml', group: 'api', alert: 'HighLatency' },
      },
    ];

    const result = comparePromtoolAlertCoverageDelta({ before, after, correspondence });

    expect(result.validatorVersion).toBe(PROMTOOL_ALERT_COVERAGE_DELTA_VERSION);
    expect(result.evidenceCeiling).toBe('static_tool');
    expect(result.beforeRevision).toBe(beforeSha);
    expect(result.afterRevision).toBe(afterSha);
    expect(result.status).toBe('complete');
    expect(result.summary).toMatchObject({
      total: 1,
      lostPositiveCoverage: 1,
      lostToNegativeOnly: 1,
      lostToFailure: 0,
      lostToLabelMismatch: 0,
      lostToUntested: 0,
      uncheckedRuleFile: 0,
      unavailable: 0,
      positiveRetained: 0,
      positiveGained: 0,
      noPositiveBeforeOrAfter: 0,
    });
    expect(result.alerts[0]).toMatchObject({
      classification: 'lost-to-negative-only',
      lostPositiveCoverage: true,
      currentRuleFileChecked: true,
      currentRuleFileStatus: 'checked',
      priorTestStatus: 'covered',
      currentTestStatus: 'negative_only',
      priorTests: {
        passingFiring: ['api-fires-v1'],
        passingNoAlert: ['api-quiet-v1'],
        failed: [],
        labelMismatches: [],
      },
      currentTests: {
        passingFiring: [],
        passingNoAlert: ['api-quiet-v2'],
        failed: [],
        labelMismatches: [],
      },
      moved: false,
      renamed: false,
    });
    expect(result.unmatchedPrior).toEqual([]);
    expect(result.unmatchedCurrent).toEqual([]);
  });

  it('distinguishes failures, label mismatches, untested alerts, and unchecked files', () => {
    const sharedAlerts: FixtureAlert[] = [
      { file: 'rules/neg.yml', group: 'g', alert: 'Neg' },
      { file: 'rules/fail.yml', group: 'g', alert: 'Fail' },
      { file: 'rules/label.yml', group: 'g', alert: 'Label' },
      { file: 'rules/untested.yml', group: 'g', alert: 'Untested' },
      { file: 'rules/unchecked.yml', group: 'g', alert: 'Unchecked' },
    ];
    const before = buildJoin({
      revision: beforeSha,
      ruleFiles: sharedAlerts.map((a) => a.file),
      alerts: sharedAlerts,
      cases: sharedAlerts.map((a) => ({
        id: `${a.alert.toLowerCase()}-before`,
        file: a.file,
        group: a.group,
        alert: a.alert,
        outcome: 'passed' as const,
        expectation: 'firing' as const,
        expectedLabels: { severity: 'page' },
      })),
    });
    const after = buildJoin({
      revision: afterSha,
      ruleFiles: sharedAlerts.map((a) => a.file),
      alerts: sharedAlerts,
      omitOutputFor: ['rules/unchecked.yml'],
      cases: [
        {
          id: 'neg-after',
          file: 'rules/neg.yml',
          group: 'g',
          alert: 'Neg',
          outcome: 'passed',
          expectation: 'no_alert',
        },
        {
          id: 'fail-after',
          file: 'rules/fail.yml',
          group: 'g',
          alert: 'Fail',
          outcome: 'failed',
          expectation: 'firing',
          expectedLabels: { severity: 'page' },
        },
        {
          id: 'label-after',
          file: 'rules/label.yml',
          group: 'g',
          alert: 'Label',
          outcome: 'passed',
          expectation: 'firing',
          expectedLabels: { severity: 'ticket' },
        },
        {
          id: 'unchecked-after',
          file: 'rules/unchecked.yml',
          group: 'g',
          alert: 'Unchecked',
          outcome: 'passed',
          expectation: 'no_alert',
        },
      ],
    });
    const correspondence = sharedAlerts.map((a) => ({
      prior: { file: a.file, group: a.group, alert: a.alert },
      current: { file: a.file, group: a.group, alert: a.alert },
    }));

    const result = comparePromtoolAlertCoverageDelta({ before, after, correspondence });

    expect(result.status).toBe('incomplete');
    const byAlert = new Map(result.alerts.map((row) => [row.current.alert, row]));
    expect(byAlert.get('Neg')).toMatchObject({
      classification: 'lost-to-negative-only',
      lostPositiveCoverage: true,
      currentRuleFileChecked: true,
      currentTests: { passingNoAlert: ['neg-after'] },
    });
    expect(byAlert.get('Fail')).toMatchObject({
      classification: 'lost-to-failure',
      lostPositiveCoverage: true,
      currentRuleFileChecked: true,
      currentTests: { failed: ['fail-after'] },
    });
    expect(byAlert.get('Label')).toMatchObject({
      classification: 'lost-to-label-mismatch',
      lostPositiveCoverage: true,
      currentRuleFileChecked: true,
      currentTests: { labelMismatches: ['label-after'] },
    });
    expect(byAlert.get('Untested')).toMatchObject({
      classification: 'lost-to-untested',
      lostPositiveCoverage: true,
      currentRuleFileChecked: true,
      currentTests: { passingFiring: [], passingNoAlert: [], failed: [], labelMismatches: [] },
    });
    expect(byAlert.get('Unchecked')).toMatchObject({
      classification: 'unchecked-rule-file',
      lostPositiveCoverage: false,
      currentRuleFileChecked: false,
      currentRuleFileStatus: 'missing-output',
      currentTestStatus: 'negative_only',
      currentTests: { passingNoAlert: ['unchecked-after'] },
    });
    expect(result.summary).toMatchObject({
      total: 5,
      lostPositiveCoverage: 4,
      lostToNegativeOnly: 1,
      lostToFailure: 1,
      lostToLabelMismatch: 1,
      lostToUntested: 1,
      uncheckedRuleFile: 1,
    });
  });

  it('keeps two groups sharing an alert name distinct with explicit correspondence', () => {
    const before = buildJoin({
      revision: beforeSha,
      ruleFiles: ['rules/shared.yml'],
      alerts: [
        { file: 'rules/shared.yml', group: 'api', alert: 'Latency' },
        { file: 'rules/shared.yml', group: 'worker', alert: 'Latency' },
      ],
      cases: [
        {
          id: 'api-pos-1',
          file: 'rules/shared.yml',
          group: 'api',
          alert: 'Latency',
          outcome: 'passed',
          expectation: 'firing',
          expectedLabels: { severity: 'page' },
        },
        {
          id: 'worker-pos-1',
          file: 'rules/shared.yml',
          group: 'worker',
          alert: 'Latency',
          outcome: 'passed',
          expectation: 'firing',
          expectedLabels: { severity: 'page' },
        },
      ],
    });
    const after = buildJoin({
      revision: afterSha,
      ruleFiles: ['rules/shared.yml'],
      alerts: [
        { file: 'rules/shared.yml', group: 'api', alert: 'Latency' },
        { file: 'rules/shared.yml', group: 'worker', alert: 'Latency' },
      ],
      cases: [
        {
          id: 'api-pos-2',
          file: 'rules/shared.yml',
          group: 'api',
          alert: 'Latency',
          outcome: 'passed',
          expectation: 'firing',
          expectedLabels: { severity: 'page' },
        },
        {
          id: 'worker-neg-2',
          file: 'rules/shared.yml',
          group: 'worker',
          alert: 'Latency',
          outcome: 'passed',
          expectation: 'no_alert',
        },
      ],
    });

    const result = comparePromtoolAlertCoverageDelta({
      before,
      after,
      correspondence: [
        {
          prior: { file: 'rules/shared.yml', group: 'api', alert: 'Latency' },
          current: { file: 'rules/shared.yml', group: 'api', alert: 'Latency' },
        },
        {
          prior: { file: 'rules/shared.yml', group: 'worker', alert: 'Latency' },
          current: { file: 'rules/shared.yml', group: 'worker', alert: 'Latency' },
        },
      ],
    });

    expect(result.alerts).toHaveLength(2);
    expect(result.alerts[0]).toMatchObject({
      prior: { group: 'api', alert: 'Latency' },
      current: { group: 'api', alert: 'Latency' },
      classification: 'positive-retained',
      lostPositiveCoverage: false,
      priorTests: { passingFiring: ['api-pos-1'] },
      currentTests: { passingFiring: ['api-pos-2'] },
    });
    expect(result.alerts[1]).toMatchObject({
      prior: { group: 'worker', alert: 'Latency' },
      current: { group: 'worker', alert: 'Latency' },
      classification: 'lost-to-negative-only',
      lostPositiveCoverage: true,
      priorTests: { passingFiring: ['worker-pos-1'] },
      currentTests: { passingNoAlert: ['worker-neg-2'] },
    });
  });

  it('tracks moved files with declared correspondence and does not match undeclared moves', () => {
    const before = buildJoin({
      revision: beforeSha,
      ruleFiles: ['rules/old.yml'],
      alerts: [{ file: 'rules/old.yml', group: 'ops', alert: 'DiskFull' }],
      cases: [
        {
          id: 'disk-before',
          file: 'rules/old.yml',
          group: 'ops',
          alert: 'DiskFull',
          outcome: 'passed',
          expectation: 'firing',
          expectedLabels: { severity: 'page' },
        },
      ],
    });
    const after = buildJoin({
      revision: afterSha,
      ruleFiles: ['rules/new.yml'],
      alerts: [{ file: 'rules/new.yml', group: 'ops', alert: 'DiskFull' }],
      cases: [
        {
          id: 'disk-after-neg',
          file: 'rules/new.yml',
          group: 'ops',
          alert: 'DiskFull',
          outcome: 'passed',
          expectation: 'no_alert',
        },
      ],
    });

    const declared = comparePromtoolAlertCoverageDelta({
      before,
      after,
      correspondence: [
        {
          prior: { file: 'rules/old.yml', group: 'ops', alert: 'DiskFull' },
          current: { file: 'rules/new.yml', group: 'ops', alert: 'DiskFull' },
        },
      ],
    });
    expect(declared.alerts[0]).toMatchObject({
      classification: 'lost-to-negative-only',
      lostPositiveCoverage: true,
      moved: true,
      renamed: false,
      priorTests: { passingFiring: ['disk-before'] },
      currentTests: { passingNoAlert: ['disk-after-neg'] },
    });

    const undeclared = comparePromtoolAlertCoverageDelta({
      before,
      after,
      correspondence: [],
    });
    expect(undeclared.alerts).toEqual([]);
    expect(undeclared.summary.lostPositiveCoverage).toBe(0);
    expect(undeclared.unmatchedPrior).toEqual([
      { file: 'rules/old.yml', group: 'ops', alert: 'DiskFull' },
    ]);
    expect(undeclared.unmatchedCurrent).toEqual([
      { file: 'rules/new.yml', group: 'ops', alert: 'DiskFull' },
    ]);
  });

  it('treats retained positive tests with renamed IDs as positive-retained', () => {
    const before = buildJoin({
      revision: beforeSha,
      ruleFiles: ['rules/api.yml'],
      alerts: [{ file: 'rules/api.yml', group: 'api', alert: 'ErrorRate' }],
      cases: [
        {
          id: 'error-rate-old-id',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'ErrorRate',
          outcome: 'passed',
          expectation: 'firing',
          expectedLabels: { severity: 'page' },
        },
      ],
    });
    const after = buildJoin({
      revision: afterSha,
      ruleFiles: ['rules/api.yml'],
      alerts: [{ file: 'rules/api.yml', group: 'api', alert: 'ErrorRate' }],
      cases: [
        {
          id: 'error-rate-new-id',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'ErrorRate',
          outcome: 'passed',
          expectation: 'firing',
          expectedLabels: { severity: 'page' },
        },
      ],
    });

    const result = comparePromtoolAlertCoverageDelta({
      before,
      after,
      correspondence: [
        {
          prior: { file: 'rules/api.yml', group: 'api', alert: 'ErrorRate' },
          current: { file: 'rules/api.yml', group: 'api', alert: 'ErrorRate' },
        },
      ],
    });

    expect(result.summary.lostPositiveCoverage).toBe(0);
    expect(result.summary.positiveRetained).toBe(1);
    expect(result.alerts[0]).toMatchObject({
      classification: 'positive-retained',
      lostPositiveCoverage: false,
      positiveTestIdsChanged: true,
      priorTests: { passingFiring: ['error-rate-old-id'] },
      currentTests: { passingFiring: ['error-rate-new-id'] },
    });
  });

  it('never counts unavailable runs or mismatched revisions as coverage loss', () => {
    const before = buildJoin({
      revision: beforeSha,
      ruleFiles: ['rules/api.yml'],
      alerts: [{ file: 'rules/api.yml', group: 'api', alert: 'Latency' }],
      cases: [
        {
          id: 'before-pos',
          file: 'rules/api.yml',
          group: 'api',
          alert: 'Latency',
          outcome: 'passed',
          expectation: 'firing',
          expectedLabels: { severity: 'page' },
        },
      ],
    });
    const unavailableAfter = buildJoin({
      revision: afterSha,
      ruleFiles: ['rules/api.yml'],
      alerts: [{ file: 'rules/api.yml', group: 'api', alert: 'Latency' }],
      cases: [],
      observationsStatus: 'unavailable',
    });
    const changedUnavailableAfter = buildJoin({
      revision: afterSha,
      ruleFiles: ['rules/api.yml'],
      alerts: [],
      cases: [],
      changedStatus: 'unavailable',
    });
    const mismatchedAfter = buildJoin({
      revision: afterSha,
      ruleFiles: ['rules/api.yml'],
      alerts: [{ file: 'rules/api.yml', group: 'api', alert: 'Latency' }],
      cases: [],
      observationsRevision: otherSha,
    });
    const correspondence: readonly PromtoolAlertCorrespondence[] = [
      {
        prior: { file: 'rules/api.yml', group: 'api', alert: 'Latency' },
        current: { file: 'rules/api.yml', group: 'api', alert: 'Latency' },
      },
    ];

    const fromUnavailableObs = comparePromtoolAlertCoverageDelta({
      before,
      after: unavailableAfter,
      correspondence,
    });
    expect(fromUnavailableObs.status).toBe('unavailable');
    expect(fromUnavailableObs.summary).toMatchObject({
      total: 1,
      lostPositiveCoverage: 0,
      unavailable: 1,
    });
    expect(fromUnavailableObs.alerts[0]).toMatchObject({
      classification: 'unavailable',
      lostPositiveCoverage: false,
    });

    const fromUnavailableChanged = comparePromtoolAlertCoverageDelta({
      before,
      after: changedUnavailableAfter,
      correspondence,
    });
    expect(fromUnavailableChanged.status).toBe('unavailable');
    expect(fromUnavailableChanged.summary).toMatchObject({
      total: 1,
      lostPositiveCoverage: 0,
      unavailable: 1,
    });
    expect(fromUnavailableChanged.alerts[0]).toMatchObject({
      classification: 'unavailable',
      lostPositiveCoverage: false,
      currentTests: null,
    });

    const fromMismatch = comparePromtoolAlertCoverageDelta({
      before,
      after: mismatchedAfter,
      correspondence,
    });
    expect(fromMismatch.status).toBe('revision-mismatch');
    expect(fromMismatch.summary).toMatchObject({
      total: 1,
      lostPositiveCoverage: 0,
      unavailable: 1,
    });
    expect(fromMismatch.alerts[0]).toMatchObject({
      classification: 'unavailable',
      lostPositiveCoverage: false,
    });
  });

  it('rejects duplicate correspondence entries and malformed inputs', () => {
    const before = buildJoin({
      revision: beforeSha,
      ruleFiles: ['rules/api.yml'],
      alerts: [
        { file: 'rules/api.yml', group: 'api', alert: 'A' },
        { file: 'rules/api.yml', group: 'api', alert: 'B' },
      ],
      cases: [],
    });
    const after = buildJoin({
      revision: afterSha,
      ruleFiles: ['rules/api.yml'],
      alerts: [
        { file: 'rules/api.yml', group: 'api', alert: 'A' },
        { file: 'rules/api.yml', group: 'api', alert: 'B' },
      ],
      cases: [],
    });

    expect(() =>
      comparePromtoolAlertCoverageDelta({
        before,
        after,
        correspondence: [
          {
            prior: { file: 'rules/api.yml', group: 'api', alert: 'A' },
            current: { file: 'rules/api.yml', group: 'api', alert: 'A' },
          },
          {
            prior: { file: 'rules/api.yml', group: 'api', alert: 'A' },
            current: { file: 'rules/api.yml', group: 'api', alert: 'B' },
          },
        ],
      }),
    ).toThrow(/invalid promtool alert coverage delta input/);

    expect(() =>
      comparePromtoolAlertCoverageDelta({
        before,
        after,
        correspondence: [
          {
            prior: { file: 'rules/api.yml', group: 'api', alert: 'A' },
            current: { file: 'rules/api.yml', group: 'api', alert: 'A' },
          },
          {
            prior: { file: 'rules/api.yml', group: 'api', alert: 'B' },
            current: { file: 'rules/api.yml', group: 'api', alert: 'A' },
          },
        ],
      }),
    ).toThrow(/invalid promtool alert coverage delta input/);

    expect(() =>
      comparePromtoolAlertCoverageDelta({
        before: { ...before, evidenceCeiling: 'verified' as never },
        after,
        correspondence: [],
      }),
    ).toThrow(/invalid promtool alert coverage delta input/);

    expect(() =>
      comparePromtoolAlertCoverageDelta({
        before,
        after,
        correspondence: [
          {
            prior: { file: '../escape.yml', group: 'api', alert: 'A' },
            current: { file: 'rules/api.yml', group: 'api', alert: 'A' },
          },
        ],
      }),
    ).toThrow(/invalid promtool alert coverage delta input/);
  });
});
