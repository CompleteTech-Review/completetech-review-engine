/** Compares caller-observed recording rule outputs; it never evaluates PromQL or infers output labels. */
export const PROMETHEUS_RULE_OUTPUT_CONFLICTS_VERSION = '1.0.0';

const OBSERVATION_LIMIT = 20_000;
const LABEL_LIMIT = 128;

export interface PrometheusRuleOutputObservation {
  readonly evaluationInstant: string;
  readonly namespace: string;
  readonly metric: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly group: string;
  readonly rule: string;
  readonly file: string;
  readonly line: number;
}

export type PrometheusRuleOutputInventory =
  | {
      readonly status: 'complete';
      readonly observations: readonly PrometheusRuleOutputObservation[];
    }
  | { readonly status: 'omitted' | 'parse_failed' | 'labels_unavailable' };

export interface PrometheusRuleOutputProducer {
  readonly group: string;
  readonly rule: string;
  readonly file: string;
  readonly line: number;
  /** Number of extra identical records from this producer at this output key. */
  readonly repeatedRecords: number;
}

export interface PrometheusRuleOutputConflict {
  readonly namespace: string;
  readonly metric: string;
  readonly evaluationInstant: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly producers: readonly PrometheusRuleOutputProducer[];
}

export type PrometheusRuleOutputConflictResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_RULE_OUTPUT_CONFLICTS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly conflicts: readonly PrometheusRuleOutputConflict[];
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_RULE_OUTPUT_CONFLICTS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('observations' | 'labels')[];
      readonly conflicts: readonly [];
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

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

function validInstant(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value));
}

function normalizeLabels(value: unknown): Readonly<Record<string, string>> {
  if (!isRecord(value)) return invalid();
  const entries = Object.entries(value);
  if (entries.length > LABEL_LIMIT) return invalid();
  const normalized: [string, string][] = [];
  for (const [name, labelValue] of entries.sort(([a], [b]) => compareText(a, b))) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || name.length > 128) return invalid();
    if (typeof labelValue !== 'string' || labelValue.length > 1024) return invalid();
    normalized.push([name, labelValue]);
  }
  return Object.fromEntries(normalized);
}

function normalizeInventory(value: unknown): PrometheusRuleOutputInventory {
  if (!isRecord(value)) return invalid();
  if (
    value.status === 'omitted' ||
    value.status === 'parse_failed' ||
    value.status === 'labels_unavailable'
  )
    return { status: value.status };
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.observations) ||
    value.observations.length > OBSERVATION_LIMIT
  )
    return invalid();

  const observations: PrometheusRuleOutputObservation[] = [];
  for (const candidate of value.observations) {
    if (
      !isRecord(candidate) ||
      !validInstant(candidate.evaluationInstant) ||
      !validName(candidate.namespace) ||
      !validName(candidate.metric) ||
      !validName(candidate.group) ||
      !validName(candidate.rule) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1
    )
      return invalid();
    observations.push({
      evaluationInstant: candidate.evaluationInstant,
      namespace: candidate.namespace,
      metric: candidate.metric,
      labels: normalizeLabels(candidate.labels),
      group: candidate.group,
      rule: candidate.rule,
      file: candidate.file,
      line: candidate.line as number,
    });
  }
  return { status: 'complete', observations };
}

function locationKey(observation: PrometheusRuleOutputObservation): string {
  return JSON.stringify([
    observation.namespace,
    observation.group,
    observation.rule,
    observation.file,
    observation.line,
  ]);
}

function compareProducer(a: PrometheusRuleOutputProducer, b: PrometheusRuleOutputProducer): number {
  return (
    compareText(a.group, b.group) ||
    compareText(a.rule, b.rule) ||
    compareText(a.file, b.file) ||
    a.line - b.line
  );
}

/** Finds competing observed outputs at one caller-selected evaluation instant. */
export function comparePrometheusRuleOutputConflicts(input: {
  readonly evaluationInstant: string;
  readonly outputs: PrometheusRuleOutputInventory;
}): PrometheusRuleOutputConflictResult {
  if (!isRecord(input) || !validInstant(input.evaluationInstant)) return invalid();
  const outputs = normalizeInventory(input.outputs);
  if (outputs.status !== 'complete') {
    const unavailable: ('observations' | 'labels')[] = [];
    if (outputs.status === 'omitted' || outputs.status === 'parse_failed')
      unavailable.push('observations');
    if (outputs.status === 'labels_unavailable') unavailable.push('labels');
    return {
      validatorVersion: PROMETHEUS_RULE_OUTPUT_CONFLICTS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      conflicts: [],
    };
  }

  const grouped = new Map<
    string,
    {
      namespace: string;
      metric: string;
      labels: Readonly<Record<string, string>>;
      producers: Map<
        string,
        { group: string; rule: string; file: string; line: number; repeatedRecords: number }
      >;
    }
  >();
  const selectedMillis = Date.parse(input.evaluationInstant);
  for (const observation of outputs.observations) {
    if (Date.parse(observation.evaluationInstant) !== selectedMillis) continue;
    const labels = Object.fromEntries(
      Object.entries(observation.labels).sort(([a], [b]) => compareText(a, b)),
    );
    const outputKey = JSON.stringify([observation.namespace, observation.metric, labels]);
    let group = grouped.get(outputKey);
    if (!group) {
      group = {
        namespace: observation.namespace,
        metric: observation.metric,
        labels,
        producers: new Map(),
      };
      grouped.set(outputKey, group);
    }
    const producerKey = locationKey(observation);
    const existing = group.producers.get(producerKey);
    if (existing) existing.repeatedRecords += 1;
    else {
      group.producers.set(producerKey, {
        group: observation.group,
        rule: observation.rule,
        file: observation.file,
        line: observation.line,
        repeatedRecords: 0,
      });
    }
  }

  const conflicts: PrometheusRuleOutputConflict[] = [];
  for (const group of grouped.values()) {
    if (group.producers.size < 2) continue;
    conflicts.push({
      namespace: group.namespace,
      metric: group.metric,
      evaluationInstant: input.evaluationInstant,
      labels: group.labels,
      producers: [...group.producers.values()].sort(compareProducer),
    });
  }
  conflicts.sort(
    (a, b) =>
      compareText(a.namespace, b.namespace) ||
      compareText(a.metric, b.metric) ||
      compareText(JSON.stringify(a.labels), JSON.stringify(b.labels)),
  );
  return {
    validatorVersion: PROMETHEUS_RULE_OUTPUT_CONFLICTS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    conflicts,
  };
}
