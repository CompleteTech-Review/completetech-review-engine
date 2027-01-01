import type {
  PrometheusAlertInventory,
  PrometheusAlertLabel,
  PrometheusAlertRule,
  PrometheusAlertSourceLocation,
} from './prometheus-alert-labels.js';

/** Offline SignalWatch comparison between static alert rule labels and caller-decoded promtool expected label sets. */
export const PROMETHEUS_ALERT_TEST_LABELS_VERSION = '1.0.0';

export interface PrometheusAlertTestExpectation {
  readonly testFile: string;
  readonly caseIndex: number;
  readonly evalTime: string;
  readonly alertname: string;
  readonly ruleFiles: readonly string[];
  readonly expAlertIndex: number;
  readonly location: PrometheusAlertSourceLocation;
  readonly complete: boolean;
  readonly expLabels: Readonly<Record<string, string>>;
}

export interface PrometheusAlertTestInventory {
  readonly complete: boolean;
  readonly cases: readonly PrometheusAlertTestExpectation[];
}

export interface PrometheusAlertTestLabelsInput {
  readonly before: PrometheusAlertInventory;
  readonly after: PrometheusAlertInventory;
  readonly tests: PrometheusAlertTestInventory;
}

export type PrometheusAlertTestLabelObservation =
  | {
      readonly evidenceLevel: 'static_tool';
      readonly code: 'expected-label-contradiction';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly testFile: string;
      readonly caseIndex: number;
      readonly evalTime: string;
      readonly expAlertIndex: number;
      readonly ruleLocation: PrometheusAlertSourceLocation;
      readonly testLocation: PrometheusAlertSourceLocation;
    }
  | {
      readonly evidenceLevel: 'static_tool';
      readonly code: 'dynamic-label';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly testFile: string;
      readonly caseIndex: number;
      readonly evalTime: string;
      readonly expAlertIndex: number;
      readonly side: 'before' | 'after' | 'expected';
      readonly location: PrometheusAlertSourceLocation;
    }
  | {
      readonly evidenceLevel: 'static_tool';
      readonly code: 'ambiguous-alert-name';
      readonly alert: string;
      readonly testFile: string;
      readonly caseIndex: number;
      readonly evalTime: string;
      readonly expAlertIndex: number;
      readonly testLocation: PrometheusAlertSourceLocation;
      readonly candidateCount: number;
    }
  | {
      readonly evidenceLevel: 'static_tool';
      readonly code: 'conflicting-rules';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
    }
  | {
      readonly evidenceLevel: 'static_tool';
      readonly code: 'incomplete-extraction';
      readonly file?: string;
      readonly group?: string;
      readonly alert?: string;
      readonly testFile?: string;
      readonly caseIndex?: number;
      readonly evalTime?: string;
      readonly expAlertIndex?: number;
    }
  | {
      readonly evidenceLevel: 'static_tool';
      readonly code: 'incomplete-inventory';
      readonly side: 'before' | 'after' | 'tests';
    };

export interface PrometheusAlertTestLabelsResult {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_TEST_LABELS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly observations: readonly PrometheusAlertTestLabelObservation[];
  readonly truncated: boolean;
}

const LIMIT_RULES = 2_000;
const LIMIT_LABELS = 20_000;
const LIMIT_TEST_CASES = 2_000;
const LIMIT_EXPECTED_LABELS = 20_000;
const LIMIT_RULE_FILES = 100;
const LIMIT_OBSERVATIONS = 1_000;
const LIMIT_TEXT = 1_024;

const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,512}$/;
const EVAL_TIME = /^[A-Za-z0-9_.+-]{1,64}$/;
const TEMPLATE_DELIMITER = /\{\{|\}\}/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function isText(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function isFilePath(value: unknown): value is string {
  return isText(value, FILE) && !value.includes('..');
}

function isBoundedName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= LIMIT_TEXT;
}

