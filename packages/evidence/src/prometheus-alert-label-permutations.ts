import {
  PROMETHEUS_ALERT_LABELS_VERSION,
  comparePrometheusAlertLabels,
  type PrometheusAlertInventory,
  type PrometheusAlertRule,
  type PrometheusAlertSourceLocation,
} from './prometheus-alert-labels.js';

export const PROMETHEUS_ALERT_LABEL_PERMUTATIONS_VERSION = '1.0.0';

export interface PrometheusAlertLabelPermutationsInput {
  readonly before: PrometheusAlertInventory;
  readonly after: PrometheusAlertInventory;
  readonly routingKeys: readonly string[];
}

export interface PrometheusAlertPermutationParticipant {
  readonly file: string;
  readonly group: string;
  readonly alert: string;
  readonly beforeLocation: PrometheusAlertSourceLocation;
  readonly afterLocation: PrometheusAlertSourceLocation;
}

export type PrometheusAlertLabelPermutationDiagnostic =
  | {
      readonly code: 'routing-exchange-cycle';
      readonly participants: readonly PrometheusAlertPermutationParticipant[];
    }
  | {
      readonly code: 'ambiguous-repeated-tuple';
      readonly side: 'before' | 'after';
      readonly locations: readonly PrometheusAlertPermutationParticipant[];
    }
  | {
      readonly code: 'dynamic-routing-label';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
      readonly label: string;
      readonly location: PrometheusAlertSourceLocation;
      readonly side: 'before' | 'after';
    }
  | {
      readonly code: 'conflicting-rules';
      readonly file: string;
      readonly group: string;
      readonly alert: string;
    }
  | {
      readonly code: 'incomplete-extraction';
      readonly file?: string;
      readonly group?: string;
      readonly alert?: string;
    };

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const identity = (rule: PrometheusAlertRule): string =>
  JSON.stringify([rule.file, rule.group, rule.alert]);
const tupleFor = (rule: PrometheusAlertRule, keys: readonly string[]): string | undefined => {
  const labels = new Map(rule.labels.map((label) => [label.name, label]));
  const tuple: [string, string][] = [];
  for (const key of keys) {
    const label = labels.get(key);
    if (!label || label.dynamic) return undefined;
    tuple.push([key, label.value]);
  }
  return JSON.stringify(tuple);
};
const participantOrder = (
  a: PrometheusAlertPermutationParticipant,
  b: PrometheusAlertPermutationParticipant,
) => order(a.file, b.file) || order(a.group, b.group) || order(a.alert, b.alert);

