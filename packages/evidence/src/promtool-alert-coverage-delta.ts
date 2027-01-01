import {
  PROMTOOL_RULE_TEST_JOIN_VERSION,
  type PromtoolRuleTestJoinAlert,
  type PromtoolRuleTestJoinResult,
} from './promtool-rule-test-join.js';

/** Offline comparison of two joinPromtoolRuleTestEvidence snapshots across revisions. */
export const PROMTOOL_ALERT_COVERAGE_DELTA_VERSION = '1.0.0';

const MAX_CORRESPONDENCES = 10_000;
const MAX_ALERTS = 10_000;
const MAX_RULE_FILES = 10_000;
const MAX_CASE_IDS = 20_000;
const MAX_TEXT = 1_024;
const SHA = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;

const JOIN_STATUSES = new Set(['complete', 'incomplete', 'unavailable', 'revision-mismatch']);
const RULE_FILE_STATUSES = new Set(['checked', 'missing-output', 'conflict', 'not-run']);
const ALERT_RULE_FILE_STATUSES = new Set([
  'checked',
  'missing-output',
  'conflict',
  'not-run',
  'not-in-inventory',
]);
const ALERT_TEST_STATUSES = new Set([
  'covered',
  'negative_only',
  'failed',
  'label_mismatch',
  'untested',
  'unavailable',
]);

export interface PromtoolAlertIdentity {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
}

export interface PromtoolAlertCorrespondence {
  readonly prior: PromtoolAlertIdentity;
  readonly current: PromtoolAlertIdentity;
}

export interface PromtoolAlertCoverageDeltaInput {
  readonly before: PromtoolRuleTestJoinResult;
  readonly after: PromtoolRuleTestJoinResult;
  readonly correspondence: readonly PromtoolAlertCorrespondence[];
}

export interface PromtoolAlertTestIds {
  readonly passingFiring: readonly string[];
  readonly passingNoAlert: readonly string[];
  readonly failed: readonly string[];
  readonly labelMismatches: readonly string[];
}

export type PromtoolAlertCoverageDeltaClassification =
  | 'lost-to-negative-only'
  | 'lost-to-failure'
  | 'lost-to-label-mismatch'
  | 'lost-to-untested'
  | 'unchecked-rule-file'
  | 'unavailable'
  | 'positive-retained'
  | 'positive-gained'
  | 'no-positive-before-or-after';

export interface PromtoolAlertCoverageDeltaRow {
  readonly prior: PromtoolAlertIdentity;
  readonly current: PromtoolAlertIdentity;
  readonly moved: boolean;
  readonly renamed: boolean;
  readonly classification: PromtoolAlertCoverageDeltaClassification;
  readonly lostPositiveCoverage: boolean;
  readonly positiveTestIdsChanged: boolean;
  readonly priorRuleFileChecked: boolean | null;
  readonly priorRuleFileStatus: PromtoolRuleTestJoinAlert['ruleFileStatus'] | null;
  readonly currentRuleFileChecked: boolean | null;
  readonly currentRuleFileStatus: PromtoolRuleTestJoinAlert['ruleFileStatus'] | null;
  readonly priorTestStatus: PromtoolRuleTestJoinAlert['testStatus'] | null;
  readonly currentTestStatus: PromtoolRuleTestJoinAlert['testStatus'] | null;
  readonly priorTests: PromtoolAlertTestIds | null;
  readonly currentTests: PromtoolAlertTestIds | null;
}

export interface PromtoolAlertCoverageDeltaSummary {
  readonly total: number;
  readonly lostPositiveCoverage: number;
  readonly lostToNegativeOnly: number;
  readonly lostToFailure: number;
  readonly lostToLabelMismatch: number;
  readonly lostToUntested: number;
  readonly uncheckedRuleFile: number;
  readonly unavailable: number;
  readonly positiveRetained: number;
  readonly positiveGained: number;
  readonly noPositiveBeforeOrAfter: number;
}

export interface PromtoolAlertCoverageDeltaResult {
  readonly validatorVersion: typeof PROMTOOL_ALERT_COVERAGE_DELTA_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly beforeRevision: string;
  readonly afterRevision: string;
  readonly status: 'complete' | 'incomplete' | 'unavailable' | 'revision-mismatch';
  readonly summary: PromtoolAlertCoverageDeltaSummary;
  readonly alerts: readonly PromtoolAlertCoverageDeltaRow[];
  readonly unmatchedPrior: readonly PromtoolAlertIdentity[];
  readonly unmatchedCurrent: readonly PromtoolAlertIdentity[];
}

