import { assertProvenance, type TrustedToolProvenance } from './sarif.js';

/**
 * Internal offline comparison that traces alerts naming an existing recording rule
 * whose exact equality matchers newly rule out every complete candidate producer.
 * Does not parse or evaluate arbitrary PromQL, run promtool, or claim live alert failure.
 */
export const PROMETHEUS_RECORDING_LABEL_JOIN_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const LABEL_LIMIT = 64;
const MATCHER_LIMIT = 64;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9_:@][A-Za-z0-9_:@./-]*$/;
const LABEL_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

export interface PrometheusRuleLocation {
  readonly file: string;
  readonly line: number;
}

export interface PrometheusConstantLabel {
  readonly name: string;
  readonly value: string;
}

export type PrometheusLabelValueMatcher =
  | { readonly op: '='; readonly name: string; readonly value: string }
  | { readonly op: '!=' | '=~' | '!~'; readonly name: string };

export interface PrometheusRecordingRuleObservation {
  readonly group: string;
  readonly rule: string;
  readonly metric: string;
  readonly labels: readonly PrometheusConstantLabel[];
  readonly labelsComplete: boolean;
  readonly location: PrometheusRuleLocation;
}

export interface PrometheusAlertRuleObservation {
  readonly group: string;
  readonly rule: string;
  readonly metric: string | null;
  readonly matchers: readonly PrometheusLabelValueMatcher[];
  readonly selectorComplete: boolean;
  readonly location: PrometheusRuleLocation;
}

export type PrometheusRecordingLabelJoinInventory =
  | {
      readonly status: 'complete';
      readonly recordings: readonly PrometheusRecordingRuleObservation[];
      readonly alerts: readonly PrometheusAlertRuleObservation[];
    }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export interface PrometheusRecordingLabelJoinInput {
  readonly base: PrometheusRecordingLabelJoinInventory;
  readonly head: PrometheusRecordingLabelJoinInventory;
  /** Optional trusted tool provenance; `evidenceLevel: 'static_tool'` is only set when valid provenance is supplied. */
  readonly provenance?: TrustedToolProvenance;
}

export interface PrometheusRecordingLabelJoinContradiction {
  readonly code: 'contradictory-recording-label-join';
  readonly group: string;
  readonly rule: string;
  readonly metric: string;
  readonly conflictingLabels: readonly string[];
  readonly alertLocations: {
    readonly base: PrometheusRuleLocation;
    readonly head: PrometheusRuleLocation;
  };
  readonly producerLocations: readonly PrometheusRuleLocation[];
}

export type PrometheusRecordingLabelJoinResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_LABEL_JOIN_VERSION;
      readonly status: 'compared';
      readonly evidenceLevel?: 'static_tool';
      readonly contradictions: readonly PrometheusRecordingLabelJoinContradiction[];
      readonly skippedIncomplete: number;
      readonly skippedNonExactMatchers: number;
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_LABEL_JOIN_VERSION;
      readonly status: 'incomplete';
      readonly evidenceLevel?: 'static_tool';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly contradictions: readonly [];
      readonly skippedIncomplete: 0;
      readonly skippedNonExactMatchers: 0;
    };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasUnsafeControlOrSurrogate(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127 || (code >= 0xd800 && code <= 0xdfff)) return true;
  }
  return false;
}

