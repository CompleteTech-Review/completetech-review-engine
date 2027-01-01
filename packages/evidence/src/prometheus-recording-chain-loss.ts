/** Traces caller-resolved Prometheus recording dependencies without parsing or evaluating PromQL. */
export const PROMETHEUS_RECORDING_CHAIN_LOSS_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const EDGE_LIMIT = 50_000;

export interface PrometheusRecordingChainIdentity {
  readonly ruleset: string;
  readonly group: string;
  readonly kind: 'alert' | 'recording';
  readonly name: string;
}
export interface PrometheusRecordingChainLocation {
  readonly file: string;
  readonly line: number;
}
export type PrometheusRecordingChainDependency =
  | {
      readonly kind: 'local';
      readonly series: string;
      readonly target: PrometheusRecordingChainIdentity;
    }
  | { readonly kind: 'external'; readonly series: string };
export interface PrometheusRecordingChainRule
  extends PrometheusRecordingChainIdentity, PrometheusRecordingChainLocation {
  readonly dependencies: readonly PrometheusRecordingChainDependency[];
}
export type PrometheusRecordingChainInventory =
  | { readonly status: 'complete'; readonly rules: readonly PrometheusRecordingChainRule[] }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };
export interface PrometheusRecordingChainStep extends PrometheusRecordingChainIdentity {
  readonly location: PrometheusRecordingChainLocation;
  readonly series: string;
}
export interface PrometheusRecordingChainAlertLoss {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly alertLocation: PrometheusRecordingChainLocation;
  readonly missingSeries: string;
  readonly chain: readonly PrometheusRecordingChainStep[];
  readonly sourceAttribution: readonly PrometheusRecordingChainLocation[];
}
export interface PrometheusRecordingChainAmbiguity {
  readonly ruleset: string;
  readonly group: string;
  readonly alert: string;
  readonly series: string;
  readonly candidateLocations: readonly PrometheusRecordingChainLocation[];
}
export type PrometheusRecordingChainLossResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_CHAIN_LOSS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly affected: readonly PrometheusRecordingChainAlertLoss[];
      readonly ambiguous: readonly PrometheusRecordingChainAmbiguity[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_CHAIN_LOSS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly affected: readonly [];
      readonly ambiguous: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
function validName(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= 512 &&
    /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/.test(v) &&
    v.split('/').every((p) => p !== '' && p !== '.' && p !== '..')
  );
}
function validFile(v: unknown): v is string {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= 1024 &&
    !v.startsWith('/') &&
    !/^[A-Za-z]:/.test(v) &&
    v.split('/').every((p) => p !== '' && p !== '.' && p !== '..')
  );
}
function identityKey(v: PrometheusRecordingChainIdentity): string {
  return JSON.stringify([v.ruleset, v.group, v.kind, v.name]);
}
function compareIdentity(
  a: PrometheusRecordingChainIdentity,
  b: PrometheusRecordingChainIdentity,
): number {
  return (
    cmp(a.ruleset, b.ruleset) || cmp(a.group, b.group) || cmp(a.kind, b.kind) || cmp(a.name, b.name)
  );
}
function compareLocation(
  a: PrometheusRecordingChainLocation,
  b: PrometheusRecordingChainLocation,
): number {
  return cmp(a.file, b.file) || a.line - b.line;
}
function normalizeIdentity(v: unknown): PrometheusRecordingChainIdentity {
  if (
    !isRecord(v) ||
    !validName(v.ruleset) ||
    !validName(v.group) ||
    (v.kind !== 'alert' && v.kind !== 'recording') ||
    !validName(v.name)
  )
    return invalid();
  return { ruleset: v.ruleset, group: v.group, kind: v.kind, name: v.name };
}
function normalizeInventory(v: unknown): PrometheusRecordingChainInventory {
  if (!isRecord(v)) return invalid();
  if (v.status === 'omitted' || v.status === 'parse_failed') return { status: v.status };
  if (v.status !== 'complete' || !Array.isArray(v.rules) || v.rules.length > RULE_LIMIT)
    return invalid();
  let edgeCount = 0;
  const locations = new Set<string>();
  const rules: PrometheusRecordingChainRule[] = [];
  for (const raw of v.rules) {
    if (
      !isRecord(raw) ||
      !validFile(raw.file) ||
      !Number.isSafeInteger(raw.line) ||
      (raw.line as number) < 1 ||
      !Array.isArray(raw.dependencies)
    )
      return invalid();
    const identity = normalizeIdentity(raw);
    edgeCount += raw.dependencies.length;
    if (edgeCount > EDGE_LIMIT) return invalid();
    const locKey = JSON.stringify([identityKey(identity), raw.file, raw.line]);
    if (locations.has(locKey)) return invalid();
    locations.add(locKey);
    const dependencies: PrometheusRecordingChainDependency[] = [];
    const depKeys = new Set<string>();
    for (const d of raw.dependencies) {
      if (!isRecord(d) || !validName(d.series)) return invalid();
      let dependency: PrometheusRecordingChainDependency;
      if (d.kind === 'external') dependency = { kind: 'external', series: d.series };
      else if (d.kind === 'local') {
        const target = normalizeIdentity(d.target);
        if (target.kind !== 'recording' || target.name !== d.series) return invalid();
        dependency = { kind: 'local', series: d.series, target };
      } else return invalid();
      const key = JSON.stringify(dependency);
      if (depKeys.has(key)) return invalid();
      depKeys.add(key);
      dependencies.push(dependency);
    }
    dependencies.sort(
      (a, b) =>
        cmp(a.series, b.series) ||
        cmp(a.kind, b.kind) ||
        (a.kind === 'local' && b.kind === 'local' ? compareIdentity(a.target, b.target) : 0),
    );
    rules.push({ ...identity, file: raw.file, line: raw.line as number, dependencies });
  }
  return { status: 'complete', rules };
}
interface Indexed {
  byId: Map<string, PrometheusRecordingChainRule[]>;
  bySeries: Map<string, PrometheusRecordingChainRule[]>;
  alerts: Map<string, PrometheusRecordingChainRule[]>;
}
function index(rules: readonly PrometheusRecordingChainRule[]): Indexed {
  const byId = new Map<string, PrometheusRecordingChainRule[]>();
  const bySeries = new Map<string, PrometheusRecordingChainRule[]>();
  const alerts = new Map<string, PrometheusRecordingChainRule[]>();
  for (const r of rules) {
    const ids = byId.get(identityKey(r)) ?? [];
    ids.push(r);
    byId.set(identityKey(r), ids);
    if (r.kind === 'alert') {
      const xs = alerts.get(identityKey(r)) ?? [];
      xs.push(r);
      alerts.set(identityKey(r), xs);
    } else {
      const xs = bySeries.get(r.name) ?? [];
      xs.push(r);
      bySeries.set(r.name, xs);
    }
  }
  return { byId, bySeries, alerts };
}
/** Reports retained alerts whose current, explicitly resolved local dependency path ends at a removed recording rule. */
export function comparePrometheusRecordingChainLoss(input: {
  readonly base: PrometheusRecordingChainInventory;
  readonly head: PrometheusRecordingChainInventory;
}): PrometheusRecordingChainLossResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_RECORDING_CHAIN_LOSS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      affected: [],
      ambiguous: [],
    };
  }
  const before = index(base.rules);
  const after = index(head.rules);
  const affected: PrometheusRecordingChainAlertLoss[] = [];
  const ambiguous: PrometheusRecordingChainAmbiguity[] = [];
  const retained = [...after.alerts.keys()].sort((a, b) =>
    compareIdentity(after.alerts.get(a)![0]!, after.alerts.get(b)![0]!),
  );
  for (const alertKey of retained) {
    const currentAlerts = after.alerts.get(alertKey)!;
    const priorAlerts = before.alerts.get(alertKey);
    if (!priorAlerts || currentAlerts.length !== 1 || priorAlerts.length !== 1) continue;
    const alert = currentAlerts[0]!;
    const alertBase = priorAlerts[0]!;
    // Follow only current local edges that were also resolved locally in base.
    const roots = alert.dependencies
      .filter((d) => d.kind === 'local')
      .sort((a, b) => cmp(a.series, b.series));
    for (const root of roots) {
      const oldRoot = alertBase.dependencies.some(
        (d) =>
          d.kind === 'local' &&
          d.series === root.series &&
          identityKey(d.target) === identityKey(root.target),
      );
      if (!oldRoot) continue;
      const queue: {
        target: PrometheusRecordingChainIdentity;
        path: PrometheusRecordingChainStep[];
        seen: Set<string>;
      }[] = [{ target: root.target, path: [], seen: new Set([identityKey(alert)]) }];
      const found: PrometheusRecordingChainAlertLoss[] = [];
      while (queue.length > 0) {
        const item = queue.shift()!;
        const key = identityKey(item.target);
        if (item.seen.has(key)) continue;
        const candidates = after.byId.get(key) ?? [];
        if (candidates.length === 0) {
          const priorTarget = before.byId.get(key) ?? [];
          if (priorTarget.length !== 1) continue;
          const sourceAttribution = [
            alert,
            ...item.path.map((step) => ({ file: step.location.file, line: step.location.line })),
            priorTarget[0]!,
          ]
            .map((r) => ({ file: r.file, line: r.line }))
            .sort(compareLocation);
          found.push({
            ruleset: alert.ruleset,
            group: alert.group,
            alert: alert.name,
            alertLocation: { file: alert.file, line: alert.line },
            missingSeries: item.target.name,
            chain: item.path,
            sourceAttribution,
          });
          continue;
        }
        if (candidates.length !== 1) {
          ambiguous.push({
            ruleset: alert.ruleset,
            group: alert.group,
            alert: alert.name,
            series: item.target.name,
            candidateLocations: candidates
              .map(({ file, line }) => ({ file, line }))
              .sort(compareLocation),
          });
          continue;
        }
        const rule = candidates[0]!;
        const oldRules = before.byId.get(key) ?? [];
        if (oldRules.length !== 1) continue;
        const step: PrometheusRecordingChainStep = {
          ruleset: rule.ruleset,
          group: rule.group,
          kind: rule.kind,
          name: rule.name,
          location: { file: rule.file, line: rule.line },
          series: rule.name,
        };
        const seen = new Set(item.seen);
        seen.add(key);
        const deps = rule.dependencies
          .filter((d) => d.kind === 'local')
          .sort((a, b) => cmp(a.series, b.series));
        for (const dep of deps) {
          const existed = oldRules[0]!.dependencies.some(
            (d) =>
              d.kind === 'local' &&
              d.series === dep.series &&
              identityKey(d.target) === identityKey(dep.target),
          );
          if (existed) queue.push({ target: dep.target, path: [...item.path, step], seen });
        }
      }
      found.sort(
        (a, b) =>
          a.chain.length - b.chain.length ||
          cmp(a.missingSeries, b.missingSeries) ||
          cmp(JSON.stringify(a.chain), JSON.stringify(b.chain)),
      );
      if (found.length > 0) affected.push(found[0]!);
    }
  }
  const chainCompare = (
    a: PrometheusRecordingChainAlertLoss,
    b: PrometheusRecordingChainAlertLoss,
  ) =>
    compareIdentity(
      { ruleset: a.ruleset, group: a.group, kind: 'alert', name: a.alert },
      { ruleset: b.ruleset, group: b.group, kind: 'alert', name: b.alert },
    ) ||
    cmp(a.missingSeries, b.missingSeries) ||
    a.chain.length - b.chain.length ||
    cmp(JSON.stringify(a.chain), JSON.stringify(b.chain));
  affected.sort(chainCompare);
  const unique: PrometheusRecordingChainAlertLoss[] = [];
  const emitted = new Set<string>();
  for (const finding of affected) {
    const pair = JSON.stringify([
      finding.ruleset,
      finding.group,
      finding.alert,
      finding.missingSeries,
    ]);
    if (!emitted.has(pair)) {
      emitted.add(pair);
      unique.push(finding);
    }
  }
  ambiguous.sort(
    (a, b) =>
      compareIdentity(
        { ruleset: a.ruleset, group: a.group, kind: 'alert', name: a.alert },
        { ruleset: b.ruleset, group: b.group, kind: 'alert', name: b.alert },
      ) || cmp(a.series, b.series),
  );
  return {
    validatorVersion: PROMETHEUS_RECORDING_CHAIN_LOSS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    affected: unique,
    ambiguous,
  };
}
