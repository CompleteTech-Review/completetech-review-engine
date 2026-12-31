import type {
  PrometheusAlertInventory,
  PrometheusAlertLabel,
  PrometheusAlertRule,
  PrometheusAlertSourceLocation,
} from './prometheus-alert-labels.js';
import { assertProvenance, type TrustedToolProvenance } from './sarif.js';

/** Internal offline comparison for retained Prometheus alert labels that retarget simple `$labels.name` copies. */
export const PROMETHEUS_ALERT_LABEL_RETARGET_VERSION = '1.0.0';

export interface PrometheusAlertLabelRetargetInput {
  readonly before: PrometheusAlertInventory;
  readonly after: PrometheusAlertInventory;
  /** Optional trusted execution provenance; `evidenceLevel: 'static_tool'` is only set when valid provenance is supplied. */
  readonly provenance?: TrustedToolProvenance;
}

export type PrometheusAlertLabelRetargetDiagnostic =
  | {
      readonly code: 'retargeted-alert-label';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly beforeSource: string;
      readonly afterSource: string;
      readonly beforeLocation: PrometheusAlertSourceLocation;
      readonly afterLocation: PrometheusAlertSourceLocation;
    }
  | {
      readonly code: 'unsupported-label-template';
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

export interface PrometheusAlertLabelRetargetResult {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_LABEL_RETARGET_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel?: 'static_tool';
  readonly diagnostics: readonly PrometheusAlertLabelRetargetDiagnostic[];
}

const LIMIT_RULES = 2_000;
const LIMIT_LABELS = 20_000;
const LIMIT_TEXT = 1_024;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,512}$/;
const SIMPLE_LABEL_TEMPLATE = /^\{\{\s*\$labels\.([A-Za-z_][A-Za-z0-9_]{0,127})\s*\}\}$/;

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

type ParsedLabel =
  | { readonly kind: 'literal' }
  | { readonly kind: 'simple'; readonly source: string }
  | { readonly kind: 'unsupported' };

function parseLabel(label: PrometheusAlertLabel): ParsedLabel {
  if (!label.dynamic) return { kind: 'literal' };
  const match = SIMPLE_LABEL_TEMPLATE.exec(label.value);
  if (!match) return { kind: 'unsupported' };
  return { kind: 'simple', source: match[1]! };
}

function diagnosticKey(item: PrometheusAlertLabelRetargetDiagnostic): string {
  return [
    item.file ?? '',
    item.group ?? '',
    item.alert ?? '',
    'label' in item ? item.label : '',
    item.code,
    'side' in item ? item.side : '',
    'beforeSource' in item ? item.beforeSource : '',
    'afterSource' in item ? item.afterSource : '',
  ].join('\0');
}

/**
 * Compare retained alert declarations for labels that switch between simple
 * `{{ $labels.name }}` source copies. Does not infer routing, evaluate PromQL,
 * or execute `promtool`.
 */
export function comparePrometheusAlertLabelRetargets(
  input: PrometheusAlertLabelRetargetInput,
): PrometheusAlertLabelRetargetResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const hasProvenance = input.provenance !== undefined;
  if (hasProvenance) assertProvenance(input.provenance!);

  const before = validateInventory(input.before);
  const after = validateInventory(input.after);
  const provenanceField = hasProvenance ? ({ evidenceLevel: 'static_tool' } as const) : {};

  if (!input.before.complete || !input.after.complete) {
    return {
      validatorVersion: PROMETHEUS_ALERT_LABEL_RETARGET_VERSION,
      status: 'inconclusive',
      ...provenanceField,
      diagnostics: [{ code: 'incomplete-extraction' }],
    };
  }

  const diagnostics: PrometheusAlertLabelRetargetDiagnostic[] = [];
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
    for (const name of [...oldLabels.keys()].sort(order)) {
      const oldLabel = oldLabels.get(name)!;
      const newLabel = newLabels.get(name);
      if (!newLabel) continue;

      const parsedBefore = parseLabel(oldLabel);
      const parsedAfter = parseLabel(newLabel);
      if (parsedBefore.kind === 'unsupported' || parsedAfter.kind === 'unsupported') {
        const afterUnsupported = parsedAfter.kind === 'unsupported';
        diagnostics.push({
          code: 'unsupported-label-template',
          file: rule.file,
          group: rule.group,
          alert: rule.alert,
          label: name,
          location: (afterUnsupported ? newLabel : oldLabel).location,
          side: afterUnsupported ? 'after' : 'before',
        });
      } else if (
        parsedBefore.kind === 'simple' &&
        parsedAfter.kind === 'simple' &&
        parsedBefore.source !== parsedAfter.source
      ) {
        diagnostics.push({
          code: 'retargeted-alert-label',
          file: rule.file,
          group: rule.group,
          alert: rule.alert,
          label: name,
          beforeSource: parsedBefore.source,
          afterSource: parsedAfter.source,
          beforeLocation: oldLabel.location,
          afterLocation: newLabel.location,
        });
      }
    }
  }

  diagnostics.sort((a, b) => order(diagnosticKey(a), diagnosticKey(b)));
  return {
    validatorVersion: PROMETHEUS_ALERT_LABEL_RETARGET_VERSION,
    status: diagnostics.some(
      (item) =>
        item.code === 'incomplete-extraction' ||
        item.code === 'conflicting-rules' ||
        item.code === 'unsupported-label-template',
    )
      ? 'inconclusive'
      : 'complete',
    ...provenanceField,
    diagnostics,
  };
}
