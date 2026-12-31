/** Finds newly merged normalized alert test instances under selected routing labels. */
export const PROMETHEUS_ALERT_ROUTING_COLLISIONS_VERSION = '1.0.0';

const MAX_CASES = 10_000;
const MAX_ROUTING_LABELS = 100;
const MAX_LABELS_PER_CASE = 64;
const MAX_TEXT = 1_024;
const MAX_GROUPS = 1_000;
const MAX_IDENTITIES_PER_GROUP = 100;
const LABEL_NAME = /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/;
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const invalid = (): never => {
  throw new Error('invalid Prometheus alert routing collision input');
};
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export interface PrometheusAlertRoutingObservation {
  /** Evaluation timestamp from the normalized promtool observation, in integer milliseconds. */
  readonly evaluatedAtMs?: number | undefined;
  /** Evaluated alert labels. A missing property differs from a present empty string. */
  readonly labels?: Readonly<Record<string, string>> | undefined;
}

export interface PrometheusAlertRoutingSide {
  readonly complete: boolean;
  readonly observations: readonly {
    readonly id: string;
    readonly evaluation?: PrometheusAlertRoutingObservation | undefined;
  }[];
}

export interface PrometheusAlertRoutingCollisionsInput {
  readonly before: PrometheusAlertRoutingSide;
  readonly after: PrometheusAlertRoutingSide;
  readonly routingLabels: readonly string[];
}

function validateSide(value: unknown): Map<string, PrometheusAlertRoutingObservation | undefined> {
  if (!record(value) || typeof value.complete !== 'boolean' || !Array.isArray(value.observations))
    return invalid();
  if (value.observations.length > MAX_CASES) return invalid();
  const observations = new Map<string, PrometheusAlertRoutingObservation | undefined>();
  for (const item of value.observations) {
    if (
      !record(item) ||
      typeof item.id !== 'string' ||
      item.id.length === 0 ||
      item.id.length > MAX_TEXT
    )
      return invalid();
    if (observations.has(item.id)) return invalid();
    if (item.evaluation !== undefined) {
      if (!record(item.evaluation)) return invalid();
      const evaluatedAtMs = item.evaluation.evaluatedAtMs;
      const labels = item.evaluation.labels;
      if (
        !Number.isSafeInteger(evaluatedAtMs) ||
        (evaluatedAtMs as number) < 0 ||
        !record(labels) ||
        Object.keys(labels).length > MAX_LABELS_PER_CASE
      )
        return invalid();
      for (const [name, labelValue] of Object.entries(labels)) {
        if (
          !LABEL_NAME.test(name) ||
          typeof labelValue !== 'string' ||
          labelValue.length > MAX_TEXT
        )
          return invalid();
      }
      observations.set(item.id, {
        evaluatedAtMs: evaluatedAtMs as number,
        labels: labels as Record<string, string>,
      });
    } else {
      observations.set(item.id, undefined);
    }
  }
  return observations;
}

function groupingKey(
  observation: PrometheusAlertRoutingObservation,
  routingLabels: readonly string[],
) {
  const labels = observation.labels!;
  return JSON.stringify([
    observation.evaluatedAtMs,
    routingLabels.map((name) =>
      Object.prototype.hasOwnProperty.call(labels, name)
        ? [name, true, labels[name]]
        : [name, false],
    ),
  ]);
}

/**
 * Compares static grouping keys from normalized before/after promtool observations.
 * It does not execute promtool, evaluate PromQL, or make claims about notifications.
 */
export function comparePrometheusAlertRoutingCollisions(
  input: PrometheusAlertRoutingCollisionsInput,
) {
  if (
    !record(input) ||
    !Array.isArray(input.routingLabels) ||
    input.routingLabels.length > MAX_ROUTING_LABELS
  )
    return invalid();
  const routingLabels = new Set<string>();
  for (const name of input.routingLabels) {
    if (typeof name !== 'string' || !LABEL_NAME.test(name) || routingLabels.has(name))
      return invalid();
    routingLabels.add(name);
  }
  const names = [...routingLabels].sort(compare);
  const before = validateSide(input.before);
  const after = validateSide(input.after);
  const allIds = new Set([...before.keys(), ...after.keys()]);
  if (allIds.size > MAX_CASES) return invalid();
  if (
    !input.before.complete ||
    !input.after.complete ||
    before.size !== after.size ||
    [...allIds].some((id) => !before.has(id) || !after.has(id) || !before.get(id) || !after.get(id))
  ) {
    return {
      validatorVersion: PROMETHEUS_ALERT_ROUTING_COLLISIONS_VERSION,
      evidenceCeiling: 'static_tool' as const,
      status: 'incomplete' as const,
      groups: [],
      truncated: false,
    };
  }

  const beforeKeys = new Map<string, string>();
  const afterGroups = new Map<string, string[]>();
  for (const id of allIds) {
    const oldKey = groupingKey(before.get(id)!, names);
    const newKey = groupingKey(after.get(id)!, names);
    beforeKeys.set(id, oldKey);
    const group = afterGroups.get(newKey) ?? [];
    group.push(id);
    afterGroups.set(newKey, group);
  }

  const groups = [...afterGroups.entries()]
    .filter(([, ids]) => ids.length > 1 && new Set(ids.map((id) => beforeKeys.get(id))).size > 1)
    .sort(([a], [b]) => compare(a, b));
  const truncated = groups.length > MAX_GROUPS;
  return {
    validatorVersion: PROMETHEUS_ALERT_ROUTING_COLLISIONS_VERSION,
    evidenceCeiling: 'static_tool' as const,
    status: 'complete' as const,
    groups: groups.slice(0, MAX_GROUPS).map(([key, ids]) => ({
      groupingKey: key,
      identities: ids.sort(compare).slice(0, MAX_IDENTITIES_PER_GROUP),
      identitiesTruncated: ids.length > MAX_IDENTITIES_PER_GROUP,
    })),
    truncated,
  };
}