/** Finds deterministic literal routing tuple exchanges in caller-normalized snapshots. */
export function comparePrometheusAlertLabelPermutations(
  input: PrometheusAlertLabelPermutationsInput,
): {
  readonly validatorVersion: typeof PROMETHEUS_ALERT_LABEL_PERMUTATIONS_VERSION;
  readonly labelsVersion: typeof PROMETHEUS_ALERT_LABELS_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly PrometheusAlertLabelPermutationDiagnostic[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    !Array.isArray(input.routingKeys) ||
    input.routingKeys.length > 100
  )
    throw new Error('invalid input');
  comparePrometheusAlertLabels(input);
  const keys = [...input.routingKeys].sort(order);
  if (
    keys.length === 0 ||
    new Set(keys).size !== keys.length ||
    keys.some((key) => !/^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/.test(key))
  )
    throw new Error('invalid routing keys');
  const validate = (inventory: PrometheusAlertInventory): Map<string, PrometheusAlertRule[]> => {
    if (
      !inventory ||
      typeof inventory !== 'object' ||
      typeof inventory.complete !== 'boolean' ||
      !Array.isArray(inventory.rules)
    )
      throw new Error('invalid inventory');
    const grouped = new Map<string, PrometheusAlertRule[]>();
    for (const rule of inventory.rules) {
      if (
        !rule ||
        typeof rule !== 'object' ||
        typeof rule.file !== 'string' ||
        typeof rule.group !== 'string' ||
        typeof rule.alert !== 'string' ||
        !rule.location ||
        !Array.isArray(rule.labels)
      )
        throw new Error('invalid alert rule');
      const id = identity(rule);
      grouped.set(id, [...(grouped.get(id) ?? []), rule]);
    }
    return grouped;
  };
  const before = validate(input.before);
  const after = validate(input.after);
  if (!input.before.complete || !input.after.complete)
    return {
      validatorVersion: PROMETHEUS_ALERT_LABEL_PERMUTATIONS_VERSION,
      labelsVersion: PROMETHEUS_ALERT_LABELS_VERSION,
      status: 'inconclusive',
      diagnostics: [{ code: 'incomplete-extraction' }],
    };

  const diagnostics: PrometheusAlertLabelPermutationDiagnostic[] = [];
  const ids = [...new Set([...before.keys(), ...after.keys()])].sort(order);
  const retained = new Map<
    string,
    {
      old: PrometheusAlertRule;
      next: PrometheusAlertRule;
      oldTuple: string | undefined;
      nextTuple: string | undefined;
    }
  >();
  for (const id of ids) {
    const olds = before.get(id) ?? [];
    const news = after.get(id) ?? [];
    const rule = olds[0] ?? news[0]!;
    if (olds.length > 1 || news.length > 1) {
      diagnostics.push({
        code: 'conflicting-rules',
        file: rule.file,
        group: rule.group,
        alert: rule.alert,
      });
      continue;
    }
    if (!olds.length || !news.length) continue;
    const old = olds[0]!;
    const next = news[0]!;
    if (!old.complete || !next.complete) {
      diagnostics.push({
        code: 'incomplete-extraction',
        file: rule.file,
        group: rule.group,
        alert: rule.alert,
      });
      continue;
    }
    for (const side of ['before', 'after'] as const) {
      const current = side === 'before' ? old : next;
      for (const key of keys) {
        const label = current.labels.find((item) => item.name === key);
        if (label?.dynamic)
          diagnostics.push({
            code: 'dynamic-routing-label',
            file: rule.file,
            group: rule.group,
            alert: rule.alert,
            label: key,
            location: label.location,
            side,
          });
      }
    }
    retained.set(id, { old, next, oldTuple: tupleFor(old, keys), nextTuple: tupleFor(next, keys) });
  }

  const participants = (entry: {
    old: PrometheusAlertRule;
    next: PrometheusAlertRule;
  }): PrometheusAlertPermutationParticipant => ({
    file: entry.old.file,
    group: entry.old.group,
    alert: entry.old.alert,
    beforeLocation: entry.old.location,
    afterLocation: entry.next.location,
  });
  const ambiguousIds = new Set<string>();
  for (const side of ['before', 'after'] as const) {
    const owners = new Map<string, string[]>();
    for (const [id, entry] of retained) {
      const tuple = side === 'before' ? entry.oldTuple : entry.nextTuple;
      if (tuple === undefined) continue;
      owners.set(tuple, [...(owners.get(tuple) ?? []), id]);
    }
    for (const idsForTuple of owners.values()) {
      if (idsForTuple.length < 2) continue;
      idsForTuple.forEach((id) => ambiguousIds.add(id));
      diagnostics.push({
        code: 'ambiguous-repeated-tuple',
        side,
        locations: idsForTuple.map((id) => participants(retained.get(id)!)).sort(participantOrder),
      });
    }
  }

  const oldOwners = new Map<string, string>();
  for (const [id, entry] of retained)
    if (entry.oldTuple !== undefined && !ambiguousIds.has(id)) oldOwners.set(entry.oldTuple, id);
  const edges = new Map<string, string>();
  for (const [id, entry] of retained) {
    if (
      ambiguousIds.has(id) ||
      entry.oldTuple === undefined ||
      entry.nextTuple === undefined ||
      entry.oldTuple === entry.nextTuple
    )
      continue;
    const destinationOwner = oldOwners.get(entry.nextTuple);
    if (destinationOwner) edges.set(id, destinationOwner);
  }
  const visited = new Set<string>();
  for (const start of [...edges.keys()].sort(order)) {
    if (visited.has(start)) continue;
    const path: string[] = [];
    const index = new Map<string, number>();
    let cursor: string | undefined = start;
    while (
      cursor !== undefined &&
      edges.has(cursor) &&
      !visited.has(cursor) &&
      !index.has(cursor)
    ) {
      index.set(cursor, path.length);
      path.push(cursor);
      cursor = edges.get(cursor);
    }
    for (const id of path) visited.add(id);
    if (cursor === undefined || !index.has(cursor)) continue;
    const cycle = path.slice(index.get(cursor)!).map((id) => retained.get(id)!);
    if (cycle.length < 2) continue;
    const cycleParticipants = cycle.map(participants).sort(participantOrder);
    diagnostics.push({ code: 'routing-exchange-cycle', participants: cycleParticipants });
  }

  diagnostics.sort((a, b) => order(a.code, b.code) || order(JSON.stringify(a), JSON.stringify(b)));
  return {
    validatorVersion: PROMETHEUS_ALERT_LABEL_PERMUTATIONS_VERSION,
    labelsVersion: PROMETHEUS_ALERT_LABELS_VERSION,
    status: diagnostics.some((item) => item.code !== 'routing-exchange-cycle')
      ? 'inconclusive'
      : 'complete',
    diagnostics,
  };
}