function validName(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 512 &&
    IDENTIFIER_PATTERN.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validLabelName(value: unknown): value is string {
  return typeof value === 'string' && LABEL_NAME_PATTERN.test(value);
}

function validLabelValue(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && !hasUnsafeControlOrSurrogate(value);
}

function validLocation(value: unknown): value is PrometheusRuleLocation {
  if (!isRecord(value)) return false;
  const { file, line } = value;
  if (
    typeof file !== 'string' ||
    file.length === 0 ||
    file.length > 1024 ||
    file.startsWith('/') ||
    /^[A-Za-z]:/.test(file) ||
    hasUnsafeControlOrSurrogate(file) ||
    !file.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  ) {
    return false;
  }
  return Number.isSafeInteger(line) && (line as number) >= 1;
}

function ruleKey(group: string, rule: string): string {
  return JSON.stringify([group, rule]);
}

function compareLocation(a: PrometheusRuleLocation, b: PrometheusRuleLocation): number {
  return compareText(a.file, b.file) || a.line - b.line;
}

interface NormalizedSide {
  readonly status: 'complete';
  readonly recordingsByMetric: Map<string, PrometheusRecordingRuleObservation[]>;
  readonly alertsByKey: Map<string, PrometheusAlertRuleObservation>;
}

function normalizeInventory(
  value: unknown,
): NormalizedSide | { readonly status: 'omitted' | 'parse_failed' } {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed') {
    return { status: value.status };
  }
  if (
    value.status !== 'complete' ||
    !Array.isArray(value.recordings) ||
    value.recordings.length > RULE_LIMIT ||
    !Array.isArray(value.alerts) ||
    value.alerts.length > RULE_LIMIT
  ) {
    return invalid();
  }

  const recordingKeys = new Set<string>();
  const recordingsByMetric = new Map<string, PrometheusRecordingRuleObservation[]>();
  for (const candidate of value.recordings) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.group) ||
      !validName(candidate.rule) ||
      !validName(candidate.metric) ||
      typeof candidate.labelsComplete !== 'boolean' ||
      !validLocation(candidate.location) ||
      !Array.isArray(candidate.labels) ||
      candidate.labels.length > LABEL_LIMIT
    ) {
      return invalid();
    }

    const key = ruleKey(candidate.group, candidate.rule);
    if (recordingKeys.has(key)) return invalid();
    recordingKeys.add(key);

    const seenLabels = new Set<string>();
    const labels: PrometheusConstantLabel[] = [];
    for (const label of candidate.labels) {
      if (
        !isRecord(label) ||
        !validLabelName(label.name) ||
        !validLabelValue(label.value) ||
        seenLabels.has(label.name)
      ) {
        return invalid();
      }
      seenLabels.add(label.name);
      labels.push({ name: label.name, value: label.value });
    }

    const observation: PrometheusRecordingRuleObservation = {
      group: candidate.group,
      rule: candidate.rule,
      metric: candidate.metric,
      labels,
      labelsComplete: candidate.labelsComplete,
      location: { file: candidate.location.file, line: candidate.location.line },
    };
    const list = recordingsByMetric.get(observation.metric) ?? [];
    list.push(observation);
    recordingsByMetric.set(observation.metric, list);
  }

  const alertsByKey = new Map<string, PrometheusAlertRuleObservation>();
  for (const candidate of value.alerts) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.group) ||
      !validName(candidate.rule) ||
      !(candidate.metric === null || validName(candidate.metric)) ||
      typeof candidate.selectorComplete !== 'boolean' ||
      !validLocation(candidate.location) ||
      !Array.isArray(candidate.matchers) ||
      candidate.matchers.length > MATCHER_LIMIT
    ) {
      return invalid();
    }

    const key = ruleKey(candidate.group, candidate.rule);
    if (alertsByKey.has(key)) return invalid();

    const matchers: PrometheusLabelValueMatcher[] = [];
    for (const matcher of candidate.matchers) {
      if (!isRecord(matcher) || !validLabelName(matcher.name)) return invalid();
      if (matcher.op === '=') {
        if (!validLabelValue(matcher.value)) return invalid();
        matchers.push({ op: '=', name: matcher.name, value: matcher.value });
      } else if (matcher.op === '!=' || matcher.op === '=~' || matcher.op === '!~') {
        matchers.push({ op: matcher.op, name: matcher.name });
      } else {
        return invalid();
      }
    }

    alertsByKey.set(key, {
      group: candidate.group,
      rule: candidate.rule,
      metric: candidate.metric,
      matchers,
      selectorComplete: candidate.selectorComplete,
      location: { file: candidate.location.file, line: candidate.location.line },
    });
  }

  return { status: 'complete', recordingsByMetric, alertsByKey };
}

type JoinEvaluation =
  | { readonly status: 'no_metric' }
  | { readonly status: 'incomplete' }
  | { readonly status: 'survives' }
  | {
      readonly status: 'contradicted';
      readonly conflictingLabels: readonly string[];
      readonly producerLocations: readonly PrometheusRuleLocation[];
    };

