import type {
  PrometheusAlertRule,
  PrometheusAlertSourceLocation,
} from './prometheus-alert-labels.js';
import type { PrometheusOperandLabelSet } from './prometheus-vector-match-labels.js';
import { assertProvenance, unsafeCharacters, type TrustedToolProvenance } from './sarif.js';

export const PROMETHEUS_ALERT_TEMPLATE_LABEL_LOSS_VERSION = '1.0.0';

type Identity = Pick<PrometheusAlertRule, 'file' | 'group' | 'alert'>;

interface Annotation {
  readonly key: string;
  readonly value: string;
  readonly location: PrometheusAlertSourceLocation;
}

export interface PrometheusAlertTemplateLabelRule extends Identity {
  readonly complete: boolean;
  /** Expression output at expansion time, excluding configured alert labels. */
  readonly outputLabels: PrometheusOperandLabelSet;
  readonly annotations: readonly Annotation[];
}

interface Inventory {
  readonly complete: boolean;
  readonly rules: readonly PrometheusAlertTemplateLabelRule[];
}

export type PrometheusAlertTemplateLabelLossDiagnostic =
  | { readonly code: 'incomplete-inventory' }
  | (Identity & { readonly code: 'incomplete-extraction' | 'incomplete-output-labels' })
  | (Identity & {
      readonly code: 'unsupported-template';
      readonly annotation: string;
      readonly side: 'before' | 'after';
      readonly location: PrometheusAlertSourceLocation;
    })
  | (Identity & {
      readonly code: 'lost-template-label';
      readonly annotation: string;
      readonly label: string;
      readonly beforeLocation: PrometheusAlertSourceLocation;
      readonly afterLocation: PrometheusAlertSourceLocation;
    });

const MAX_RULES = 2_000;
const MAX_ANNOTATIONS = 20_000;
const MAX_TEMPLATE_LENGTH = 4_096;
const MAX_LABELS = 256;
const MAX_DIAGNOSTICS = 10_000;
const FILE = /^[A-Za-z0-9_./-]{1,512}$/;
const LABEL = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/;
const ACTION = /^[ \t\r\n]*\$(?:value|labels\.([A-Za-z_][A-Za-z0-9_]{0,255}))[ \t\r\n]*$/;

function invalid(): never {
  throw new Error('invalid Prometheus alert template label loss input');
}

