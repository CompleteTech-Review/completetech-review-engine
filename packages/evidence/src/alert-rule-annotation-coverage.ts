/** Checks caller-normalized annotation keys against explicit template requirements; no parsing or evaluation. */
export const ALERT_RULE_ANNOTATION_COVERAGE_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const KEY_LIMIT = 1_000;
const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export interface AlertRuleAnnotationDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: 'alert' | 'recording';
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly annotationKeys: readonly string[];
}
export type AlertRuleAnnotationInventory =
  | { readonly status: 'complete'; readonly rules: readonly AlertRuleAnnotationDeclaration[] }
  | { readonly status: 'omitted' | 'parse_failed' };
export interface AlertTemplateRequirement {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly template: string;
  readonly file: string;
  readonly line: number;
  readonly requiredKeys: readonly string[];
  readonly dynamic?: boolean;
}
export type AlertTemplateInventory =
  | { readonly status: 'complete'; readonly requirements: readonly AlertTemplateRequirement[] }
  | { readonly status: 'omitted' | 'incomplete' };
export interface AlertRuleAnnotationLocation {
  readonly file: string;
  readonly line: number;
}
export interface MissingAlertAnnotation {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly key: string;
  readonly declarationLocations: readonly AlertRuleAnnotationLocation[];
  readonly consumerLocations: readonly AlertRuleAnnotationLocation[];
}
export interface InconclusiveAlertAnnotation {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly template: string;
  readonly reason: 'missing-producer' | 'dynamic-reference' | 'ambiguous-duplicate-identity';
  readonly declarationLocations: readonly AlertRuleAnnotationLocation[];
  readonly consumerLocations: readonly AlertRuleAnnotationLocation[];
}
export type AlertRuleAnnotationCoverageResult =
  | {
      readonly validatorVersion: typeof ALERT_RULE_ANNOTATION_COVERAGE_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly missing: readonly MissingAlertAnnotation[];
      readonly inconclusive: readonly InconclusiveAlertAnnotation[];
    }
  | {
      readonly validatorVersion: typeof ALERT_RULE_ANNOTATION_COVERAGE_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head' | 'templates')[];
      readonly missing: readonly [];
      readonly inconclusive: readonly [];
    };

type Rule = {
  ruleset: string;
  group: string;
  name: string;
  file: string;
  line: number;
  annotationKeys: readonly string[];
};
type Requirement = AlertTemplateRequirement;
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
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
function locationKey(rule: {
  ruleset: string;
  group: string;
  kind: string;
  name: string;
  file: string;
  line: number;
}): string {
  return JSON.stringify([rule.ruleset, rule.group, rule.kind, rule.name, rule.file, rule.line]);
}
function identityKey(rule: { ruleset: string; group: string; name: string }): string {
  return JSON.stringify([rule.ruleset, rule.group, rule.name]);
}
function compareLocation(a: AlertRuleAnnotationLocation, b: AlertRuleAnnotationLocation): number {
  return compareNames(a.file, b.file) || a.line - b.line;
}
function locations(
  rules: readonly { file: string; line: number }[],
): AlertRuleAnnotationLocation[] {
  return rules.map(({ file, line }) => ({ file, line })).sort(compareLocation);
}
function normalizeRules(
  value: unknown,
): { status: 'complete'; rules: Map<string, Rule[]> } | { status: 'omitted' | 'parse_failed' } {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed')
    return { status: value.status };
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();
  const locationsSeen = new Set<string>();
  const rules = new Map<string, Rule[]>();
  for (const item of value.rules) {
    if (
      !isRecord(item) ||
      !validName(item.ruleset) ||
      !validName(item.group) ||
      !validName(item.name) ||
      !validFile(item.file) ||
      !Number.isSafeInteger(item.line) ||
      (item.line as number) < 1 ||
      (item.kind !== 'alert' && item.kind !== 'recording') ||
      !Array.isArray(item.annotationKeys) ||
      item.annotationKeys.length > KEY_LIMIT ||
      item.annotationKeys.some((key) => !validName(key))
    )
      return invalid();
    if (new Set(item.annotationKeys).size !== item.annotationKeys.length) return invalid();
    const locKey = locationKey(item as unknown as Parameters<typeof locationKey>[0]);
    if (locationsSeen.has(locKey)) return invalid();
    locationsSeen.add(locKey);
    if (item.kind !== 'alert') continue;
    const rule = item as unknown as Rule;
    const key = identityKey(rule);
    const list = rules.get(key);
    if (list) list.push(rule);
    else rules.set(key, [rule]);
  }
  return { status: 'complete', rules };
}
function normalizeTemplates(
  value: unknown,
): { status: 'complete'; requirements: Requirement[] } | { status: 'omitted' | 'incomplete' } {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'incomplete') return { status: value.status };
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.requirements) ||
    value.requirements.length > RULE_LIMIT
  )
    return invalid();
  const requirements: Requirement[] = [];
  for (const item of value.requirements) {
    if (
      !isRecord(item) ||
      !validName(item.ruleset) ||
      !validName(item.group) ||
      !validName(item.alert) ||
      !validName(item.template) ||
      !validFile(item.file) ||
      !Number.isSafeInteger(item.line) ||
      (item.line as number) < 1 ||
      !Array.isArray(item.requiredKeys) ||
      item.requiredKeys.length > KEY_LIMIT ||
      item.requiredKeys.some((key) => !validName(key)) ||
      (item.dynamic !== undefined && typeof item.dynamic !== 'boolean')
    )
      return invalid();
    if (new Set(item.requiredKeys).size !== item.requiredKeys.length) return invalid();
    requirements.push(item as unknown as Requirement);
  }
  return { status: 'complete', requirements };
}
function compareOutput(
  a: { ruleset: string; group: string; alert: string; key?: string; template?: string },
  b: { ruleset: string; group: string; alert: string; key?: string; template?: string },
): number {
  return (
    compareNames(a.ruleset, b.ruleset) ||
    compareNames(a.group, b.group) ||
    compareNames(a.alert, b.alert) ||
    compareNames(a.key ?? '', b.key ?? '') ||
    compareNames(a.template ?? '', b.template ?? '')
  );
}

