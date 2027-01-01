/** Finds newly overlapping static recording-rule outputs without evaluating PromQL. */
export const PROMETHEUS_RECORDING_NAME_COLLISIONS_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const LABEL_LIMIT = 64;
const LABEL_VALUE_LIMIT = 512;
const COLLISION_GROUP_LIMIT = 1_000;
const LOCATION_LIMIT_PER_GROUP = 100;
const DYNAMIC_LIMIT = 100;

export interface PrometheusRecordingNameRuleDeclaration {
  readonly source: string;
  readonly group: string;
  readonly metric: string;
  readonly labels: readonly { readonly name: string; readonly value: string }[];
  readonly file: string;
  readonly line: number;
}

export type PrometheusRecordingNameInventory =
  | {
      readonly status: 'complete';
      readonly rules: readonly PrometheusRecordingNameRuleDeclaration[];
    }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' }
  | { readonly status: 'incomplete' };

export interface PrometheusRecordingNameLocation {
  readonly group: string;
  readonly file: string;
  readonly line: number;
}

export interface PrometheusRecordingNameCollision {
  readonly source: string;
  readonly metric: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly producerCount: number;
  readonly locations: readonly PrometheusRecordingNameLocation[];
  readonly locationsTruncated: boolean;
}

export interface PrometheusRecordingNameDynamicDeclaration extends PrometheusRecordingNameLocation {
  readonly side: 'base' | 'head';
  readonly source: string;
  readonly metric: string;
}

export type PrometheusRecordingNameCollisionResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_NAME_COLLISIONS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly newCollisions: readonly PrometheusRecordingNameCollision[];
      readonly totalNewCollisionGroups: number;
      readonly truncated: boolean;
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_RECORDING_NAME_COLLISIONS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'uncertain';
      readonly reason: 'incomplete_inventory' | 'dynamic_labels';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly dynamicDeclarations: readonly PrometheusRecordingNameDynamicDeclaration[];
      readonly dynamicTruncated: boolean;
      readonly newCollisions: readonly [];
      readonly totalNewCollisionGroups: 0;
      readonly truncated: false;
    };

interface NormalizedRule {
  readonly source: string;
  readonly group: string;
  readonly metric: string;
  readonly file: string;
  readonly line: number;
  readonly labels: readonly (readonly [string, string])[];
  readonly labelsKey: string;
  readonly outputKey: string;
  readonly hasDynamicLabel: boolean;
}

type NormalizedInventory =
  | { readonly status: 'complete'; readonly rules: readonly NormalizedRule[] }
  | { readonly status: 'omitted' | 'parse_failed' | 'incomplete' };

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

function hasDynamicTemplate(value: string): boolean {
  return value.includes('{{') || value.includes('}}');
}

function hasControlChar(value: string): boolean {
  return Array.from(value).some((character) => {
    const code = character.codePointAt(0)!;
    return code < 32 || code === 127;
  });
}

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!isRecord(value)) return invalid();
  if (
    value.status === 'omitted' ||
    value.status === 'parse_failed' ||
    value.status === 'incomplete'
  )
    return { status: value.status };
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();

  const identities = new Set<string>();
  const rules: NormalizedRule[] = [];
  for (const candidate of value.rules) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.source) ||
      !validName(candidate.group) ||
      !validName(candidate.metric) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1 ||
      !Array.isArray(candidate.labels) ||
      candidate.labels.length > LABEL_LIMIT
    )
      return invalid();

    const seenNames = new Set<string>();
    const labels: (readonly [string, string])[] = [];
    let hasDynamicLabel = false;
    for (const label of candidate.labels) {
      if (
        !isRecord(label) ||
        typeof label.name !== 'string' ||
        !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(label.name) ||
        typeof label.value !== 'string' ||
        label.value.length > LABEL_VALUE_LIMIT ||
        hasControlChar(label.value) ||
        seenNames.has(label.name)
      )
        return invalid();
      seenNames.add(label.name);
      if (hasDynamicTemplate(label.value)) hasDynamicLabel = true;
      labels.push([label.name, label.value]);
    }
    labels.sort((a, b) => compareText(a[0], b[0]) || compareText(a[1], b[1]));
    const labelsKey = JSON.stringify(labels);
    const identityKey = JSON.stringify([
      candidate.source,
      candidate.group,
      candidate.metric,
      labels,
      candidate.file,
      candidate.line,
    ]);
    if (identities.has(identityKey)) return invalid();
    identities.add(identityKey);
    rules.push({
      source: candidate.source,
      group: candidate.group,
      metric: candidate.metric,
      file: candidate.file,
      line: candidate.line as number,
      labels,
      labelsKey,
      outputKey: JSON.stringify([candidate.source, candidate.metric, labels]),
      hasDynamicLabel,
    });
  }
  return { status: 'complete', rules };
}