function validFile(value: string): boolean {
  return (
    typeof value === 'string' &&
    FILE.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validName(value: string): boolean {
  return (
    typeof value === 'string' && value.length <= 1024 && !!value.trim() && !unsafeCharacters(value)
  );
}

function outputSet(output: PrometheusOperandLabelSet): Set<string> | undefined {
  if (output?.status === 'incomplete' || output?.status === 'dynamic') return undefined;
  if (
    output?.status !== 'complete' ||
    !Array.isArray(output.labels) ||
    output.labels.length > MAX_LABELS
  )
    return invalid();
  const labels = new Set<string>();
  for (const name of output.labels) {
    if (typeof name !== 'string' || !LABEL.test(name) || labels.has(name)) return invalid();
    labels.add(name);
  }
  return labels;
}

interface IndexedRule {
  identity: Identity;
  complete: boolean;
  output: Set<string> | undefined;
  annotations: Map<string, Annotation>;
}

function indexInventory(inventory: Inventory): Map<string, IndexedRule> {
  if (
    typeof inventory?.complete !== 'boolean' ||
    !Array.isArray(inventory.rules) ||
    inventory.rules.length > MAX_RULES
  )
    return invalid();
  const rules = new Map<string, IndexedRule>();
  let count = 0;
  for (const rule of inventory.rules) {
    if (
      !validFile(rule?.file) ||
      !validName(rule.group) ||
      !validName(rule.alert) ||
      typeof rule.complete !== 'boolean' ||
      !Array.isArray(rule.annotations)
    )
      return invalid();
    const { file, group, alert, complete } = rule;
    const key = [file, group, alert].join('\0');
    if (rules.has(key)) return invalid();
    const annotations = new Map<string, Annotation>();
    for (const item of rule.annotations) {
      if (
        ++count > MAX_ANNOTATIONS ||
        typeof item?.key !== 'string' ||
        !LABEL.test(item.key) ||
        annotations.has(item.key) ||
        typeof item.value !== 'string' ||
        item.value.length > MAX_TEMPLATE_LENGTH ||
        !Number.isSafeInteger(item.location?.line) ||
        item.location.line < 1 ||
        !Number.isSafeInteger(item.location.column) ||
        item.location.column < 1
      )
        return invalid();
      const { line, column } = item.location;
      annotations.set(item.key, { key: item.key, value: item.value, location: { line, column } });
    }
    rules.set(key, {
      identity: { file, group, alert },
      complete,
      output: outputSet(rule.outputLabels),
      annotations,
    });
  }
  return rules;
}

// Validate whole actions. Any unsupported action can change how the rest of the template expands.
function references(value: string): Set<string> | undefined {
  const names = new Set<string>();
  let start = value.indexOf('{{');
  while (start !== -1) {
    const end = value.indexOf('}}', start + 2);
    if (end === -1) return undefined;
    const match = ACTION.exec(value.slice(start + 2, end));
    if (!match) return undefined;
    if (match[1]) names.add(match[1]);
    start = value.indexOf('{{', end + 2);
  }
  return names;
}

/** Compare retained annotation references without evaluating PromQL or rendering templates. */
export function comparePrometheusAlertTemplateLabelLoss(input: {
  readonly before: Inventory;
  readonly after: Inventory;
  readonly provenance?: TrustedToolProvenance;
}): {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_TEMPLATE_LABEL_LOSS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly evidenceLevel?: 'static_tool';
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly PrometheusAlertTemplateLabelLossDiagnostic[];
} {
  if (!input) return invalid();
  const { provenance } = input;
  if (provenance !== undefined) assertProvenance(provenance);
  const metadata = {
    validatorVersion: PROMETHEUS_ALERT_TEMPLATE_LABEL_LOSS_VERSION,
    evidenceCeiling: 'static_tool',
    ...(provenance !== undefined ? { evidenceLevel: 'static_tool' as const } : {}),
  } as const;
  const before = indexInventory(input.before);
  const after = indexInventory(input.after);
  if (!input.before.complete || !input.after.complete) {
    return { ...metadata, status: 'inconclusive', diagnostics: [{ code: 'incomplete-inventory' }] };
  }

  const diagnostics: PrometheusAlertTemplateLabelLossDiagnostic[] = [];
  function report(item: PrometheusAlertTemplateLabelLossDiagnostic) {
    if (diagnostics.length >= MAX_DIAGNOSTICS) return invalid();
    diagnostics.push(item);
  }

  for (const id of [...before.keys()].sort()) {
    const previous = before.get(id)!;
    const current = after.get(id);
    if (!current) continue;
    const { identity } = previous;
    if (!previous.complete || !current.complete) {
      report({ ...identity, code: 'incomplete-extraction' });
      continue;
    }
    if (!previous.output || !current.output) {
      report({ ...identity, code: 'incomplete-output-labels' });
      continue;
    }
    for (const annotation of [...previous.annotations.keys()].sort()) {
      const old = previous.annotations.get(annotation)!;
      const next = current.annotations.get(annotation);
      if (!next) continue;
      const oldRefs = references(old.value);
      const newRefs = references(next.value);
      if (!oldRefs || !newRefs) {
        if (!oldRefs)
          report({
            ...identity,
            code: 'unsupported-template',
            annotation,
            side: 'before',
            location: old.location,
          });
        if (!newRefs)
          report({
            ...identity,
            code: 'unsupported-template',
            annotation,
            side: 'after',
            location: next.location,
          });
        continue;
      }
      for (const label of [...newRefs].sort()) {
        if (oldRefs.has(label) && previous.output.has(label) && !current.output.has(label)) {
          report({
            ...identity,
            code: 'lost-template-label',
            annotation,
            label,
            beforeLocation: old.location,
            afterLocation: next.location,
          });
        }
      }
    }
  }
  return {
    ...metadata,
    status: diagnostics.some((item) => item.code !== 'lost-template-label')
      ? 'inconclusive'
      : 'complete',
    diagnostics,
  };
}
