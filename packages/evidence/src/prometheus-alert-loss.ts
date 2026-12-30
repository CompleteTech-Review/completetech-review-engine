/** Compares complete caller-normalized Prometheus inventories; it does not parse rules or prove provenance. */
export const PROMETHEUS_ALERT_LOSS_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;

export interface PrometheusRuleDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: 'alert' | 'recording';
  readonly name: string;
  readonly file: string;
  readonly line: number;
}

export type PrometheusRuleInventory =
  | { readonly status: 'complete'; readonly rules: readonly PrometheusRuleDeclaration[] }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface PrometheusAlertLoss {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly previousLocations: readonly { readonly file: string; readonly line: number }[];
}

export type PrometheusAlertLossResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_LOSS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly disappeared: readonly PrometheusAlertLoss[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_LOSS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly disappeared: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareNames = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 512 &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validFile(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 1024 &&
    value.length > 0 &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizeInventory(value: unknown): PrometheusRuleInventory {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed')
    return { status: value.status };
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();

  const locations = new Set<string>();
  const rules: PrometheusRuleDeclaration[] = [];
  for (const candidate of value.rules) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.ruleset) ||
      !validName(candidate.group) ||
      (candidate.kind !== 'alert' && candidate.kind !== 'recording') ||
      !validName(candidate.name) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1
    )
      return invalid();

    const declaration = candidate as unknown as PrometheusRuleDeclaration;
    const locationKey = JSON.stringify([
      declaration.ruleset,
      declaration.group,
      declaration.kind,
      declaration.name,
      declaration.file,
      declaration.line,
    ]);
    if (locations.has(locationKey)) return invalid();
    locations.add(locationKey);
    rules.push(declaration);
  }
  return { status: 'complete', rules };
}

function logicalKey(rule: PrometheusRuleDeclaration): string {
  return JSON.stringify([rule.ruleset, rule.group, rule.kind, rule.name]);
}

function compareLocation(
  a: { readonly file: string; readonly line: number },
  b: { readonly file: string; readonly line: number },
): number {
  return compareNames(a.file, b.file) || a.line - b.line;
}

/** Reports alert definitions absent from the complete head inventory after their last declaration disappears. */
export function comparePrometheusAlertLoss(input: {
  readonly base: PrometheusRuleInventory;
  readonly head: PrometheusRuleInventory;
}): PrometheusAlertLossResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_ALERT_LOSS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      disappeared: [],
    };
  }

  const current = new Set(head.rules.map(logicalKey));
  const previous = new Map<string, PrometheusRuleDeclaration[]>();
  for (const rule of base.rules) {
    if (rule.kind !== 'alert') continue;
    const key = logicalKey(rule);
    const declarations = previous.get(key);
    if (declarations) declarations.push(rule);
    else previous.set(key, [rule]);
  }

  const disappeared: PrometheusAlertLoss[] = [];
  for (const [key, declarations] of previous) {
    if (current.has(key)) continue;
    const first = declarations[0]!;
    const previousLocations = declarations
      .map(({ file, line }) => ({ file, line }))
      .sort(compareLocation);
    disappeared.push({
      ruleset: first.ruleset,
      group: first.group,
      alert: first.name,
      previousLocations,
    });
  }
  disappeared.sort(
    (a, b) =>
      compareNames(a.ruleset, b.ruleset) ||
      compareNames(a.group, b.group) ||
      compareNames(a.alert, b.alert),
  );
  return {
    validatorVersion: PROMETHEUS_ALERT_LOSS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    disappeared,
  };
}
