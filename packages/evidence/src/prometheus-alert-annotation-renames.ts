/** Offline evidence for required template reads made unresolved by a rule revision. */
export const PROMETHEUS_ALERT_ANNOTATION_RENAMES_VERSION = '1.0.0';

const ITEM_LIMIT = 10_000;
const READ_LIMIT = 10_000;

export interface PrometheusAnnotationRule {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly file: string;
  readonly line: number;
  readonly annotations: readonly string[];
}

export interface PrometheusAnnotationTemplate {
  readonly receiver: string;
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly reference: string;
  readonly reads: readonly { readonly key: string; readonly optional?: boolean }[];
}

export type PrometheusAnnotationInventory =
  | {
      readonly status: 'complete';
      readonly rules: readonly PrometheusAnnotationRule[];
      readonly templates: readonly PrometheusAnnotationTemplate[];
    }
  | {
      readonly status: 'omitted' | 'parse_failed';
      readonly rules: readonly [];
      readonly templates: readonly [];
    };

export interface PrometheusAnnotationRenameFinding {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly receiver: string;
  readonly reference: string;
  readonly key: string;
  readonly previousLocation: { readonly file: string; readonly line: number };
  readonly currentLocation: { readonly file: string; readonly line: number };
  readonly evidence: 'newly_unresolved_required_read';
}

export type PrometheusAnnotationRenameResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_ANNOTATION_RENAMES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly findings: readonly PrometheusAnnotationRenameFinding[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_ANNOTATION_RENAMES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('before' | 'after')[];
      readonly findings: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const tuple = (...parts: readonly string[]): string => JSON.stringify(parts);
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function name(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function file(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 1024 &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
type Rule = PrometheusAnnotationRule;
type Template = PrometheusAnnotationTemplate;
type Inventory =
  | { status: 'complete'; rules: Rule[]; templates: Template[] }
  | { status: 'omitted' | 'parse_failed' };
function normalize(value: unknown): Inventory {
  if (!record(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed')
    return { status: value.status };
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.rules) ||
    !Array.isArray(value.templates) ||
    value.rules.length > ITEM_LIMIT ||
    value.templates.length > ITEM_LIMIT
  )
    return invalid();
  const rules: Rule[] = [];
  const ruleLocations = new Set<string>();
  for (const item of value.rules) {
    if (
      !record(item) ||
      !name(item.ruleset) ||
      !name(item.group) ||
      !name(item.alert) ||
      !file(item.file) ||
      !Number.isSafeInteger(item.line) ||
      (item.line as number) < 1 ||
      !Array.isArray(item.annotations) ||
      item.annotations.length > READ_LIMIT ||
      !item.annotations.every(name)
    )
      return invalid();
    const locKey = tuple(item.ruleset, item.group, item.alert, item.file, String(item.line));
    if (ruleLocations.has(locKey) || new Set(item.annotations).size !== item.annotations.length)
      return invalid();
    ruleLocations.add(locKey);
    rules.push(item as unknown as Rule);
  }
  const templates: Template[] = [];
  const templateIds = new Set<string>();
  let readCount = 0;
  for (const item of value.templates) {
    if (
      !record(item) ||
      !name(item.receiver) ||
      !name(item.ruleset) ||
      !name(item.group) ||
      !name(item.alert) ||
      !file(item.reference) ||
      !Array.isArray(item.reads)
    )
      return invalid();
    readCount += item.reads.length;
    if (readCount > READ_LIMIT) return invalid();
    const id = tuple(item.receiver, item.ruleset, item.group, item.alert, item.reference);
    if (templateIds.has(id)) return invalid();
    templateIds.add(id);
    const reads = new Set<string>();
    for (const read of item.reads) {
      if (
        !record(read) ||
        !name(read.key) ||
        (read.optional !== undefined && typeof read.optional !== 'boolean')
      )
        return invalid();
      const key = tuple(read.key, String(read.optional === true));
      if (reads.has(key)) return invalid();
      reads.add(key);
    }
    templates.push(item as unknown as Template);
  }
  return { status: 'complete', rules, templates };
}
function ruleMap(rules: readonly Rule[]): Map<string, Rule[]> {
  const result = new Map<string, Rule[]>();
  for (const rule of rules) {
    const key = tuple(rule.ruleset, rule.group, rule.alert);
    const list = result.get(key);
    if (list) list.push(rule);
    else result.set(key, [rule]);
  }
  return result;
}
function binding(template: Template): string {
  return tuple(
    template.receiver,
    template.ruleset,
    template.group,
    template.alert,
    template.reference,
  );
}

/** Compares explicit normalized inventories; template contents and delivery are never evaluated. */
export function comparePrometheusAlertAnnotationRenames(input: {
  readonly before: PrometheusAnnotationInventory;
  readonly after: PrometheusAnnotationInventory;
}): PrometheusAnnotationRenameResult {
  if (!record(input)) return invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  if (before.status !== 'complete' || after.status !== 'complete') {
    const unavailable: ('before' | 'after')[] = [];
    if (before.status !== 'complete') unavailable.push('before');
    if (after.status !== 'complete') unavailable.push('after');
    return {
      validatorVersion: PROMETHEUS_ALERT_ANNOTATION_RENAMES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      findings: [],
    };
  }
  const oldRules = ruleMap(before.rules);
  const newRules = ruleMap(after.rules);
  const oldBindings = new Map(before.templates.map((template) => [binding(template), template]));
  const findings: PrometheusAnnotationRenameFinding[] = [];
  for (const template of after.templates) {
    const identity = tuple(template.ruleset, template.group, template.alert);
    const oldTemplate = oldBindings.get(binding(template));
    if (!oldTemplate) continue;
    const previous = oldRules.get(identity);
    const current = newRules.get(identity);
    if (!previous?.length || !current?.length) continue;
    const previousKeys = new Set(previous.flatMap((rule) => rule.annotations));
    const currentKeys = new Set(current.flatMap((rule) => rule.annotations));
    const previousLocation = [...previous].sort(
      (a, b) => cmp(a.file, b.file) || a.line - b.line,
    )[0]!;
    const currentLocation = [...current].sort((a, b) => cmp(a.file, b.file) || a.line - b.line)[0]!;
    for (const read of template.reads) {
      if (read.optional === true || !previousKeys.has(read.key) || currentKeys.has(read.key))
        continue;
      findings.push({
        ruleset: template.ruleset,
        group: template.group,
        alert: template.alert,
        receiver: template.receiver,
        reference: template.reference,
        key: read.key,
        previousLocation: { file: previousLocation.file, line: previousLocation.line },
        currentLocation: { file: currentLocation.file, line: currentLocation.line },
        evidence: 'newly_unresolved_required_read',
      });
    }
  }
  findings.sort(
    (a, b) =>
      cmp(a.ruleset, b.ruleset) ||
      cmp(a.group, b.group) ||
      cmp(a.alert, b.alert) ||
      cmp(a.receiver, b.receiver) ||
      cmp(a.reference, b.reference) ||
      cmp(a.key, b.key),
  );
  return {
    validatorVersion: PROMETHEUS_ALERT_ANNOTATION_RENAMES_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    findings,
  };
}
