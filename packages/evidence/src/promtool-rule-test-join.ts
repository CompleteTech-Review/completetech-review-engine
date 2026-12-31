import {
  comparePromtoolAlertTestCoverage,
  type ChangedPrometheusAlerts,
  type PromtoolAlertTestObservations,
} from './promtool-alert-test-coverage.js';
import {
  projectPromtoolRuleEvidence,
  type PromtoolRuleEvidenceInput,
} from './promtool-rule-evidence.js';

/** Offline join of rule-file validation and changed-alert test evidence. */
export const PROMTOOL_RULE_TEST_JOIN_VERSION = '1.0.0';

const MAX_JOIN_WORK = 1_000_000;

export interface PromtoolRuleTestJoinInput {
  readonly ruleEvidence: PromtoolRuleEvidenceInput;
  readonly changed: ChangedPrometheusAlerts;
  readonly observations: PromtoolAlertTestObservations;
}

export interface PromtoolRuleTestJoinAlert {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly diagnosticFile: string;
  readonly ruleFileChecked: boolean;
  readonly ruleFileStatus:
    'checked' | 'missing-output' | 'conflict' | 'not-run' | 'not-in-inventory';
  readonly passingFiring: readonly string[];
  readonly passingNoAlert: readonly string[];
  readonly failed: readonly string[];
  readonly labelMismatches: readonly string[];
  readonly testStatus:
    'covered' | 'negative_only' | 'failed' | 'label_mismatch' | 'untested' | 'unavailable';
}

export type PromtoolRuleTestJoinResult = {
  readonly validatorVersion: typeof PROMTOOL_RULE_TEST_JOIN_VERSION;
  readonly revision: string;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'complete' | 'incomplete' | 'unavailable' | 'revision-mismatch';
  /** File diagnostics live here once; each alert row points to its file by path. */
  readonly ruleFiles: ReturnType<typeof projectPromtoolRuleEvidence>['files'];
  readonly alerts: readonly PromtoolRuleTestJoinAlert[];
};

const invalid = (): never => {
  throw new Error('invalid promtool rule test join input');
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/** Joins normalized same-revision evidence without running promtool or copying diagnostics per alert. */
export function joinPromtoolRuleTestEvidence(
  input: PromtoolRuleTestJoinInput,
): PromtoolRuleTestJoinResult {
  if (!isRecord(input) || !isRecord(input.ruleEvidence) || !isRecord(input.changed))
    return invalid();
  const ruleInput = input.ruleEvidence;
  const ruleEvidence = projectPromtoolRuleEvidence(ruleInput);

  if (input.changed.status === 'unavailable') {
    comparePromtoolAlertTestCoverage({
      changed: input.changed,
      observations: input.observations,
    });
    return {
      validatorVersion: PROMTOOL_RULE_TEST_JOIN_VERSION,
      revision: ruleEvidence.headSha,
      evidenceCeiling: 'static_tool',
      status: 'unavailable',
      ruleFiles: ruleEvidence.files,
      alerts: [],
    };
  }
  if (
    input.changed.status !== 'complete' ||
    !Array.isArray(input.changed.rules) ||
    input.changed.rules.length > 10_000
  )
    return invalid();

  const observationCount =
    input.observations.status === 'available' && Array.isArray(input.observations.cases)
      ? input.observations.cases.length
      : 0;
  if (input.changed.rules.length * observationCount > MAX_JOIN_WORK) return invalid();

  const revisionMismatch =
    ruleEvidence.headSha !== input.changed.revision ||
    (input.observations.status === 'available' &&
      input.observations.revision !== input.changed.revision);
  const observations = revisionMismatch ? { status: 'unavailable' as const } : input.observations;
  const coverage = comparePromtoolAlertTestCoverage({
    changed: input.changed,
    observations,
  });
  const fileByPath = new Map(ruleEvidence.files.map((file) => [file.path, file]));
  const alerts: PromtoolRuleTestJoinAlert[] = coverage.alerts.map((alert) => {
    const file = fileByPath.get(alert.file);
    const testStatus: PromtoolRuleTestJoinAlert['testStatus'] =
      alert.status === 'missing'
        ? 'untested'
        : (alert.status as PromtoolRuleTestJoinAlert['testStatus']);
    return {
      file: alert.file,
      group: alert.group,
      alert: alert.alert,
      diagnosticFile: alert.file,
      ruleFileChecked: file?.status === 'checked',
      ruleFileStatus: file?.status ?? 'not-in-inventory',
      passingFiring: alert.passingFiring,
      passingNoAlert: alert.passingNoAlert,
      failed: alert.failed,
      labelMismatches: alert.labelMismatches,
      testStatus,
    };
  });
  const status = revisionMismatch
    ? 'revision-mismatch'
    : coverage.status === 'unavailable'
      ? 'unavailable'
      : ruleEvidence.status === 'complete' &&
          coverage.alerts.every((alert) => alert.status !== 'unavailable')
        ? 'complete'
        : 'incomplete';

  return {
    validatorVersion: PROMTOOL_RULE_TEST_JOIN_VERSION,
    revision: ruleEvidence.headSha,
    evidenceCeiling: 'static_tool',
    status,
    ruleFiles: ruleEvidence.files,
    alerts,
  };
}