function isLocation(value: unknown): value is PrometheusAlertSourceLocation {
  return (
    !!value &&
    typeof value === 'object' &&
    Number.isSafeInteger((value as PrometheusAlertSourceLocation).line) &&
    (value as PrometheusAlertSourceLocation).line > 0 &&
    Number.isSafeInteger((value as PrometheusAlertSourceLocation).column) &&
    (value as PrometheusAlertSourceLocation).column > 0
  );
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isDynamicLabel(label: PrometheusAlertLabel): boolean {
  return label.dynamic || TEMPLATE_DELIMITER.test(label.value);
}

function order(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function ruleIdentity(rule: PrometheusAlertRule): string {
  return JSON.stringify([rule.file, rule.group, rule.alert]);
}

function testIdentity(testCase: PrometheusAlertTestExpectation): string {
  return JSON.stringify([
    testCase.testFile,
    testCase.caseIndex,
    testCase.evalTime,
    testCase.expAlertIndex,
  ]);
}

function validateRuleInventory(
  value: PrometheusAlertInventory,
): Map<string, PrometheusAlertRule[]> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.rules)
  ) {
    throw new Error('invalid inventory');
  }
  if (value.rules.length > LIMIT_RULES) throw new Error('invalid or oversized input');

  const rules = new Map<string, PrometheusAlertRule[]>();
  let totalLabels = 0;

  for (const rule of value.rules) {
    if (
      !rule ||
      typeof rule !== 'object' ||
      !isFilePath(rule.file) ||
      !isBoundedName(rule.group) ||
      !isBoundedName(rule.alert) ||
      !isLocation(rule.location) ||
      typeof rule.complete !== 'boolean' ||
      !Array.isArray(rule.labels)
    ) {
      throw new Error('invalid alert rule');
    }

    const seenLabels = new Set<string>();
    for (const label of rule.labels) {
      if (++totalLabels > LIMIT_LABELS) throw new Error('invalid or oversized input');
      if (
        !label ||
        typeof label !== 'object' ||
        !isText(label.name, IDENTIFIER) ||
        typeof label.value !== 'string' ||
        label.value.length > LIMIT_TEXT ||
        typeof label.dynamic !== 'boolean' ||
        !isLocation(label.location)
      ) {
        throw new Error('invalid alert label');
      }
      if (seenLabels.has(label.name)) throw new Error('duplicate alert label');
      seenLabels.add(label.name);
    }

    const key = ruleIdentity(rule);
    const matching = rules.get(key) ?? [];
    matching.push(rule);
    rules.set(key, matching);
  }

  return rules;
}

function validateTestInventory(
  value: PrometheusAlertTestInventory,
): PrometheusAlertTestExpectation[] {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.cases)
  ) {
    throw new Error('invalid test inventory');
  }
  if (value.cases.length > LIMIT_TEST_CASES) throw new Error('invalid or oversized input');

  const seenCases = new Set<string>();
  const validated: PrometheusAlertTestExpectation[] = [];
  let totalExpectedLabels = 0;

  for (const testCase of value.cases) {
    if (
      !testCase ||
      typeof testCase !== 'object' ||
      !isFilePath(testCase.testFile) ||
      !isNonNegativeInt(testCase.caseIndex) ||
      !isText(testCase.evalTime, EVAL_TIME) ||
      !isBoundedName(testCase.alertname) ||
      !Array.isArray(testCase.ruleFiles) ||
      testCase.ruleFiles.length > LIMIT_RULE_FILES ||
      !isNonNegativeInt(testCase.expAlertIndex) ||
      !isLocation(testCase.location) ||
      typeof testCase.complete !== 'boolean' ||
      !isPlainObject(testCase.expLabels)
    ) {
      throw new Error('invalid test expectation');
    }

    for (const ruleFile of testCase.ruleFiles) {
      if (!isFilePath(ruleFile)) throw new Error('invalid test expectation');
    }

    for (const [labelName, labelValue] of Object.entries(testCase.expLabels)) {
      if (++totalExpectedLabels > LIMIT_EXPECTED_LABELS) {
        throw new Error('invalid or oversized input');
      }
      if (
        !isText(labelName, IDENTIFIER) ||
        typeof labelValue !== 'string' ||
        labelValue.length > LIMIT_TEXT
      ) {
        throw new Error('invalid expected label');
      }
    }

    const id = testIdentity(testCase);
    if (seenCases.has(id)) throw new Error('duplicate test expectation');
    seenCases.add(id);
    validated.push(testCase);
  }

  return validated;
}

function indexByAlert(rules: Map<string, PrometheusAlertRule[]>): Map<string, string[]> {
  const byAlert = new Map<string, string[]>();
  for (const [id, matching] of rules) {
    const first = matching[0];
    if (!first) continue;
    const ids = byAlert.get(first.alert) ?? [];
    ids.push(id);
    byAlert.set(first.alert, ids);
  }
  return byAlert;
}