const invalid = (): never => {
  throw new Error('invalid promtool alert coverage delta input');
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function safeText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
}

function safePath(value: unknown): value is string {
  return (
    safeText(value) &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function identityKey(identity: PromtoolAlertIdentity): string {
  return JSON.stringify([identity.file, identity.group, identity.alert]);
}

function compareIdentity(a: PromtoolAlertIdentity, b: PromtoolAlertIdentity): number {
  return (
    compareText(a.file, b.file) || compareText(a.group, b.group) || compareText(a.alert, b.alert)
  );
}

function readIdentity(value: unknown): PromtoolAlertIdentity {
  if (!isRecord(value) || !safePath(value.file) || !safeText(value.group) || !safeText(value.alert))
    return invalid();
  return { file: value.file, group: value.group, alert: value.alert };
}

function readUniqueIdList(value: unknown, budget: { remaining: number }): readonly string[] {
  if (!Array.isArray(value)) return invalid();
  if (value.length > budget.remaining) return invalid();
  budget.remaining -= value.length;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of value) {
    if (!safeText(item) || seen.has(item)) return invalid();
    seen.add(item);
    out.push(item);
  }
  out.sort(compareText);
  return out;
}

function sameSortedList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

interface NormalizedJoinSnapshot {
  readonly revision: string;
  readonly status: PromtoolRuleTestJoinResult['status'];
  readonly alertsByKey: Map<string, PromtoolRuleTestJoinAlert>;
}

function validateJoinSnapshot(value: unknown): NormalizedJoinSnapshot {
  if (!isRecord(value)) return invalid();
  if (value.validatorVersion !== PROMTOOL_RULE_TEST_JOIN_VERSION) return invalid();
  if (value.evidenceCeiling !== 'static_tool') return invalid();
  if (typeof value.revision !== 'string' || !SHA.test(value.revision)) return invalid();
  if (typeof value.status !== 'string' || !JOIN_STATUSES.has(value.status)) return invalid();
  if (!Array.isArray(value.ruleFiles) || value.ruleFiles.length > MAX_RULE_FILES) return invalid();
  if (!Array.isArray(value.alerts) || value.alerts.length > MAX_ALERTS) return invalid();

  const filePaths = new Set<string>();
  for (const file of value.ruleFiles) {
    if (
      !isRecord(file) ||
      !safePath(file.path) ||
      filePaths.has(file.path) ||
      typeof file.status !== 'string' ||
      !RULE_FILE_STATUSES.has(file.status)
    ) {
      return invalid();
    }
    filePaths.add(file.path);
  }

  const budget = { remaining: MAX_CASE_IDS };
  const alertsByKey = new Map<string, PromtoolRuleTestJoinAlert>();
  for (const rawAlert of value.alerts) {
    if (!isRecord(rawAlert)) return invalid();
    const identity = readIdentity(rawAlert);
    const key = identityKey(identity);
    if (alertsByKey.has(key)) return invalid();
    if (!safePath(rawAlert.diagnosticFile) || rawAlert.diagnosticFile !== identity.file)
      return invalid();
    if (typeof rawAlert.ruleFileChecked !== 'boolean') return invalid();
    if (
      typeof rawAlert.ruleFileStatus !== 'string' ||
      !ALERT_RULE_FILE_STATUSES.has(rawAlert.ruleFileStatus)
    ) {
      return invalid();
    }
    if (rawAlert.ruleFileChecked !== (rawAlert.ruleFileStatus === 'checked')) return invalid();
    if (typeof rawAlert.testStatus !== 'string' || !ALERT_TEST_STATUSES.has(rawAlert.testStatus))
      return invalid();

    alertsByKey.set(key, {
      file: identity.file,
      group: identity.group,
      alert: identity.alert,
      diagnosticFile: rawAlert.diagnosticFile,
      ruleFileChecked: rawAlert.ruleFileChecked,
      ruleFileStatus: rawAlert.ruleFileStatus as PromtoolRuleTestJoinAlert['ruleFileStatus'],
      passingFiring: readUniqueIdList(rawAlert.passingFiring, budget),
      passingNoAlert: readUniqueIdList(rawAlert.passingNoAlert, budget),
      failed: readUniqueIdList(rawAlert.failed, budget),
      labelMismatches: readUniqueIdList(rawAlert.labelMismatches, budget),
      testStatus: rawAlert.testStatus as PromtoolRuleTestJoinAlert['testStatus'],
    });
  }

  return {
    revision: value.revision,
    status: value.status as PromtoolRuleTestJoinResult['status'],
    alertsByKey,
  };
}

function testIdsFromAlert(
  alert: PromtoolRuleTestJoinAlert | undefined,
): PromtoolAlertTestIds | null {
  if (!alert) return null;
  return {
    passingFiring: alert.passingFiring,
    passingNoAlert: alert.passingNoAlert,
    failed: alert.failed,
    labelMismatches: alert.labelMismatches,
  };
}

function classifyPair(
  beforeSnapshotUnavailable: boolean,
  afterSnapshotUnavailable: boolean,
  priorAlert: PromtoolRuleTestJoinAlert | undefined,
  currentAlert: PromtoolRuleTestJoinAlert | undefined,
): PromtoolAlertCoverageDeltaClassification {
  if (
    beforeSnapshotUnavailable ||
    afterSnapshotUnavailable ||
    !priorAlert ||
    !currentAlert ||
    priorAlert.testStatus === 'unavailable' ||
    currentAlert.testStatus === 'unavailable'
  ) {
    return 'unavailable';
  }

  const priorHadPositive =
    priorAlert.testStatus === 'covered' && priorAlert.passingFiring.length > 0;
  const currentHasPositive =
    currentAlert.testStatus === 'covered' && currentAlert.passingFiring.length > 0;

  if (priorHadPositive && currentHasPositive) return 'positive-retained';
  if (!priorHadPositive && currentHasPositive) return 'positive-gained';

  if (!currentAlert.ruleFileChecked) return 'unchecked-rule-file';

  if (!priorHadPositive) return 'no-positive-before-or-after';

  switch (currentAlert.testStatus) {
    case 'negative_only':
      return 'lost-to-negative-only';
    case 'failed':
      return 'lost-to-failure';
    case 'label_mismatch':
      return 'lost-to-label-mismatch';
    case 'untested':
      return 'lost-to-untested';
    default:
      return 'unavailable';
  }
}

function isDemonstratedLoss(classification: PromtoolAlertCoverageDeltaClassification): boolean {
  return (
    classification === 'lost-to-negative-only' ||
    classification === 'lost-to-failure' ||
    classification === 'lost-to-label-mismatch' ||
    classification === 'lost-to-untested'
  );
}

/**
 * Compares two caller-supplied joinPromtoolRuleTestEvidence results using an
 * explicit 1-to-1 alert correspondence. Internal pure helper capped at static_tool;
 * never runs Prometheus or promtool and never counts unavailable runs as coverage loss.
 */
export function comparePromtoolAlertCoverageDelta(
  input: PromtoolAlertCoverageDeltaInput,
): PromtoolAlertCoverageDeltaResult {
  if (!isRecord(input) || !Array.isArray(input.correspondence)) return invalid();
  if (input.correspondence.length > MAX_CORRESPONDENCES) return invalid();

  const before = validateJoinSnapshot(input.before);
  const after = validateJoinSnapshot(input.after);

  const priorKeys = new Set<string>();
  const currentKeys = new Set<string>();
  const pairs: PromtoolAlertCorrespondence[] = [];
  for (const entry of input.correspondence) {
    if (!isRecord(entry)) return invalid();
    const prior = readIdentity(entry.prior);
    const current = readIdentity(entry.current);
    const priorKey = identityKey(prior);
    const currentKey = identityKey(current);
    if (priorKeys.has(priorKey) || currentKeys.has(currentKey)) return invalid();
    priorKeys.add(priorKey);
    currentKeys.add(currentKey);
    pairs.push({ prior, current });
  }

  const beforeUnavailable =
    before.status === 'unavailable' || before.status === 'revision-mismatch';
  const afterUnavailable = after.status === 'unavailable' || after.status === 'revision-mismatch';

  let lostToNegativeOnly = 0;
  let lostToFailure = 0;
  let lostToLabelMismatch = 0;
  let lostToUntested = 0;
  let uncheckedRuleFile = 0;
  let unavailable = 0;
  let positiveRetained = 0;
  let positiveGained = 0;
  let noPositiveBeforeOrAfter = 0;

  const alerts: PromtoolAlertCoverageDeltaRow[] = pairs.map(({ prior, current }) => {
    const priorAlert = before.alertsByKey.get(identityKey(prior));
    const currentAlert = after.alertsByKey.get(identityKey(current));
    const classification = classifyPair(
      beforeUnavailable,
      afterUnavailable,
      priorAlert,
      currentAlert,
    );

    switch (classification) {
      case 'lost-to-negative-only':
        lostToNegativeOnly += 1;
        break;
      case 'lost-to-failure':
        lostToFailure += 1;
        break;
      case 'lost-to-label-mismatch':
        lostToLabelMismatch += 1;
        break;
      case 'lost-to-untested':
        lostToUntested += 1;
        break;
      case 'unchecked-rule-file':
        uncheckedRuleFile += 1;
        break;
      case 'unavailable':
        unavailable += 1;
        break;
      case 'positive-retained':
        positiveRetained += 1;
        break;
      case 'positive-gained':
        positiveGained += 1;
        break;
      case 'no-positive-before-or-after':
        noPositiveBeforeOrAfter += 1;
        break;
    }

    const priorFiring = priorAlert?.passingFiring ?? [];
    const currentFiring = currentAlert?.passingFiring ?? [];

    return {
      prior,
      current,
      moved: prior.file !== current.file,
      renamed: prior.group !== current.group || prior.alert !== current.alert,
      classification,
      lostPositiveCoverage: isDemonstratedLoss(classification),
      positiveTestIdsChanged:
        priorAlert !== undefined &&
        currentAlert !== undefined &&
        !sameSortedList(priorFiring, currentFiring),
      priorRuleFileChecked: priorAlert?.ruleFileChecked ?? null,
      priorRuleFileStatus: priorAlert?.ruleFileStatus ?? null,
      currentRuleFileChecked: currentAlert?.ruleFileChecked ?? null,
      currentRuleFileStatus: currentAlert?.ruleFileStatus ?? null,
      priorTestStatus: priorAlert?.testStatus ?? null,
      currentTestStatus: currentAlert?.testStatus ?? null,
      priorTests: testIdsFromAlert(priorAlert),
      currentTests: testIdsFromAlert(currentAlert),
    };
  });

  const unmatchedPrior: PromtoolAlertIdentity[] = [];
  for (const [key, alert] of before.alertsByKey) {
    if (!priorKeys.has(key)) {
      unmatchedPrior.push({ file: alert.file, group: alert.group, alert: alert.alert });
    }
  }
  unmatchedPrior.sort(compareIdentity);

  const unmatchedCurrent: PromtoolAlertIdentity[] = [];
  for (const [key, alert] of after.alertsByKey) {
    if (!currentKeys.has(key)) {
      unmatchedCurrent.push({ file: alert.file, group: alert.group, alert: alert.alert });
    }
  }
  unmatchedCurrent.sort(compareIdentity);

  const status: PromtoolAlertCoverageDeltaResult['status'] =
    before.status === 'revision-mismatch' || after.status === 'revision-mismatch'
      ? 'revision-mismatch'
      : before.status === 'unavailable' || after.status === 'unavailable'
        ? 'unavailable'
        : before.status === 'incomplete' ||
            after.status === 'incomplete' ||
            unavailable > 0 ||
            uncheckedRuleFile > 0
          ? 'incomplete'
          : 'complete';

  return {
    validatorVersion: PROMTOOL_ALERT_COVERAGE_DELTA_VERSION,
    evidenceCeiling: 'static_tool',
    beforeRevision: before.revision,
    afterRevision: after.revision,
    status,
    summary: {
      total: alerts.length,
      lostPositiveCoverage:
        lostToNegativeOnly + lostToFailure + lostToLabelMismatch + lostToUntested,
      lostToNegativeOnly,
      lostToFailure,
      lostToLabelMismatch,
      lostToUntested,
      uncheckedRuleFile,
      unavailable,
      positiveRetained,
      positiveGained,
      noPositiveBeforeOrAfter,
    },
    alerts,
    unmatchedPrior,
    unmatchedCurrent,
  };
}