function compareLocation(a: PrometheusRecordingNameLocation, b: PrometheusRecordingNameLocation) {
  return compareText(a.group, b.group) || compareText(a.file, b.file) || a.line - b.line;
}

function compareDynamic(a: PrometheusRecordingNameDynamicDeclaration, b: typeof a) {
  return (
    compareText(a.side, b.side) ||
    compareText(a.source, b.source) ||
    compareText(a.metric, b.metric) ||
    compareLocation(a, b)
  );
}

/** Compares static output identities; it neither evaluates expressions nor proves writes occurred. */
export function comparePrometheusRecordingNameCollisions(input: {
  readonly base: PrometheusRecordingNameInventory;
  readonly head: PrometheusRecordingNameInventory;
}): PrometheusRecordingNameCollisionResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);
  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_RECORDING_NAME_COLLISIONS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'uncertain',
      reason: 'incomplete_inventory',
      unavailable,
      dynamicDeclarations: [],
      dynamicTruncated: false,
      newCollisions: [],
      totalNewCollisionGroups: 0,
      truncated: false,
    };
  }

  const dynamicDeclarations: PrometheusRecordingNameDynamicDeclaration[] = [];
  for (const [side, rules] of [
    ['base', base.rules],
    ['head', head.rules],
  ] as const) {
    for (const rule of rules) {
      if (!rule.hasDynamicLabel) continue;
      dynamicDeclarations.push({
        side,
        source: rule.source,
        metric: rule.metric,
        group: rule.group,
        file: rule.file,
        line: rule.line,
      });
    }
  }
  if (dynamicDeclarations.length > 0) {
    dynamicDeclarations.sort(compareDynamic);
    return {
      validatorVersion: PROMETHEUS_RECORDING_NAME_COLLISIONS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'uncertain',
      reason: 'dynamic_labels',
      unavailable: [],
      dynamicDeclarations: dynamicDeclarations.slice(0, DYNAMIC_LIMIT),
      dynamicTruncated: dynamicDeclarations.length > DYNAMIC_LIMIT,
      newCollisions: [],
      totalNewCollisionGroups: 0,
      truncated: false,
    };
  }

  const baseIdentities = new Set(
    base.rules.map((rule) => JSON.stringify([rule.outputKey, rule.group, rule.file, rule.line])),
  );
  const headGroups = new Map<string, NormalizedRule[]>();
  for (const rule of head.rules) {
    const declarations = headGroups.get(rule.outputKey) ?? [];
    declarations.push(rule);
    headGroups.set(rule.outputKey, declarations);
  }

  const collisions: (PrometheusRecordingNameCollision & { readonly labelsKey: string })[] = [];
  for (const [key, declarations] of headGroups) {
    if (declarations.length < 2) continue;
    if (
      !declarations.some(
        (rule) => !baseIdentities.has(JSON.stringify([key, rule.group, rule.file, rule.line])),
      )
    )
      continue;
    const first = declarations[0]!;
    const locations = declarations
      .map(({ group, file, line }) => ({ group, file, line }))
      .sort(compareLocation);
    collisions.push({
      source: first.source,
      metric: first.metric,
      labels: Object.fromEntries(first.labels),
      labelsKey: first.labelsKey,
      producerCount: declarations.length,
      locations: locations.slice(0, LOCATION_LIMIT_PER_GROUP),
      locationsTruncated: locations.length > LOCATION_LIMIT_PER_GROUP,
    });
  }
  collisions.sort(
    (a, b) =>
      compareText(a.source, b.source) ||
      compareText(a.metric, b.metric) ||
      compareText(a.labelsKey, b.labelsKey),
  );
  const totalNewCollisionGroups = collisions.length;
  return {
    validatorVersion: PROMETHEUS_RECORDING_NAME_COLLISIONS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    newCollisions: collisions
      .slice(0, COLLISION_GROUP_LIMIT)
      .map(({ labelsKey: _labelsKey, ...item }) => item),
    totalNewCollisionGroups,
    truncated: totalNewCollisionGroups > COLLISION_GROUP_LIMIT,
  };
}
