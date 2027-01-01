/** Internal offline evidence for routing labels lost across aggregation revisions. */
export const PROMETHEUS_ALERT_LABEL_AGGREGATION_VERSION = '1.0.0';

export interface PrometheusAlertLabelAggregationRule {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly inputLabels: readonly string[];
  readonly requiredLabels: readonly string[];
  /** Each grouping step retains only the listed labels. Omit or use [] for no steps. */
  readonly grouping?: readonly (readonly string[])[];
  /** Names assigned statically after aggregation. Values are intentionally not accepted. */
  readonly finalLabels: readonly string[];
}

export interface PrometheusAlertLabelAggregationInput {
  readonly before: readonly PrometheusAlertLabelAggregationRule[];
  readonly after: readonly PrometheusAlertLabelAggregationRule[];
}

export type PrometheusAlertLabelAggregationDiagnostic =
  | {
      readonly code: 'missing-routing-label';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly firstLosingStep: 'input' | number;
    }
  | {
      readonly code: 'restored-routing-label';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly firstLosingStep: number;
    }
  | {
      readonly code: 'conflicting-rules';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
    };

export interface PrometheusAlertLabelAggregationResult {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_LABEL_AGGREGATION_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly PrometheusAlertLabelAggregationDiagnostic[];
}

const LIMIT_RULES = 2_000;
const LIMIT_LABELS = 20_000;
const LIMIT_STEPS = 100;
const LIMIT_TEXT = 1_024;
const LABEL = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,512}$/;

function order(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function identity(rule: PrometheusAlertLabelAggregationRule): string {
  return JSON.stringify([rule.file, rule.group, rule.alert]);
}

function validateRules(
  rules: readonly PrometheusAlertLabelAggregationRule[],
): Map<string, PrometheusAlertLabelAggregationRule[]> {
  if (!Array.isArray(rules) || rules.length > LIMIT_RULES)
    throw new Error('invalid or oversized input');
  let count = 0;
  const result = new Map<string, PrometheusAlertLabelAggregationRule[]>();
  for (const rule of rules) {
    if (
      !rule ||
      typeof rule !== 'object' ||
      typeof rule.file !== 'string' ||
      !FILE.test(rule.file) ||
      rule.file.includes('..') ||
      typeof rule.group !== 'string' ||
      rule.group.length === 0 ||
      rule.group.length > LIMIT_TEXT ||
      typeof rule.alert !== 'string' ||
      rule.alert.length === 0 ||
      rule.alert.length > LIMIT_TEXT ||
      !Array.isArray(rule.inputLabels) ||
      !Array.isArray(rule.requiredLabels) ||
      !Array.isArray(rule.finalLabels) ||
      (rule.grouping !== undefined &&
        (!Array.isArray(rule.grouping) || rule.grouping.length > LIMIT_STEPS))
    )
      throw new Error('invalid alert aggregation rule');

    const lists: readonly (readonly string[])[] = [
      rule.inputLabels,
      rule.requiredLabels,
      rule.finalLabels,
      ...(rule.grouping ?? []),
    ];
    for (const names of lists) {
      if (!Array.isArray(names)) throw new Error('invalid alert aggregation rule');
      const seen = new Set<string>();
      for (const name of names) {
        if (++count > LIMIT_LABELS) throw new Error('invalid or oversized input');
        if (typeof name !== 'string' || !LABEL.test(name)) throw new Error('invalid label name');
        if (seen.has(name)) throw new Error('duplicate label');
        seen.add(name);
      }
    }
    const key = identity(rule);
    const matches = result.get(key) ?? [];
    matches.push(rule);
    result.set(key, matches);
  }
  return result;
}

function outputLabels(rule: PrometheusAlertLabelAggregationRule): Set<string> {
  let labels = new Set(rule.inputLabels);
  for (const grouping of rule.grouping ?? []) {
    labels = new Set([...labels].filter((name) => grouping.includes(name)));
  }
  for (const name of rule.finalLabels) labels.add(name);
  return labels;
}

/** Compare normalized label-name sets only; does not parse PromQL or contact Prometheus. */
export function comparePrometheusAlertLabelAggregation(
  input: PrometheusAlertLabelAggregationInput,
): PrometheusAlertLabelAggregationResult {
  if (!input || typeof input !== 'object') throw new Error('invalid input');
  const before = validateRules(input.before);
  const after = validateRules(input.after);
  const diagnostics: PrometheusAlertLabelAggregationDiagnostic[] = [];

  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort(order)) {
    const oldRules = before.get(key) ?? [];
    const newRules = after.get(key) ?? [];
    if (oldRules.length > 1 || newRules.length > 1) {
      const rule = oldRules[0] ?? newRules[0]!;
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
    const oldOutput = outputLabels(oldRule);
    const newOutput = outputLabels(newRule);
    const labels = [...new Set(newRule.requiredLabels)]
      .filter((name) => oldOutput.has(name))
      .sort(order);

    for (const label of labels) {
      if (newOutput.has(label)) {
        let available = new Set(newRule.inputLabels);
        let firstLoss: number | undefined;
        for (let index = 0; index < (newRule.grouping ?? []).length; index++) {
          const grouping = newRule.grouping![index]!;
          if (available.has(label) && !grouping.includes(label)) firstLoss = index + 1;
          available = new Set([...available].filter((name) => grouping.includes(name)));
        }
        if (firstLoss !== undefined && newRule.finalLabels.includes(label)) {
          diagnostics.push({
            code: 'restored-routing-label',
            file: newRule.file,
            group: newRule.group,
            alert: newRule.alert,
            label,
            firstLosingStep: firstLoss,
          });
        }
        continue;
      }

      let available = new Set(newRule.inputLabels);
      let firstLoss: 'input' | number = available.has(label) ? 'input' : 'input';
      if (available.has(label)) {
        for (let index = 0; index < (newRule.grouping ?? []).length; index++) {
          const grouping = newRule.grouping![index]!;
          if (!grouping.includes(label)) {
            firstLoss = index + 1;
            break;
          }
          available = new Set([...available].filter((name) => grouping.includes(name)));
        }
      }
      diagnostics.push({
        code: 'missing-routing-label',
        file: newRule.file,
        group: newRule.group,
        alert: newRule.alert,
        label,
        firstLosingStep: firstLoss,
      });
    }
  }

  diagnostics.sort((a, b) =>
    order(
      `${a.file}\0${a.group}\0${a.alert}\0${'label' in a ? a.label : ''}\0${a.code}`,
      `${b.file}\0${b.group}\0${b.alert}\0${'label' in b ? b.label : ''}\0${b.code}`,
    ),
  );
  return {
    validatorVersion: PROMETHEUS_ALERT_LABEL_AGGREGATION_VERSION,
    status: diagnostics.some((item) => item.code === 'conflicting-rules')
      ? 'inconclusive'
      : 'complete',
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
