/** Declaration-only comparison of caller-normalized Prometheus alert labels. */
export const PROMETHEUS_ALERT_LABELS_VERSION = '1.0.0';

export interface PrometheusAlertSourceLocation {
  readonly line: number;
  readonly column: number;
}

export interface PrometheusAlertLabel {
  readonly name: string;
  readonly value: string;
  /** True when the value contains a runtime template and is not a literal. */
  readonly dynamic: boolean;
  readonly location: PrometheusAlertSourceLocation;
}

export interface PrometheusAlertRule {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly location: PrometheusAlertSourceLocation;
  readonly complete: boolean;
  readonly labels: readonly PrometheusAlertLabel[];
}

export interface PrometheusAlertInventory {
  readonly complete: boolean;
  readonly rules: readonly PrometheusAlertRule[];
}

export interface PrometheusAlertLabelsInput {
  readonly before: PrometheusAlertInventory;
  readonly after: PrometheusAlertInventory;
  readonly routingKeys: readonly string[];
}

export type PrometheusAlertLabelsDiagnostic =
  | {
      readonly code: 'removed-routing-label';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly location: PrometheusAlertSourceLocation;
    }
  | {
      readonly code: 'changed-routing-label';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly beforeLocation: PrometheusAlertSourceLocation;
      readonly afterLocation: PrometheusAlertSourceLocation;
    }
  | {
      readonly code: 'dynamic-routing-label';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly location: PrometheusAlertSourceLocation;
      readonly side: 'before' | 'after';
    }
  | {
      readonly code: 'conflicting-rules';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
    }
  | {
      readonly code: 'incomplete-extraction';
      readonly file?: string;
      readonly group?: string;
      readonly alert?: string;
    };

const LIMIT_RULES = 2_000;
const LIMIT_LABELS = 20_000;
const LIMIT_ROUTING_KEYS = 100;
const LIMIT_TEXT = 1_024;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,512}$/;

function text(value: unknown, pattern: RegExp): value is string {
  return typeof value === 'string' && pattern.test(value);
}

function location(value: unknown): value is PrometheusAlertSourceLocation {
  return (
    !!value &&
    typeof value === 'object' &&
    Number.isSafeInteger((value as PrometheusAlertSourceLocation).line) &&
    (value as PrometheusAlertSourceLocation).line > 0 &&
    Number.isSafeInteger((value as PrometheusAlertSourceLocation).column) &&
    (value as PrometheusAlertSourceLocation).column > 0
  );
}

function identity(rule: PrometheusAlertRule): string {
  return JSON.stringify([rule.file, rule.group, rule.alert]);
}

function boundedName(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= LIMIT_TEXT;
}

function order(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateInventory(value: PrometheusAlertInventory): Map<string, PrometheusAlertRule[]> {
  if (
    !value ||
    typeof value !== 'object' ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.rules)
  )
    throw new Error('invalid inventory');
  if (value.rules.length > LIMIT_RULES) throw new Error('invalid or oversized input');
  const rules = new Map<string, PrometheusAlertRule[]>();
  let labels = 0;
  for (const rule of value.rules) {
    if (
      !rule ||
      typeof rule !== 'object' ||
      !text(rule.file, FILE) ||
      rule.file.includes('..') ||
      !boundedName(rule.group) ||
      !boundedName(rule.alert) ||
      !location(rule.location) ||
      typeof rule.complete !== 'boolean' ||
      !Array.isArray(rule.labels)
    )
      throw new Error('invalid alert rule');
    const seen = new Set<string>();
    for (const label of rule.labels) {
      if (++labels > LIMIT_LABELS) throw new Error('invalid or oversized input');
      if (
        !label ||
        typeof label !== 'object' ||
        !text(label.name, IDENTIFIER) ||
        typeof label.value !== 'string' ||
        label.value.length > LIMIT_TEXT ||
        typeof label.dynamic !== 'boolean' ||
        !location(label.location)
      )
        throw new Error('invalid alert label');
      if (seen.has(label.name)) throw new Error('duplicate alert label');
      seen.add(label.name);
    }
    const key = identity(rule);
    const matching = rules.get(key) ?? [];
    matching.push(rule);
    rules.set(key, matching);
  }
  return rules;
}