function evaluateAlertAgainstProducers(
  alert: PrometheusAlertRuleObservation,
  producers: readonly PrometheusRecordingRuleObservation[],
): { readonly evaluation: JoinEvaluation; readonly skippedNonExact: number } {
  const skippedNonExact = alert.matchers.filter((matcher) => matcher.op !== '=').length;

  if (alert.metric === null || producers.length === 0) {
    return { evaluation: { status: 'no_metric' }, skippedNonExact };
  }
  if (!alert.selectorComplete || producers.some((producer) => !producer.labelsComplete)) {
    return { evaluation: { status: 'incomplete' }, skippedNonExact };
  }

  const exactMatchers = alert.matchers.filter(
    (matcher): matcher is Extract<PrometheusLabelValueMatcher, { op: '=' }> => matcher.op === '=',
  );

  const conflictingKeys = new Set<string>();
  for (const producer of producers) {
    const labelMap = new Map(producer.labels.map((label) => [label.name, label.value]));
    const producerConflicts: string[] = [];
    for (const matcher of exactMatchers) {
      if (!labelMap.has(matcher.name)) continue;
      if (labelMap.get(matcher.name) !== matcher.value) {
        producerConflicts.push(matcher.name);
      }
    }
    if (producerConflicts.length === 0) {
      return { evaluation: { status: 'survives' }, skippedNonExact };
    }
    for (const key of producerConflicts) conflictingKeys.add(key);
  }

  const producerLocations = producers
    .map((producer) => ({ file: producer.location.file, line: producer.location.line }))
    .sort(compareLocation);

  return {
    evaluation: {
      status: 'contradicted',
      conflictingLabels: [...conflictingKeys].sort(compareText),
      producerLocations,
    },
    skippedNonExact,
  };
}

/**
 * Compares base and head normalized recording/alert rule inventories by stable
 * `(group, rule)` references. Reports newly contradictory exact equality matchers
 * only when every complete candidate producer for the metric is ruled out.
 * Sample label values and matcher values are never included in the output.
 */
export function comparePrometheusRecordingLabelJoin(
  input: PrometheusRecordingLabelJoinInput,
): PrometheusRecordingLabelJoinResult {
  if (!isRecord(input)) return invalid();
  const hasProvenance = input.provenance !== undefined;
  if (hasProvenance) assertProvenance(input.provenance!);

  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  const provenanceField = hasProvenance ? ({ evidenceLevel: 'static_tool' } as const) : {};

  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_RECORDING_LABEL_JOIN_VERSION,
      status: 'incomplete',
      ...provenanceField,
      unavailable,
      contradictions: [],
      skippedIncomplete: 0,
      skippedNonExactMatchers: 0,
    };
  }

  const contradictions: PrometheusRecordingLabelJoinContradiction[] = [];
  let skippedIncomplete = 0;
  let skippedNonExactMatchers = 0;

  for (const [key, headAlert] of head.alertsByKey) {
    const baseAlert = base.alertsByKey.get(key);
    if (!baseAlert) continue;

    const baseProducers =
      baseAlert.metric === null ? [] : (base.recordingsByMetric.get(baseAlert.metric) ?? []);
    const headProducers =
      headAlert.metric === null ? [] : (head.recordingsByMetric.get(headAlert.metric) ?? []);

    const headEval = evaluateAlertAgainstProducers(headAlert, headProducers);
    const baseEval = evaluateAlertAgainstProducers(baseAlert, baseProducers);
    skippedNonExactMatchers += baseEval.skippedNonExact + headEval.skippedNonExact;

    if (
      headEval.evaluation.status === 'incomplete' ||
      baseEval.evaluation.status === 'incomplete'
    ) {
      skippedIncomplete += 1;
      continue;
    }

    if (
      headEval.evaluation.status === 'contradicted' &&
      baseEval.evaluation.status === 'survives'
    ) {
      contradictions.push({
        code: 'contradictory-recording-label-join',
        group: headAlert.group,
        rule: headAlert.rule,
        metric: headAlert.metric!,
        conflictingLabels: headEval.evaluation.conflictingLabels,
        alertLocations: {
          base: { file: baseAlert.location.file, line: baseAlert.location.line },
          head: { file: headAlert.location.file, line: headAlert.location.line },
        },
        producerLocations: headEval.evaluation.producerLocations,
      });
    }
  }

  contradictions.sort(
    (a, b) =>
      compareText(a.group, b.group) ||
      compareText(a.rule, b.rule) ||
      compareText(a.metric, b.metric),
  );

  return {
    validatorVersion: PROMETHEUS_RECORDING_LABEL_JOIN_VERSION,
    status: 'compared',
    ...provenanceField,
    contradictions,
    skippedIncomplete,
    skippedNonExactMatchers,
  };
}
