/** Compares complete caller-normalized Prometheus alert inventories for new static label collisions. */
export const PROMETHEUS_ALERT_COLLISIONS_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const LABEL_LIMIT = 64;
const LABEL_NAME_LIMIT = 128;
const LABEL_VALUE_LIMIT = 512;
const COLLISION_GROUP_LIMIT = 1_000;
const LOCATION_LIMIT_PER_GROUP = 100;
const DYNAMIC_LIMIT = 100;

export interface PrometheusAlertRuleDeclaration {
  readonly source: string;
  readonly group: string;
  readonly kind: 'alert' | 'recording';
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly labels: Readonly<Record<string, string>>;
}

export type PrometheusAlertCollisionInventory =
  | { readonly status: 'complete'; readonly rules: readonly PrometheusAlertRuleDeclaration[] }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' }
  | { readonly status: 'incomplete' };

export interface PrometheusAlertLocation {
  readonly group: string;
  readonly file: string;
  readonly line: number;
}

export interface PrometheusAlertCollisionGroup {
  readonly source: string;
  readonly alert: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly declarationCount: number;
  readonly locations: readonly PrometheusAlertLocation[];
  readonly locationsTruncated: boolean;
}

export type PrometheusAlertCollisionUncertaintyReason = 'incomplete_inventory' | 'dynamic_labels';

export interface PrometheusAlertDynamicDeclaration {
  readonly side: 'base' | 'head';
  readonly source: string;
  readonly group: string;
  readonly alert: string;
  readonly file: string;
  readonly line: number;
}

export type PrometheusAlertCollisionResult =
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_COLLISIONS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly newCollisions: readonly PrometheusAlertCollisionGroup[];
      readonly totalNewCollisionGroups: number;
      readonly truncated: boolean;
    }
  | {
      readonly validatorVersion: typeof PROMETHEUS_ALERT_COLLISIONS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'uncertain';
      readonly reason: PrometheusAlertCollisionUncertaintyReason;
      readonly unavailable: readonly ('base' | 'head')[];
      readonly dynamicDeclarations: readonly PrometheusAlertDynamicDeclaration[];
      readonly dynamicTruncated: boolean;
      readonly newCollisions: readonly [];
      readonly totalNewCollisionGroups: 0;
      readonly truncated: false;
    };

interface NormalizedAlertRule {
  readonly source: string;
  readonly group: string;
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly sortedLabels: readonly (readonly [string, string])[];
  readonly labelsKey: string;
  readonly collisionKey: string;
  readonly hasDynamicLabel: boolean;
}

type NormalizedInventory =
  | { readonly status: 'complete'; readonly alerts: readonly NormalizedAlertRule[] }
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

function hasControlChar(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function hasTemplateDelimiter(value: string): boolean {
  return value.includes('{{') || value.includes('}}');
}

function normalizeLabels(value: unknown): {
  readonly sortedLabels: readonly (readonly [string, string])[];
  readonly hasDynamicLabel: boolean;
} {
  if (!isRecord(value)) return invalid();
  const keys = Object.keys(value);
  if (keys.length > LABEL_LIMIT) return invalid();
  keys.sort(compareText);

  let hasDynamicLabel = false;
  const sortedLabels: (readonly [string, string])[] = [];
  for (const key of keys) {
    if (key.length > LABEL_NAME_LIMIT || !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) return invalid();
    const labelValue = value[key];
    if (
      typeof labelValue !== 'string' ||
      labelValue.length > LABEL_VALUE_LIMIT ||
      hasControlChar(labelValue)
    )
      return invalid();
    if (hasTemplateDelimiter(labelValue)) hasDynamicLabel = true;
    sortedLabels.push([key, labelValue]);
  }
  return { sortedLabels, hasDynamicLabel };
}

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!isRecord(value)) return invalid();
  if (
    value.status === 'omitted' ||
    value.status === 'parse_failed' ||
    value.status === 'incomplete'
  ) {
    return { status: value.status };
  }
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();

  const identities = new Set<string>();
  const alerts: NormalizedAlertRule[] = [];
  for (const candidate of value.rules) {
    if (
      !isRecord(candidate) ||
      !validName(candidate.source) ||
      !validName(candidate.group) ||
      (candidate.kind !== 'alert' && candidate.kind !== 'recording') ||
      !validName(candidate.name) ||
      !validFile(candidate.file) ||
      !Number.isSafeInteger(candidate.line) ||
      (candidate.line as number) < 1
    ) {
      return invalid();
    }

    const { sortedLabels, hasDynamicLabel } = normalizeLabels(candidate.labels);
    const identityKey = JSON.stringify([
      candidate.source,
      candidate.group,
      candidate.kind,
      candidate.name,
      candidate.file,
      candidate.line,
    ]);
    if (identities.has(identityKey)) return invalid();
    identities.add(identityKey);

    if (candidate.kind !== 'alert') continue;
    const labelsKey = JSON.stringify(sortedLabels);
    const collisionKey = JSON.stringify([candidate.source, candidate.name, sortedLabels]);
    alerts.push({
      source: candidate.source,
      group: candidate.group,
      name: candidate.name,
      file: candidate.file,
      line: candidate.line as number,
      sortedLabels,
      labelsKey,
      collisionKey,
      hasDynamicLabel,
    });
  }
  return { status: 'complete', alerts };
}