/** Reports only required annotation keys present before and absent after for retained, uniquely declared alerts. */
export function compareAlertRuleAnnotationCoverage(input: {
  readonly base: AlertRuleAnnotationInventory;
  readonly head: AlertRuleAnnotationInventory;
  readonly templates: AlertTemplateInventory;
}): AlertRuleAnnotationCoverageResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeRules(input.base);
  const head = normalizeRules(input.head);
  const templates = normalizeTemplates(input.templates);
  if (base.status !== 'complete' || head.status !== 'complete' || templates.status !== 'complete') {
    const unavailable: ('base' | 'head' | 'templates')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    if (templates.status !== 'complete') unavailable.push('templates');
    return {
      validatorVersion: ALERT_RULE_ANNOTATION_COVERAGE_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      missing: [],
      inconclusive: [],
    };
  }
  const missing: MissingAlertAnnotation[] = [];
  const inconclusive: InconclusiveAlertAnnotation[] = [];
  const templateCounts = new Map<string, number>();
  for (const requirement of templates.requirements) {
    const key = JSON.stringify([
      requirement.ruleset,
      requirement.group,
      requirement.alert,
      requirement.template,
    ]);
    templateCounts.set(key, (templateCounts.get(key) ?? 0) + 1);
  }
  for (const requirement of templates.requirements) {
    const key = identityKey({
      ruleset: requirement.ruleset,
      group: requirement.group,
      name: requirement.alert,
    });
    const before = base.rules.get(key) ?? [];
    const after = head.rules.get(key) ?? [];
    const consumerLocations = [{ file: requirement.file, line: requirement.line }];
    let reason: InconclusiveAlertAnnotation['reason'] | undefined;
    if (requirement.dynamic) reason = 'dynamic-reference';
    else if (after.length === 0) reason = 'missing-producer';
    else if (
      before.length > 1 ||
      after.length > 1 ||
      (templateCounts.get(
        JSON.stringify([
          requirement.ruleset,
          requirement.group,
          requirement.alert,
          requirement.template,
        ]),
      ) ?? 0) > 1
    )
      reason = 'ambiguous-duplicate-identity';
    if (reason) {
      inconclusive.push({
        ruleset: requirement.ruleset,
        group: requirement.group,
        alert: requirement.alert,
        template: requirement.template,
        reason,
        declarationLocations: locations(after),
        consumerLocations,
      });
      continue;
    }
    const oldKeys = new Set(before[0]?.annotationKeys ?? []);
    const newKeys = new Set(after[0]?.annotationKeys ?? []);
    for (const requiredKey of requirement.requiredKeys) {
      if (oldKeys.has(requiredKey) && !newKeys.has(requiredKey))
        missing.push({
          ruleset: requirement.ruleset,
          group: requirement.group,
          alert: requirement.alert,
          key: requiredKey,
          declarationLocations: locations(after),
          consumerLocations,
        });
    }
  }
  missing.sort(compareOutput);
  inconclusive.sort(compareOutput);
  return {
    validatorVersion: ALERT_RULE_ANNOTATION_COVERAGE_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    missing,
    inconclusive,
  };
}
