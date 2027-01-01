/** Compares effective alert labels from decoded Prometheus rule group inventories. */
export const PROMETHEUS_RULE_GROUP_LABELS_VERSION = '1.0.0';

export interface PrometheusRuleGroupLabelLocation {
  readonly line: number;
  readonly column: number;
}
export interface PrometheusRuleGroupLabel {
  readonly name: string;
  readonly value: string;
  readonly dynamic: boolean;
  readonly location: PrometheusRuleGroupLabelLocation;
}
export interface PrometheusRuleGroupAlert {
  readonly alert: string;
  readonly location: PrometheusRuleGroupLabelLocation;
  readonly complete: boolean;
  readonly labels: readonly PrometheusRuleGroupLabel[];
}
export interface PrometheusRuleGroup {
  readonly file: string;
  readonly group: string;
  readonly location: PrometheusRuleGroupLabelLocation;
  readonly complete: boolean;
  readonly labels: readonly PrometheusRuleGroupLabel[];
  readonly alerts: readonly PrometheusRuleGroupAlert[];
}
export interface PrometheusRuleGroupLabelInventory {
  /** Prometheus 3.0 introduced group-level rule labels. */
  readonly profile: string;
  readonly complete: boolean;
  readonly groups: readonly PrometheusRuleGroup[];
}

type Origin = {
  readonly scope: 'group' | 'rule';
  readonly location: PrometheusRuleGroupLabelLocation;
};
export type PrometheusRuleGroupLabelDiagnostic =
  | {
      readonly code: 'removed-effective-label';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly beforeOrigin: Origin;
    }
  | {
      readonly code: 'changed-effective-label';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly beforeOrigin: Origin;
      readonly afterOrigin: Origin;
    }
  | {
      readonly code: 'dynamic-effective-label';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly side: 'before' | 'after';
      readonly origin: Origin;
    }
  | {
      readonly code: 'conflicting-identity';
      readonly file: string;
      readonly group: string;
      readonly alert?: string;
    }
  | {
      readonly code: 'incomplete-extraction';
      readonly file?: string;
      readonly group?: string;
      readonly alert?: string;
    }
  | { readonly code: 'unsupported-profile'; readonly profile: string };

const GROUP_LIMIT = 2_000;
const ALERT_LIMIT = 10_000;
const LABEL_LIMIT = 20_000;
const TEXT_LIMIT = 1_024;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;
const FILE = /^[A-Za-z0-9_./-]{1,512}$/;
const SUPPORTED_PROFILE = 'prometheus-3.0';
const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const invalid = (): never => {
  throw new Error('invalid or oversized input');
};

function location(v: unknown): v is PrometheusRuleGroupLabelLocation {
  return (
    isRecord(v) &&
    Number.isSafeInteger(v.line) &&
    (v.line as number) > 0 &&
    Number.isSafeInteger(v.column) &&
    (v.column as number) > 0
  );
}
function labels(v: unknown, count: { value: number }): readonly PrometheusRuleGroupLabel[] {
  if (!Array.isArray(v) || v.length > 256) return invalid();
  const names = new Set<string>();
  for (const item of v) {
    if (
      ++count.value > LABEL_LIMIT ||
      !isRecord(item) ||
      typeof item.name !== 'string' ||
      !IDENTIFIER.test(item.name) ||
      typeof item.value !== 'string' ||
      item.value.length > TEXT_LIMIT ||
      Array.from(item.value).some((c) => c.codePointAt(0)! < 32 || c.codePointAt(0) === 127) ||
      typeof item.dynamic !== 'boolean' ||
      !location(item.location) ||
      names.has(item.name)
    )
      return invalid();
    names.add(item.name);
  }
  return v as readonly PrometheusRuleGroupLabel[];
}
function validate(v: unknown): PrometheusRuleGroupLabelInventory {
  if (
    !isRecord(v) ||
    typeof v.profile !== 'string' ||
    v.profile.length > 128 ||
    typeof v.complete !== 'boolean' ||
    !Array.isArray(v.groups) ||
    v.groups.length > GROUP_LIMIT
  )
    return invalid();
  const count = { value: 0 };
  let alertCount = 0;
  for (const g of v.groups) {
    if (
      !isRecord(g) ||
      typeof g.file !== 'string' ||
      !FILE.test(g.file) ||
      g.file.includes('..') ||
      typeof g.group !== 'string' ||
      g.group.length < 1 ||
      g.group.length > TEXT_LIMIT ||
      !location(g.location) ||
      typeof g.complete !== 'boolean' ||
      !Array.isArray(g.alerts) ||
      g.alerts.length > ALERT_LIMIT
    )
      return invalid();
    labels(g.labels, count);
    alertCount += g.alerts.length;
    if (alertCount > ALERT_LIMIT) return invalid();
    for (const a of g.alerts) {
      if (
        !isRecord(a) ||
        typeof a.alert !== 'string' ||
        a.alert.length < 1 ||
        a.alert.length > TEXT_LIMIT ||
        !location(a.location) ||
        typeof a.complete !== 'boolean'
      )
        return invalid();
      labels(a.labels, count);
    }
  }
  return v as unknown as PrometheusRuleGroupLabelInventory;
}
function effective(g: PrometheusRuleGroup, a: PrometheusRuleGroupAlert) {
  const result = new Map<string, { value: string; dynamic: boolean; origin: Origin }>();
  for (const item of g.labels)
    result.set(item.name, {
      value: item.value,
      dynamic: item.dynamic,
      origin: { scope: 'group', location: item.location },
    });
  for (const item of a.labels)
    result.set(item.name, {
      value: item.value,
      dynamic: item.dynamic,
      origin: { scope: 'rule', location: item.location },
    });
  return result;
}

