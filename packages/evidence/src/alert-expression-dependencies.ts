/** Compares caller-normalized alert dependencies without parsing PromQL or asserting runtime state. */
export const ALERT_EXPRESSION_DEPENDENCIES_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const REFERENCE_LIMIT = 100_000;
const REFERENCES_PER_ALERT_LIMIT = 1_000;

export type AlertMetricReference =
  | { readonly kind: 'recording'; readonly series: string }
  | { readonly kind: 'external'; readonly series: string }
  | { readonly kind: 'unresolved'; readonly selector: string }
  | { readonly kind: 'ambiguous'; readonly series: string };

export interface AlertExpressionRule {
  readonly evaluationScope: string;
  readonly group: string;
  readonly kind: 'alert' | 'recording';
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly series?: string;
  readonly references?: readonly AlertMetricReference[];
}

export type AlertExpressionInventory =
  | { readonly status: 'complete'; readonly rules: readonly AlertExpressionRule[] }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface MissingAlertRecordingSeries {
  readonly evaluationScope: string;
  readonly alert: string;
  readonly alertLocations: readonly { readonly file: string; readonly line: number }[];
  readonly series: string;
  readonly formerProducerLocations: readonly { readonly file: string; readonly line: number }[];
}

export type AlertExpressionDependenciesResult =
  | {
      readonly validatorVersion: typeof ALERT_EXPRESSION_DEPENDENCIES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly missing: readonly MissingAlertRecordingSeries[];
    }
  | {
      readonly validatorVersion: typeof ALERT_EXPRESSION_DEPENDENCIES_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly missing: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (...parts: readonly string[]): string => JSON.stringify(parts);

function validIdentifier(value: unknown): value is string {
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
    value.length <= 1_024 &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeReference(value: unknown): AlertMetricReference {
  if (!isRecord(value)) return invalid();
  if (value.kind === 'recording' || value.kind === 'external' || value.kind === 'ambiguous') {
    if (!validIdentifier(value.series)) return invalid();
    return { kind: value.kind, series: value.series };
  }
  if (
    value.kind === 'unresolved' &&
    typeof value.selector === 'string' &&
    value.selector.length > 0 &&
    value.selector.length <= 2_048
  )
    return { kind: 'unresolved', selector: value.selector };
  return invalid();
}

function normalizeInventory(value: unknown): AlertExpressionInventory {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed')
    return { status: value.status };
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();

  const declarations = new Set<string>();
  const rules: AlertExpressionRule[] = [];
  let referenceCount = 0;
  for (const candidate of value.rules) {
    if (
      !isRecord(candidate) ||
      !validIdentifier(candidate.evaluationScope) ||
      !validIdentifier(candidate.group) ||
      (candidate.kind !== 'alert' && candidate.kind !== 'recording') ||
      !validIdentifier(candidate.name) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1
    )
      return invalid();

    let rule: AlertExpressionRule;
    if (candidate.kind === 'recording') {
      if (!validIdentifier(candidate.series) || candidate.references !== undefined)
        return invalid();
      rule = {
        evaluationScope: candidate.evaluationScope,
        group: candidate.group,
        kind: 'recording',
        name: candidate.name,
        file: candidate.file,
        line: candidate.line as number,
        series: candidate.series,
      };
    } else {
      if (candidate.series !== undefined) return invalid();
      if (
        candidate.references !== undefined &&
        (!Array.isArray(candidate.references) ||
          candidate.references.length > REFERENCES_PER_ALERT_LIMIT)
      )
        return invalid();
      const references = (candidate.references ?? []).map(normalizeReference);
      referenceCount += references.length;
      if (referenceCount > REFERENCE_LIMIT) return invalid();
      rule = {
        evaluationScope: candidate.evaluationScope,
        group: candidate.group,
        kind: 'alert',
        name: candidate.name,
        file: candidate.file,
        line: candidate.line as number,
        references,
      };
    }

    const declarationKey = key(
      rule.evaluationScope,
      rule.group,
      rule.kind,
      rule.name,
      rule.file,
      String(rule.line),
    );
    if (declarations.has(declarationKey)) return invalid();
    declarations.add(declarationKey);
    rules.push(rule);
  }
  return { status: 'complete', rules };
}

function logicalAlertKey(rule: AlertExpressionRule): string {
  return key(rule.evaluationScope, rule.group, rule.name);
}

function producerKey(rule: AlertExpressionRule): string {
  return key(rule.evaluationScope, rule.series!);
}

function compareLocation(
  a: { readonly file: string; readonly line: number },
  b: { readonly file: string; readonly line: number },
): number {
  return compareNames(a.file, b.file) || a.line - b.line;
}

/** Reports missing uniquely produced recording series referenced by retained alerts. */
export function compareAlertExpressionDependencies(input: {
  readonly base: AlertExpressionInventory;
  readonly head: AlertExpressionInventory;
}): AlertExpressionDependenciesResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: ALERT_EXPRESSION_DEPENDENCIES_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      missing: [],
    };
  }

  const baseAlerts = new Map<string, AlertExpressionRule[]>();
  const headAlerts = new Map<string, AlertExpressionRule[]>();
  const baseProducers = new Map<string, AlertExpressionRule[]>();
  const headProducers = new Map<string, AlertExpressionRule[]>();
  for (const rule of base.rules) {
    if (rule.kind === 'alert') {
      const alertRules = baseAlerts.get(logicalAlertKey(rule));
      if (alertRules) alertRules.push(rule);
      else baseAlerts.set(logicalAlertKey(rule), [rule]);
    } else {
      const producers = baseProducers.get(producerKey(rule));
      if (producers) producers.push(rule);
      else baseProducers.set(producerKey(rule), [rule]);
    }
  }
  for (const rule of head.rules) {
    if (rule.kind !== 'alert') continue;
    const alerts = headAlerts.get(logicalAlertKey(rule));
    if (alerts) alerts.push(rule);
    else headAlerts.set(logicalAlertKey(rule), [rule]);
  }
  for (const rule of head.rules) {
    if (rule.kind !== 'recording') continue;
    const producers = headProducers.get(producerKey(rule));
    if (producers) producers.push(rule);
    else headProducers.set(producerKey(rule), [rule]);
  }

  const missing: MissingAlertRecordingSeries[] = [];
  for (const [alertKey, declarations] of baseAlerts) {
    const currentDeclarations = headAlerts.get(alertKey);
    if (!currentDeclarations) continue;
    const first = declarations[0]!;
    const previousReferences = new Set(
      declarations.flatMap((declaration) =>
        (declaration.references ?? [])
          .filter((reference) => reference.kind === 'recording')
          .map(
            (reference) =>
              (reference as Extract<AlertMetricReference, { kind: 'recording' }>).series,
          ),
      ),
    );
    const currentReferences = new Set(
      currentDeclarations.flatMap((declaration) =>
        (declaration.references ?? [])
          .filter((reference) => reference.kind === 'recording')
          .map(
            (reference) =>
              (reference as Extract<AlertMetricReference, { kind: 'recording' }>).series,
          ),
      ),
    );
    const ambiguousReferences = new Set(
      currentDeclarations.flatMap((declaration) =>
        (declaration.references ?? [])
          .filter((reference) => reference.kind === 'ambiguous')
          .map(
            (reference) =>
              (reference as Extract<AlertMetricReference, { kind: 'ambiguous' }>).series,
          ),
      ),
    );
    for (const series of previousReferences) {
      if (!currentReferences.has(series) || ambiguousReferences.has(series)) continue;
      const dependencyKey = key(first.evaluationScope, series);
      const oldProducers = baseProducers.get(dependencyKey) ?? [];
      const newProducers = headProducers.get(dependencyKey) ?? [];
      if (oldProducers.length !== 1 || newProducers.length !== 0) continue;
      missing.push({
        evaluationScope: first.evaluationScope,
        alert: first.name,
        alertLocations: declarations
          .map(({ file, line }) => ({ file, line }))
          .sort(compareLocation),
        series,
        formerProducerLocations: oldProducers
          .map(({ file, line }) => ({ file, line }))
          .sort(compareLocation),
      });
    }
  }
  missing.sort(
    (a, b) =>
      compareNames(a.evaluationScope, b.evaluationScope) ||
      compareNames(a.alert, b.alert) ||
      compareNames(a.series, b.series),
  );
  return {
    validatorVersion: ALERT_EXPRESSION_DEPENDENCIES_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    missing,
  };
}
