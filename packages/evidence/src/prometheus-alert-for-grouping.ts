/** Compares caller-normalized grouping dimensions for retained alert rules. */
export const PROMETHEUS_ALERT_GROUPING_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const NAME = /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]{0,511}$/;
const LABEL = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export interface PrometheusAlertGroupingLocation {
  readonly file: string;
  readonly line: number;
}

export type PrometheusAlertGroupingExpression =
  | {
      readonly kind: 'aggregate';
      readonly operator: string;
      readonly input: string;
      readonly grouping: readonly string[];
    }
  | { readonly kind: 'nested' | 'without' | 'unsupported' };

export interface PrometheusAlertGroupingRule {
  readonly group: string;
  readonly alert: string;
  readonly file: string;
  readonly line: number;
  readonly expression: PrometheusAlertGroupingExpression;
}

export interface PrometheusAlertGroupingInventory {
  readonly complete: boolean;
  readonly rules: readonly PrometheusAlertGroupingRule[];
}

export interface PrometheusAlertGroupingChange {
  readonly code: 'grouping-labels-removed';
  readonly group: string;
  readonly alert: string;
  readonly removedLabels: readonly string[];
  readonly before: PrometheusAlertGroupingLocation;
  readonly after: PrometheusAlertGroupingLocation;
}

export type PrometheusAlertGroupingResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_GROUPING_VERSION;
      readonly status: 'compared';
      readonly changes: readonly PrometheusAlertGroupingChange[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_GROUPING_VERSION;
      readonly status: 'inconclusive';
      readonly reasons: readonly (
        | 'inventory-incomplete'
        | 'ambiguous-identity'
        | 'unsupported-expression'
        | 'expression-identity-changed'
      )[];
      readonly changes: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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

function normalizeInventory(value: unknown): PrometheusAlertGroupingInventory {
  if (
    !isRecord(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.rules) ||
    value.rules.length > RULE_LIMIT
  )
    return invalid();
  const rules: PrometheusAlertGroupingRule[] = [];
  const locations = new Set<string>();
  for (const rule of value.rules) {
    if (
      !isRecord(rule) ||
      typeof rule.group !== 'string' ||
      !NAME.test(rule.group) ||
      typeof rule.alert !== 'string' ||
      !NAME.test(rule.alert) ||
      !validFile(rule.file) ||
      !Number.isSafeInteger(rule.line) ||
      (rule.line as number) < 1 ||
      !isRecord(rule.expression)
    )
      return invalid();
    const expression = rule.expression;
    if (expression.kind === 'aggregate') {
      if (
        typeof expression.operator !== 'string' ||
        !NAME.test(expression.operator) ||
        typeof expression.input !== 'string' ||
        expression.input.length === 0 ||
        expression.input.length > 2048 ||
        Array.from(expression.input).some((character) => {
          const code = character.codePointAt(0)!;
          return code < 32 || code === 127;
        }) ||
        !Array.isArray(expression.grouping) ||
        expression.grouping.length > 128
      )
        return invalid();
      const labels = new Set<string>();
      for (const label of expression.grouping) {
        if (typeof label !== 'string' || !LABEL.test(label) || labels.has(label)) return invalid();
        labels.add(label);
      }
    } else if (!['nested', 'without', 'unsupported'].includes(String(expression.kind)))
      return invalid();
    const key = JSON.stringify([rule.group, rule.alert, rule.file, rule.line]);
    if (locations.has(key)) return invalid();
    locations.add(key);
    rules.push(rule as unknown as PrometheusAlertGroupingRule);
  }
  return { complete: value.complete, rules };
}

const identity = (rule: PrometheusAlertGroupingRule): string =>
  JSON.stringify([rule.group, rule.alert]);
const location = (rule: PrometheusAlertGroupingRule): PrometheusAlertGroupingLocation => ({
  file: rule.file,
  line: rule.line,
});

/** Uses normalized rule structure only; it does not parse or evaluate PromQL. */
export function comparePrometheusAlertGrouping(input: {
  readonly before: PrometheusAlertGroupingInventory;
  readonly after: PrometheusAlertGroupingInventory;
}): PrometheusAlertGroupingResult {
  if (!isRecord(input)) return invalid();
  const before = normalizeInventory(input.before);
  const after = normalizeInventory(input.after);
  const reasons = new Set<
    | 'inventory-incomplete'
    | 'ambiguous-identity'
    | 'unsupported-expression'
    | 'expression-identity-changed'
  >();
  if (!before.complete || !after.complete) reasons.add('inventory-incomplete');
  const previous = new Map<string, PrometheusAlertGroupingRule[]>();
  const current = new Map<string, PrometheusAlertGroupingRule[]>();
  for (const rule of before.rules)
    previous.set(identity(rule), [...(previous.get(identity(rule)) ?? []), rule]);
  for (const rule of after.rules)
    current.set(identity(rule), [...(current.get(identity(rule)) ?? []), rule]);
  const changes: PrometheusAlertGroupingChange[] = [];
  for (const [key, oldRules] of previous) {
    const newRules = current.get(key);
    if (!newRules) continue;
    if (oldRules.length !== 1 || newRules.length !== 1) {
      reasons.add('ambiguous-identity');
      continue;
    }
    const oldRule = oldRules[0]!;
    const newRule = newRules[0]!;
    const oldExpr = oldRule.expression;
    const newExpr = newRule.expression;
    if (oldExpr.kind !== 'aggregate' || newExpr.kind !== 'aggregate') {
      reasons.add('unsupported-expression');
      continue;
    }
    if (oldExpr.operator !== newExpr.operator || oldExpr.input !== newExpr.input) {
      reasons.add('expression-identity-changed');
      continue;
    }
    const nextLabels = new Set(newExpr.grouping);
    const removedLabels = oldExpr.grouping.filter((label) => !nextLabels.has(label)).sort(cmp);
    if (removedLabels.length)
      changes.push({
        code: 'grouping-labels-removed',
        group: oldRule.group,
        alert: oldRule.alert,
        removedLabels,
        before: location(oldRule),
        after: location(newRule),
      });
  }
  if (reasons.size)
    return {
      validatorVersion: PROMETHEUS_ALERT_GROUPING_VERSION,
      status: 'inconclusive',
      reasons: [...reasons].sort(cmp),
      changes: [],
    };
  changes.sort((a, b) => cmp(a.group, b.group) || cmp(a.alert, b.alert));
  return { validatorVersion: PROMETHEUS_ALERT_GROUPING_VERSION, status: 'compared', changes };
}