/** Compares static effective labels on retained alerts; label values never appear in output. */
export function comparePrometheusRuleGroupLabels(input: {
  readonly before: PrometheusRuleGroupLabelInventory;
  readonly after: PrometheusRuleGroupLabelInventory;
}): {
  readonly validatorVersion: typeof PROMETHEUS_RULE_GROUP_LABELS_VERSION;
  readonly evidenceCeiling: 'static_tool';
  readonly status: 'compared' | 'inconclusive';
  readonly diagnostics: readonly PrometheusRuleGroupLabelDiagnostic[];
} {
  if (!isRecord(input)) return invalid();
  const before = validate(input.before);
  const after = validate(input.after);
  const diagnostics: PrometheusRuleGroupLabelDiagnostic[] = [];
  if (before.profile !== SUPPORTED_PROFILE || after.profile !== SUPPORTED_PROFILE) {
    for (const profile of [
      ...new Set([before.profile, after.profile].filter((p) => p !== SUPPORTED_PROFILE)),
    ].sort(order))
      diagnostics.push({ code: 'unsupported-profile', profile });
  } else if (!before.complete || !after.complete)
    diagnostics.push({ code: 'incomplete-extraction' });
  else {
    const indexGroups = (inventory: PrometheusRuleGroupLabelInventory) => {
      const map = new Map<string, PrometheusRuleGroup[]>();
      for (const g of inventory.groups) {
        const key = JSON.stringify([g.file, g.group]);
        map.set(key, [...(map.get(key) ?? []), g]);
      }
      return map;
    };
    const oldGroups = indexGroups(before);
    const newGroups = indexGroups(after);
    for (const key of [...new Set([...oldGroups.keys(), ...newGroups.keys()])].sort(order)) {
      const olds = oldGroups.get(key) ?? [];
      const news = newGroups.get(key) ?? [];
      const g = olds[0] ?? news[0]!;
      if (olds.length > 1 || news.length > 1) {
        diagnostics.push({ code: 'conflicting-identity', file: g.file, group: g.group });
        continue;
      }
      if (!olds.length || !news.length) continue;
      const oldG = olds[0]!;
      const newG = news[0]!;
      if (!oldG.complete || !newG.complete) {
        diagnostics.push({ code: 'incomplete-extraction', file: g.file, group: g.group });
        continue;
      }
      const indexAlerts = (group: PrometheusRuleGroup) => {
        const map = new Map<string, PrometheusRuleGroupAlert[]>();
        for (const a of group.alerts) map.set(a.alert, [...(map.get(a.alert) ?? []), a]);
        return map;
      };
      const oldAlerts = indexAlerts(oldG);
      const newAlerts = indexAlerts(newG);
      for (const name of [...new Set([...oldAlerts.keys(), ...newAlerts.keys()])].sort(order)) {
        const os = oldAlerts.get(name) ?? [];
        const ns = newAlerts.get(name) ?? [];
        if (os.length > 1 || ns.length > 1) {
          diagnostics.push({
            code: 'conflicting-identity',
            file: g.file,
            group: g.group,
            alert: name,
          });
          continue;
        }
        if (!os.length || !ns.length) continue;
        if (!os[0]!.complete || !ns[0]!.complete) {
          diagnostics.push({
            code: 'incomplete-extraction',
            file: g.file,
            group: g.group,
            alert: name,
          });
          continue;
        }
        const a = effective(oldG, os[0]!);
        const b = effective(newG, ns[0]!);
        for (const label of [...new Set([...a.keys(), ...b.keys()])].sort(order)) {
          const old = a.get(label);
          const current = b.get(label);
          if (old?.dynamic || current?.dynamic) {
            const dynamic = current?.dynamic ? current : old!;
            diagnostics.push({
              code: 'dynamic-effective-label',
              file: g.file,
              group: g.group,
              alert: name,
              label,
              side: current?.dynamic ? 'after' : 'before',
              origin: dynamic.origin,
            });
            continue;
          }
          if (old && !current)
            diagnostics.push({
              code: 'removed-effective-label',
              file: g.file,
              group: g.group,
              alert: name,
              label,
              beforeOrigin: old.origin,
            });
          else if (old && current && old.value !== current.value)
            diagnostics.push({
              code: 'changed-effective-label',
              file: g.file,
              group: g.group,
              alert: name,
              label,
              beforeOrigin: old.origin,
              afterOrigin: current.origin,
            });
        }
      }
    }
  }
  diagnostics.sort((a, b) => order(JSON.stringify(a), JSON.stringify(b)));
  const status = diagnostics.some(
    (d) =>
      d.code === 'unsupported-profile' ||
      d.code === 'incomplete-extraction' ||
      d.code === 'conflicting-identity' ||
      d.code === 'dynamic-effective-label',
  )
    ? 'inconclusive'
    : 'compared';
  return {
    validatorVersion: PROMETHEUS_RULE_GROUP_LABELS_VERSION,
    evidenceCeiling: 'static_tool',
    status,
    diagnostics,
  };
}
