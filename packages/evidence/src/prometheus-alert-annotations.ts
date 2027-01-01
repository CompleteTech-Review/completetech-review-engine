/** Compares caller-normalized complete alert inventories without parsing rules or exposing annotation text. */
export const PROMETHEUS_ALERT_ANNOTATIONS_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const ANNOTATION_LIMIT = 100;

export interface PrometheusAlertAnnotation {
  readonly key: string;
  readonly value: string;
}

export interface PrometheusAlertAnnotationRule {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly file: string;
  readonly annotations: readonly PrometheusAlertAnnotation[];
}

export type PrometheusAlertAnnotationInventory =
  | { readonly status: 'complete'; readonly rules: readonly PrometheusAlertAnnotationRule[] }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface PrometheusAlertAnnotationObservation {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly file: string;
  readonly key: string;
}

export type PrometheusAlertAnnotationsResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_ANNOTATIONS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly losses: readonly (PrometheusAlertAnnotationObservation & {
        readonly reason: 'removed' | 'emptied';
      })[];
      readonly edits: readonly PrometheusAlertAnnotationObservation[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_ANNOTATIONS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly losses: readonly [];
      readonly edits: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function validFile(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1024 &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function normalizeInventory(value: unknown): PrometheusAlertAnnotationInventory {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed')
    return { status: value.status };
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();
  const identities = new Set<string>();
  const rules: PrometheusAlertAnnotationRule[] = [];
  for (const item of value.rules) {
    if (
      !isRecord(item) ||
      !validName(item.ruleset) ||
      !validName(item.group) ||
      !validName(item.alert) ||
      !validFile(item.file) ||
      !Array.isArray(item.annotations) ||
      item.annotations.length > ANNOTATION_LIMIT
    )
      return invalid();
    const identity = JSON.stringify([item.ruleset, item.group, item.alert, item.file]);
    if (identities.has(identity)) return invalid();
    identities.add(identity);
    const keys = new Set<string>();
    const annotations: PrometheusAlertAnnotation[] = [];
    for (const annotation of item.annotations) {
      if (
        !isRecord(annotation) ||
        typeof annotation.key !== 'string' ||
        annotation.key.length < 1 ||
        annotation.key.length > 256 ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(annotation.key) ||
        typeof annotation.value !== 'string' ||
        annotation.value.length > 4096 ||
        keys.has(annotation.key)
      )
        return invalid();
      keys.add(annotation.key);
      annotations.push({ key: annotation.key, value: annotation.value });
    }
    rules.push({
      ruleset: item.ruleset,
      group: item.group,
      alert: item.alert,
      file: item.file,
      annotations,
    });
  }
  return { status: 'complete', rules };
}
function logicalKey(rule: PrometheusAlertAnnotationRule): string {
  return JSON.stringify([rule.ruleset, rule.group, rule.alert]);
}
function locationKey(rule: PrometheusAlertAnnotationRule): string {
  return JSON.stringify([rule.ruleset, rule.group, rule.alert, rule.file]);
}
function compareObservation(
  a: PrometheusAlertAnnotationObservation,
  b: PrometheusAlertAnnotationObservation,
): number {
  return (
    compareText(a.ruleset, b.ruleset) ||
    compareText(a.group, b.group) ||
    compareText(a.alert, b.alert) ||
    compareText(a.file, b.file) ||
    compareText(a.key, b.key)
  );
}

/** Reports annotation losses and text edits only for uniquely identified retained alerts. */
export function comparePrometheusAlertAnnotations(input: {
  readonly base: PrometheusAlertAnnotationInventory;
  readonly head: PrometheusAlertAnnotationInventory;
}): PrometheusAlertAnnotationsResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_ALERT_ANNOTATIONS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      losses: [],
      edits: [],
    };
  }
  const count = (rules: readonly PrometheusAlertAnnotationRule[]) => {
    const counts = new Map<string, number>();
    for (const rule of rules) counts.set(logicalKey(rule), (counts.get(logicalKey(rule)) ?? 0) + 1);
    return counts;
  };
  const baseCounts = count(base.rules);
  const headCounts = count(head.rules);
  const headByLocation = new Map(head.rules.map((rule) => [locationKey(rule), rule]));
  const losses: (PrometheusAlertAnnotationObservation & {
    readonly reason: 'removed' | 'emptied';
  })[] = [];
  const edits: PrometheusAlertAnnotationObservation[] = [];
  for (const previous of base.rules) {
    const logical = logicalKey(previous);
    if (baseCounts.get(logical) !== 1 || headCounts.get(logical) !== 1) continue;
    const current = headByLocation.get(locationKey(previous));
    if (!current) continue;
    const currentAnnotations = new Map(current.annotations.map(({ key, value }) => [key, value]));
    for (const annotation of previous.annotations) {
      if (annotation.value.trim() === '') continue;
      const value = currentAnnotations.get(annotation.key);
      const observation = {
        ruleset: previous.ruleset,
        group: previous.group,
        alert: previous.alert,
        file: previous.file,
        key: annotation.key,
      };
      if (value === undefined) losses.push({ ...observation, reason: 'removed' });
      else if (value.trim() === '') losses.push({ ...observation, reason: 'emptied' });
      else if (value !== annotation.value) edits.push(observation);
    }
  }
  losses.sort((a, b) => compareObservation(a, b) || compareText(a.reason, b.reason));
  edits.sort(compareObservation);
  return {
    validatorVersion: PROMETHEUS_ALERT_ANNOTATIONS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    losses,
    edits,
  };
}