function observationSortKey(item: PrometheusAlertTestLabelObservation): string {
  const side = 'side' in item ? item.side : '';
  const file = 'file' in item && item.file ? item.file : '';
  const group = 'group' in item && item.group ? item.group : '';
  const alert = 'alert' in item && item.alert ? item.alert : '';
  const label = 'label' in item ? item.label : '';
  const testFile = 'testFile' in item && item.testFile ? item.testFile : '';
  const caseIndex =
    'caseIndex' in item && item.caseIndex !== undefined ? String(item.caseIndex) : '';
  const evalTime = 'evalTime' in item && item.evalTime ? item.evalTime : '';
  const expAlertIndex =
    'expAlertIndex' in item && item.expAlertIndex !== undefined ? String(item.expAlertIndex) : '';
  return [
    item.code,
    file,
    group,
    alert,
    label,
    testFile,
    caseIndex,
    evalTime,
    expAlertIndex,
    side,
  ].join('\0');
}

function isInconclusiveCode(code: PrometheusAlertTestLabelObservation['code']): boolean {
  return code !== 'expected-label-contradiction';
}

/**
 * Compare retained Prometheus alert rule literal label declarations against
 * caller-decoded promtool expected label sets.
 *
 * This does not execute PromQL, run `promtool`, or report that tests failed.
 * Labels absent from the rule declaration are ignored because they may be
 * inherited from input series.
 */
