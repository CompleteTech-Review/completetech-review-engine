/** Detects changes to constant labels on retained Prometheus recording rules. */
export const PROMETHEUS_RECORDING_LABEL_OVERRIDES_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const LABEL_LIMIT = 256;
const INVENTORY_LABEL_LIMIT = 20_000;
const DIAGNOSTIC_LIMIT = 20_000;
const IDENTIFIER_LIMIT = 512;
const FILE_LIMIT = 1_024;
const LABEL_KEY = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/;

export interface PrometheusRecordingRuleLocation {
  readonly file: string;
  readonly line: number;
}

export type PrometheusExpressionLabels =
  | { readonly status: 'complete'; readonly labels: readonly string[] }
  | { readonly status: 'omitted' | 'dynamic' };

export interface PrometheusRecordingRuleInventoryEntry extends PrometheusRecordingRuleLocation {
  readonly group: string;
  readonly record: string;
  readonly labels?: Readonly<Record<string, string>>;
  readonly expressionLabels: PrometheusExpressionLabels;
}

export type PrometheusRecordingRuleInventory =
  | {
      readonly status: 'complete';
      readonly rules: readonly PrometheusRecordingRuleInventoryEntry[];
    }
  | { readonly status: 'omitted' | 'parse_failed' };

export type PrometheusRecordingLabelOverrideDiagnostic = {
  readonly code:
    | 'added-constant-label'
    | 'overridden-expression-label'
    | 'changed-constant-override'
    | 'removed-constant-override';
  readonly file: string;
  readonly group: string;
  readonly record: string;
  readonly key: string;
  readonly line: number;
  readonly evidenceLevel: 'static_tool';
};

export type PrometheusRecordingRuleLabelOverridesResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_LABEL_OVERRIDES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly diagnostics: readonly PrometheusRecordingLabelOverrideDiagnostic[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_LABEL_OVERRIDES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete' | 'inconclusive';
      readonly unavailable?: readonly ('before' | 'after')[];
      readonly diagnostics: readonly [];
    };

interface NormalizedRule extends PrometheusRecordingRuleLocation {
  readonly group: string;
  readonly record: string;
  readonly labels: ReadonlyMap<string, string>;
  readonly expressionLabels: ReadonlySet<string> | undefined;
}

type NormalizedInventory =
  | { readonly status: 'complete'; readonly rules: ReadonlyMap<string, NormalizedRule> }
  | { readonly status: 'omitted' | 'parse_failed' };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= IDENTIFIER_LIMIT &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validFile(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= FILE_LIMIT &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function normalizeLabels(value: unknown): Map<string, string> {
  if (value === undefined) return new Map();
  if (!isRecord(value)) return invalid();
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return invalid();
  const keys = Object.keys(value);
  if (keys.length > LABEL_LIMIT) return invalid();
  const labels = new Map<string, string>();
  for (const key of keys) {
    const labelValue = value[key];
    if (!LABEL_KEY.test(key) || typeof labelValue !== 'string' || labelValue.length > 2_048)
      return invalid();
    labels.set(key, labelValue);
  }
  return labels;
}

function normalizeExpressionLabels(value: unknown): ReadonlySet<string> | undefined {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'dynamic') return undefined;
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.labels) ||
    value.labels.length > LABEL_LIMIT
  )
    return invalid();
  const labels = new Set<string>();
  for (const label of value.labels) {
    if (typeof label !== 'string' || !LABEL_KEY.test(label) || labels.has(label)) return invalid();
    labels.add(label);
  }
  return labels;
}

function identity(file: string, group: string, record: string): string {
  return JSON.stringify([file, group, record]);
}

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed')
    return { status: value.status };
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();

  const rules = new Map<string, NormalizedRule>();
  let labelCount = 0;
  for (const candidate of value.rules) {
    if (
      !isRecord(candidate) ||
      !validFile(candidate.file) ||
      !validName(candidate.group) ||
      !validName(candidate.record) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1
    )
      return invalid();
    const id = identity(candidate.file, candidate.group, candidate.record);
    if (rules.has(id)) return invalid();
    const labels = normalizeLabels(candidate.labels);
    const expressionLabels = normalizeExpressionLabels(candidate.expressionLabels);
    labelCount += labels.size + (expressionLabels?.size ?? 0);
    if (labelCount > INVENTORY_LABEL_LIMIT) return invalid();
    rules.set(id, {
      file: candidate.file,
      group: candidate.group,
      record: candidate.record,
      line: candidate.line as number,
      labels,
      expressionLabels,
    });
  }
  return { status: 'complete', rules };
}

/** Compare caller-normalized rule definitions and independent expression label inventories. */
export function comparePrometheusRecordingRuleLabelOverrides(input: {
  readonly before: PrometheusRecordingRuleInventory;
  readonly after: PrometheusRecordingRuleInventory;
}): PrometheusRecordingRuleLabelOverridesResult {
  if (!isRecord(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  if (before.status !== 'complete' || after.status !== 'complete') {
    const unavailable: ('before' | 'after')[] = [];
    if (before.status !== 'complete') unavailable.push('before');
    if (after.status !== 'complete') unavailable.push('after');
    return {
      validatorVersion: PROMETHEUS_RECORDING_LABEL_OVERRIDES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      diagnostics: [],
    };
  }

  const retained: { before: NormalizedRule; after: NormalizedRule }[] = [];
  for (const [id, oldRule] of before.rules) {
    const newRule = after.rules.get(id);
    if (newRule) retained.push({ before: oldRule, after: newRule });
  }
  if (
    retained.some(
      ({ before: oldRule, after: newRule }) =>
        !oldRule.expressionLabels || !newRule.expressionLabels,
    )
  ) {
    return {
      validatorVersion: PROMETHEUS_RECORDING_LABEL_OVERRIDES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'inconclusive',
      diagnostics: [],
    };
  }

  const diagnostics: PrometheusRecordingLabelOverrideDiagnostic[] = [];
  for (const { before: oldRule, after: newRule } of retained) {
    const oldExpr = oldRule.expressionLabels!;
    const newExpr = newRule.expressionLabels!;
    const keys = new Set([...oldRule.labels.keys(), ...newRule.labels.keys()]);
    for (const key of keys) {
      const oldValue = oldRule.labels.get(key);
      const newValue = newRule.labels.get(key);
      let code: PrometheusRecordingLabelOverrideDiagnostic['code'] | undefined;
      if (newValue !== undefined && oldValue === undefined) {
        code = newExpr.has(key) ? 'overridden-expression-label' : 'added-constant-label';
      } else if (
        newValue !== undefined &&
        oldValue !== undefined &&
        newValue !== oldValue &&
        newExpr.has(key)
      ) {
        code = 'changed-constant-override';
      } else if (oldValue !== undefined && newValue === undefined && oldExpr.has(key)) {
        code = 'removed-constant-override';
      }
      if (code) {
        if (diagnostics.length >= DIAGNOSTIC_LIMIT) return invalid();
        diagnostics.push({
          code,
          file: newRule.file,
          group: newRule.group,
          record: newRule.record,
          key,
          line: newRule.line,
          evidenceLevel: 'static_tool',
        });
      }
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareStrings(a.file, b.file) ||
      compareStrings(a.group, b.group) ||
      compareStrings(a.record, b.record) ||
      compareStrings(a.key, b.key) ||
      compareStrings(a.code, b.code),
  );
  return {
    validatorVersion: PROMETHEUS_RECORDING_LABEL_OVERRIDES_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    diagnostics,
  };
}