/** Compare retained alert declarations for selected routing labels; this does not evaluate PromQL or delivery. */
export function comparePrometheusAlertLabels(input: PrometheusAlertLabelsInput): {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_LABELS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly PrometheusAlertLabelsDiagnostic[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.routingKeys) ||
    input.routingKeys.length > LIMIT_ROUTING_KEYS
  )
    throw new Error('invalid input');
  const keys = new Set<string>();
  for (const key of input.routingKeys) {
    if (!text(key, IDENTIFIER) || keys.has(key)) throw new Error('invalid routing keys');
    keys.add(key);
  }
  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: PROMETHEUS_ALERT_LABELS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-extraction' }],
    };
  }
  const diagnostics: PrometheusAlertLabelsDiagnostic[] = [];

  for (const id of [...new Set([...before.keys(), ...after.keys()])].sort(order)) {
    const oldRules = before.get(id) ?? [];
    const newRules = after.get(id) ?? [];
    const rule = oldRules[0] ?? newRules[0]!;
    if (oldRules.length > 1 || newRules.length > 1) {
      diagnostics.push({
        code: 'conflicting-rules',
        file: rule.file,
        group: rule.group,
        alert: rule.alert,
      });
      continue;
    }
    // Removed alerts are outside this comparison; only retained identities are compared.
    if (!oldRules.length || !newRules.length) continue;
    const oldRule = oldRules[0]!;
    const newRule = newRules[0]!;
    if (!oldRule.complete || !newRule.complete) {
      diagnostics.push({
        code: 'incomplete-extraction',
        file: rule.file,
        group: rule.group,
        alert: rule.alert,
      });
      continue;
    }
    const oldLabels = new Map(oldRule.labels.map((label) => [label.name, label]));
    const newLabels = new Map(newRule.labels.map((label) => [label.name, label]));
    for (const name of [...keys].sort(order)) {
      const oldLabel = oldLabels.get(name);
      const newLabel = newLabels.get(name);
      if (oldLabel?.dynamic || newLabel?.dynamic) {
        diagnostics.push({
          code: 'dynamic-routing-label',
          file: rule.file,
          group: rule.group,
          alert: rule.alert,
          label: name,
          location: (newLabel?.dynamic ? newLabel : oldLabel)!.location,
          side: newLabel?.dynamic ? 'after' : 'before',
        });
      } else if (oldLabel && !newLabel) {
        diagnostics.push({
          code: 'removed-routing-label',
          file: rule.file,
          group: rule.group,
          alert: rule.alert,
          label: name,
          location: newRule.location,
        });
      } else if (oldLabel && newLabel && oldLabel.value !== newLabel.value) {
        diagnostics.push({
          code: 'changed-routing-label',
          file: rule.file,
          group: rule.group,
          alert: rule.alert,
          label: name,
          beforeLocation: oldLabel.location,
          afterLocation: newLabel.location,
        });
      }
    }
  }
  const diagnosticKey = (item: PrometheusAlertLabelsDiagnostic): string =>
    `${item.file ?? ''}\0${item.group ?? ''}\0${item.alert ?? ''}\0${('label' in item && item.label) || ''}\0${item.code}`;
  diagnostics.sort((a, b) => order(diagnosticKey(a), diagnosticKey(b)));
  return {
    validatorVersion: PROMETHEUS_ALERT_LABELS_VERSION,
    status: diagnostics.some(
      (item) =>
        item.code === 'incomplete-extraction' ||
        item.code === 'conflicting-rules' ||
        item.code === 'dynamic-routing-label',
    )
      ? 'inconclusive'
      : 'complete',
    diagnostics,
  };
}