function buildSortedLabelObject(
  entries: readonly (readonly [string, string])[],
): Readonly<Record<string, string>> {
  const record: Record<string, string> = {};
  for (const [key, value] of entries) {
    record[key] = value;
  }
  return record;
}

function compareLocation(a: PrometheusAlertLocation, b: PrometheusAlertLocation): number {
  return compareText(a.group, b.group) || compareText(a.file, b.file) || a.line - b.line;
}

function compareDynamic(
  a: PrometheusAlertDynamicDeclaration,
  b: PrometheusAlertDynamicDeclaration,
): number {
  return (
    compareText(a.side, b.side) ||
    compareText(a.source, b.source) ||
    compareText(a.group, b.group) ||
    compareText(a.alert, b.alert) ||
    compareText(a.file, b.file) ||
    a.line - b.line
  );
}

/**
 * Reports bounded deterministic groups where previously distinct alert declarations
 * become indistinguishable under caller-supplied static labels.
 */
export function comparePrometheusAlertCollisions(input: {
  readonly base: PrometheusAlertCollisionInventory;
  readonly head: PrometheusAlertCollisionInventory;
}): PrometheusAlertCollisionResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);

  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: PROMETHEUS_ALERT_COLLISIONS_VERSION,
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

  const dynamicDeclarations: PrometheusAlertDynamicDeclaration[] = [];
  for (const rule of base.alerts) {
    if (!rule.hasDynamicLabel) continue;
    dynamicDeclarations.push({
      side: 'base',
      source: rule.source,
      group: rule.group,
      alert: rule.name,
      file: rule.file,
      line: rule.line,
    });
  }
  for (const rule of head.alerts) {
    if (!rule.hasDynamicLabel) continue;
    dynamicDeclarations.push({
      side: 'head',
      source: rule.source,
      group: rule.group,
      alert: rule.name,
      file: rule.file,
      line: rule.line,
    });
  }
  if (dynamicDeclarations.length > 0) {
    dynamicDeclarations.sort(compareDynamic);
    const dynamicTruncated = dynamicDeclarations.length > DYNAMIC_LIMIT;
    return {
      validatorVersion: PROMETHEUS_ALERT_COLLISIONS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'uncertain',
      reason: 'dynamic_labels',
      unavailable: [],
      dynamicDeclarations: dynamicDeclarations.slice(0, DYNAMIC_LIMIT),
      dynamicTruncated,
      newCollisions: [],
      totalNewCollisionGroups: 0,
      truncated: false,
    };
  }

  const baseCounts = new Map<string, number>();
  for (const rule of base.alerts) {
    baseCounts.set(rule.collisionKey, (baseCounts.get(rule.collisionKey) ?? 0) + 1);
  }

  const headGroups = new Map<string, NormalizedAlertRule[]>();
  for (const rule of head.alerts) {
    const declarations = headGroups.get(rule.collisionKey);
    if (declarations) declarations.push(rule);
    else headGroups.set(rule.collisionKey, [rule]);
  }

  const groups: (PrometheusAlertCollisionGroup & { readonly labelsKey: string })[] = [];
  for (const [key, declarations] of headGroups) {
    const previousCount = baseCounts.get(key) ?? 0;
    if (declarations.length < 2 || declarations.length <= previousCount) continue;
    const first = declarations[0]!;
    const sortedLocations = declarations
      .map(({ group, file, line }) => ({ group, file, line }))
      .sort(compareLocation);
    const locationsTruncated = sortedLocations.length > LOCATION_LIMIT_PER_GROUP;
    groups.push({
      source: first.source,
      alert: first.name,
      labels: buildSortedLabelObject(first.sortedLabels),
      labelsKey: first.labelsKey,
      declarationCount: declarations.length,
      locations: sortedLocations.slice(0, LOCATION_LIMIT_PER_GROUP),
      locationsTruncated,
    });
  }

  groups.sort(
    (a, b) =>
      compareText(a.source, b.source) ||
      compareText(a.alert, b.alert) ||
      compareText(a.labelsKey, b.labelsKey),
  );

  const totalNewCollisionGroups = groups.length;
  const truncated = totalNewCollisionGroups > COLLISION_GROUP_LIMIT;
  const newCollisions = groups.slice(0, COLLISION_GROUP_LIMIT).map((group) => ({
    source: group.source,
    alert: group.alert,
    labels: group.labels,
    declarationCount: group.declarationCount,
    locations: group.locations,
    locationsTruncated: group.locationsTruncated,
  }));

  return {
    validatorVersion: PROMETHEUS_ALERT_COLLISIONS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    newCollisions,
    totalNewCollisionGroups,
    truncated,
  };
}