export function comparePrometheusAlertTestLabels(
  input: PrometheusAlertTestLabelsInput,
): PrometheusAlertTestLabelsResult {
  if (!input || typeof input !== 'object') {
    throw new Error('invalid input');
  }

  const before = validateRuleInventory(input.before);
  const after = validateRuleInventory(input.after);
  const tests = validateTestInventory(input.tests);

  const incompleteSides: ('before' | 'after' | 'tests')[] = [];
  if (!input.before.complete) incompleteSides.push('before');
  if (!input.after.complete) incompleteSides.push('after');
  if (!input.tests.complete) incompleteSides.push('tests');

  if (incompleteSides.length > 0) {
    return {
      validatorVersion: PROMETHEUS_ALERT_TEST_LABELS_VERSION,
      evidenceLevel: 'static_tool',
      evidenceCeiling: 'static_tool',
      status: 'inconclusive',
      truncated: false,
      observations: incompleteSides.map((side) => ({
        evidenceLevel: 'static_tool' as const,
        code: 'incomplete-inventory' as const,
        side,
      })),
    };
  }

  const observations: PrometheusAlertTestLabelObservation[] = [];
  const conflictingIds = new Set<string>();

  for (const id of [...new Set([...before.keys(), ...after.keys()])].sort(order)) {
    const oldRules = before.get(id) ?? [];
    const newRules = after.get(id) ?? [];
    if (oldRules.length > 1 || newRules.length > 1) {
      const rule = oldRules[0] ?? newRules[0]!;
      conflictingIds.add(id);
      observations.push({
        evidenceLevel: 'static_tool',
        code: 'conflicting-rules',
        file: rule.file,
        group: rule.group,
        alert: rule.alert,
      });
    }
  }

  const beforeByAlert = indexByAlert(before);
  const afterByAlert = indexByAlert(after);
  const emittedRuleIncomplete = new Set<string>();

  for (const testCase of tests) {
    if (!testCase.complete) {
      observations.push({
        evidenceLevel: 'static_tool',
        code: 'incomplete-extraction',
        testFile: testCase.testFile,
        caseIndex: testCase.caseIndex,
        evalTime: testCase.evalTime,
        expAlertIndex: testCase.expAlertIndex,
      });
      continue;
    }

    const allowedFiles = new Set(testCase.ruleFiles);
    const matchingAfterIds = (afterByAlert.get(testCase.alertname) ?? []).filter((id) => {
      const candidate = after.get(id)?.[0];
      return !!candidate && allowedFiles.has(candidate.file);
    });
    const matchingBeforeIds = (beforeByAlert.get(testCase.alertname) ?? []).filter((id) => {
      const candidate = before.get(id)?.[0];
      return !!candidate && allowedFiles.has(candidate.file);
    });

    if (matchingAfterIds.length > 1 || matchingBeforeIds.length > 1) {
      const candidateCount = Math.max(matchingAfterIds.length, matchingBeforeIds.length);
      observations.push({
        evidenceLevel: 'static_tool',
        code: 'ambiguous-alert-name',
        alert: testCase.alertname,
        testFile: testCase.testFile,
        caseIndex: testCase.caseIndex,
        evalTime: testCase.evalTime,
        expAlertIndex: testCase.expAlertIndex,
        testLocation: testCase.location,
        candidateCount,
      });
      continue;
    }

    if (matchingAfterIds.length !== 1 || matchingBeforeIds.length !== 1) {
      continue;
    }

    const afterId = matchingAfterIds[0]!;
    const beforeId = matchingBeforeIds[0]!;
    if (afterId !== beforeId) {
      continue;
    }

    if (conflictingIds.has(afterId)) {
      continue;
    }

    const beforeRule = before.get(beforeId)![0]!;
    const afterRule = after.get(afterId)![0]!;

    if (!beforeRule.complete || !afterRule.complete) {
      if (!emittedRuleIncomplete.has(afterId)) {
        emittedRuleIncomplete.add(afterId);
        observations.push({
          evidenceLevel: 'static_tool',
          code: 'incomplete-extraction',
          file: afterRule.file,
          group: afterRule.group,
          alert: afterRule.alert,
        });
      }
      continue;
    }

    const beforeLabels = new Map(beforeRule.labels.map((label) => [label.name, label]));
    const afterLabels = new Map(afterRule.labels.map((label) => [label.name, label]));
    const expectedEntries = Object.keys(testCase.expLabels).sort(order);

    for (const labelName of expectedEntries) {
      if (labelName === 'alertname') continue;

      const afterLabel = afterLabels.get(labelName);
      // Labels absent from the rule declaration may be inherited from input series.
      if (!afterLabel) continue;

      const beforeLabel = beforeLabels.get(labelName);
      const expValue = testCase.expLabels[labelName]!;

      if (isDynamicLabel(afterLabel)) {
        observations.push({
          evidenceLevel: 'static_tool',
          code: 'dynamic-label',
          file: afterRule.file,
          group: afterRule.group,
          alert: afterRule.alert,
          label: labelName,
          testFile: testCase.testFile,
          caseIndex: testCase.caseIndex,
          evalTime: testCase.evalTime,
          expAlertIndex: testCase.expAlertIndex,
          side: 'after',
          location: afterLabel.location,
        });
        continue;
      }

      if (beforeLabel && isDynamicLabel(beforeLabel)) {
        observations.push({
          evidenceLevel: 'static_tool',
          code: 'dynamic-label',
          file: afterRule.file,
          group: afterRule.group,
          alert: afterRule.alert,
          label: labelName,
          testFile: testCase.testFile,
          caseIndex: testCase.caseIndex,
          evalTime: testCase.evalTime,
          expAlertIndex: testCase.expAlertIndex,
          side: 'before',
          location: beforeLabel.location,
        });
        continue;
      }

      if (TEMPLATE_DELIMITER.test(expValue)) {
        observations.push({
          evidenceLevel: 'static_tool',
          code: 'dynamic-label',
          file: afterRule.file,
          group: afterRule.group,
          alert: afterRule.alert,
          label: labelName,
          testFile: testCase.testFile,
          caseIndex: testCase.caseIndex,
          evalTime: testCase.evalTime,
          expAlertIndex: testCase.expAlertIndex,
          side: 'expected',
          location: testCase.location,
        });
        continue;
      }

      const labelChanged = !beforeLabel || beforeLabel.value !== afterLabel.value;
      if (labelChanged && expValue !== afterLabel.value) {
        observations.push({
          evidenceLevel: 'static_tool',
          code: 'expected-label-contradiction',
          file: afterRule.file,
          group: afterRule.group,
          alert: afterRule.alert,
          label: labelName,
          testFile: testCase.testFile,
          caseIndex: testCase.caseIndex,
          evalTime: testCase.evalTime,
          expAlertIndex: testCase.expAlertIndex,
          ruleLocation: afterLabel.location,
          testLocation: testCase.location,
        });
      }
    }
  }

  observations.sort((a, b) => order(observationSortKey(a), observationSortKey(b)));
  const truncated = observations.length > LIMIT_OBSERVATIONS;
  const boundedObservations = truncated ? observations.slice(0, LIMIT_OBSERVATIONS) : observations;

  return {
    validatorVersion: PROMETHEUS_ALERT_TEST_LABELS_VERSION,
    evidenceLevel: 'static_tool',
    evidenceCeiling: 'static_tool',
    status: boundedObservations.some((obs) => isInconclusiveCode(obs.code))
      ? 'inconclusive'
      : 'complete',
    observations: boundedObservations,
    truncated,
  };
}
