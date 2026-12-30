/** Compares complete caller-normalized recording-rule inventories without parsing or evaluating PromQL. */
export const PROMETHEUS_RECORDING_RULE_LOSS_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const LABEL_LIMIT = 64;

export interface PrometheusRecordingRuleDeclaration {
  readonly ruleset: string;
  readonly group: string;
  readonly series: string;
  readonly labels: readonly { readonly name: string; readonly value: string }[];
  readonly file: string;
  readonly line: number;
}

export type PrometheusRecordingRuleInventory =
  | { readonly status: 'complete'; readonly rules: readonly PrometheusRecordingRuleDeclaration[] }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface PrometheusRecordingRuleLocation {
  readonly file: string;
  readonly line: number;
}

export interface PrometheusRecordingRuleLoss {
  readonly ruleset: string;
  readonly group: string;
  readonly series: string;
  readonly previousLocations: readonly PrometheusRecordingRuleLocation[];
}

export interface PrometheusRecordingRuleLabelSetChange {
  readonly ruleset: string;
  readonly group: string;
  readonly series: string;
  readonly previousLocations: readonly PrometheusRecordingRuleLocation[];
  readonly currentLocations: readonly PrometheusRecordingRuleLocation[];
}

export interface PrometheusRecordingRuleAmbiguity {
  readonly ruleset: string;
  readonly group: string;
  readonly series: string;
  readonly previousLocations: readonly PrometheusRecordingRuleLocation[];
  readonly currentLocations: readonly PrometheusRecordingRuleLocation[];
}

export type PrometheusRecordingRuleLossResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_RULE_LOSS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly removed: readonly PrometheusRecordingRuleLoss[];
      readonly labelSetChanges: readonly PrometheusRecordingRuleLabelSetChange[];
      readonly ambiguous: readonly PrometheusRecordingRuleAmbiguity[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_RULE_LOSS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly removed: readonly [];
      readonly labelSetChanges: readonly [];
      readonly ambiguous: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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
    value.length > 0 &&
    value.length <= 1024 &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function labelSetKey(labels: readonly { readonly name: string; readonly value: string }[]): string {
  return JSON.stringify([...labels].sort((a, b) => compareText(a.name, b.name)));
}

function normalizeInventory(value: unknown): PrometheusRecordingRuleInventory {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed')
    return { status: value.status };
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();

  const records = new Set<string>();
  const rules: PrometheusRecordingRuleDeclaration[] = [];
  for (const candidate of value.rules) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.ruleset) ||
      !validName(candidate.group) ||
      !validName(candidate.series) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1 ||
      !Array.isArray(candidate.labels) ||
      candidate.labels.length > LABEL_LIMIT
    )
      return invalid();

    const names = new Set<string>();
    const labels: { name: string; value: string }[] = [];
    for (const label of candidate.labels) {
      if (
        !isRecord(label) ||
        typeof label.name !== 'string' ||
        !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(label.name) ||
        typeof label.value !== 'string' ||
        label.value.length > 512 ||
        Array.from(label.value).some((character) => {
          const code = character.codePointAt(0)!;
          return code < 32 || code === 127;
        }) ||
        names.has(label.name)
      )
        return invalid();
      names.add(label.name);
      labels.push({ name: label.name, value: label.value });
    }

    const declaration: PrometheusRecordingRuleDeclaration = {
      ruleset: candidate.ruleset,
      group: candidate.group,
      series: candidate.series,
      labels,
      file: candidate.file,
      line: candidate.line as number,
    };
    const recordKey = JSON.stringify([
      declaration.ruleset,
      declaration.group,
      declaration.series,
      labelSetKey(declaration.labels),
      declaration.file,
      declaration.line,
    ]);
    if (records.has(recordKey)) return invalid();
    records.add(recordKey);
    rules.push(declaration);
  }
  return { status: 'complete', rules };
}

function familyKey(rule: PrometheusRecordingRuleDeclaration): string {
  return JSON.stringify([rule.ruleset, rule.group, rule.series]);
}

function compareLocation(a: PrometheusRecordingRuleLocation, b: PrometheusRecordingRuleLocation) {
  return compareText(a.file, b.file) || a.line - b.line;
}

function locations(
  rules: readonly PrometheusRecordingRuleDeclaration[],
): PrometheusRecordingRuleLocation[] {
  return rules.map(({ file, line }) => ({ file, line })).sort(compareLocation);
}

/** Compares recorded series by group, name and explicit label set; values never appear in output. */
export function comparePrometheusRecordingRuleLoss(input: {
  readonly base: PrometheusRecordingRuleInventory;
  readonly head: PrometheusRecordingRuleInventory;
}): PrometheusRecordingRuleLossResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_RECORDING_RULE_LOSS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      removed: [],
      labelSetChanges: [],
      ambiguous: [],
    };
  }

  const groupByFamily = (rules: readonly PrometheusRecordingRuleDeclaration[]) => {
    const grouped = new Map<string, Map<string, PrometheusRecordingRuleDeclaration[]>>();
    for (const rule of rules) {
      const family = familyKey(rule);
      const series = labelSetKey(rule.labels);
      const labelSets = grouped.get(family) ?? new Map();
      const declarations = labelSets.get(series) ?? [];
      declarations.push(rule);
      labelSets.set(series, declarations);
      grouped.set(family, labelSets);
    }
    return grouped;
  };
  const before = groupByFamily(base.rules);
  const after = groupByFamily(head.rules);
  const removed: PrometheusRecordingRuleLoss[] = [];
  const labelSetChanges: PrometheusRecordingRuleLabelSetChange[] = [];
  const ambiguous: PrometheusRecordingRuleAmbiguity[] = [];

  for (const [family, priorSets] of before) {
    const currentSets = after.get(family);
    if (!currentSets) {
      for (const declarations of priorSets.values()) {
        const first = declarations[0]!;
        removed.push({
          ruleset: first.ruleset,
          group: first.group,
          series: first.series,
          previousLocations: locations(declarations),
        });
      }
      continue;
    }

    const missing = [...priorSets].filter(([key]) => !currentSets.has(key));
    const added = [...currentSets].filter(([key]) => !priorSets.has(key));
    if (missing.length === 0) continue;
    if (missing.length === 1 && added.length === 1) {
      const first = missing[0]![1][0]!;
      labelSetChanges.push({
        ruleset: first.ruleset,
        group: first.group,
        series: first.series,
        previousLocations: locations(missing[0]![1]),
        currentLocations: locations(added[0]![1]),
      });
    } else if (added.length === 0) {
      for (const [, declarations] of missing) {
        const first = declarations[0]!;
        removed.push({
          ruleset: first.ruleset,
          group: first.group,
          series: first.series,
          previousLocations: locations(declarations),
        });
      }
    } else {
      const first = missing[0]![1][0]!;
      ambiguous.push({
        ruleset: first.ruleset,
        group: first.group,
        series: first.series,
        previousLocations: locations(missing.flatMap(([, declarations]) => declarations)),
        currentLocations: locations(added.flatMap(([, declarations]) => declarations)),
      });
    }
  }

  const compareIdentity = (a: { ruleset: string; group: string; series: string }, b: typeof a) =>
    compareText(a.ruleset, b.ruleset) ||
    compareText(a.group, b.group) ||
    compareText(a.series, b.series);
  removed.sort(compareIdentity);
  labelSetChanges.sort(compareIdentity);
  ambiguous.sort(compareIdentity);
  return {
    validatorVersion: PROMETHEUS_RECORDING_RULE_LOSS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    removed,
    labelSetChanges,
    ambiguous,
  };
}
