/** Compares explicit labels on retained Prometheus recording rules in caller-normalized inventories. */
export const RECORDING_RULE_LABEL_LOSS_VERSION = '1.0.0';

const RULE_LIMIT = 10_000;
const LABEL_LIMIT = 256;
const LABEL_VALUE_MAX_LENGTH = 2_048;
const LABEL_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,255}$/;

export interface RecordingRuleLocation {
  readonly file: string;
  readonly line: number;
}

export type RecordingRuleInventoryEntry =
  | {
      readonly ruleset: string;
      readonly group: string;
      readonly kind: 'recording';
      readonly name: string;
      readonly file: string;
      readonly line: number;
      readonly labels?: Readonly<Record<string, string>>;
    }
  | {
      readonly ruleset: string;
      readonly group: string;
      readonly kind: 'alert';
      readonly name: string;
      readonly file: string;
      readonly line: number;
    };

export type RecordingRuleInventory =
  | { readonly status: 'complete'; readonly rules: readonly RecordingRuleInventoryEntry[] }
  | { readonly status: 'omitted' }
  | { readonly status: 'parse_failed' };

export type RecordingRuleLabelChangeKind = 'removed' | 'changed';

export interface RecordingRuleLabelDiagnostic {
  readonly ruleset: string;
  readonly group: string;
  readonly record: string;
  readonly key: string;
  readonly changeKind: RecordingRuleLabelChangeKind;
  readonly baseLocation: RecordingRuleLocation;
  readonly headLocation: RecordingRuleLocation;
  readonly evidenceLevel: 'static_tool';
}

export type RecordingRuleLabelLossResult =
  | {
      readonly validatorVersion: typeof RECORDING_RULE_LABEL_LOSS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'compared';
      readonly diagnostics: readonly RecordingRuleLabelDiagnostic[];
    }
  | {
      readonly validatorVersion: typeof RECORDING_RULE_LABEL_LOSS_VERSION;
      readonly evidenceCeiling: 'static_tool';
      readonly status: 'incomplete';
      readonly unavailable: readonly ('base' | 'head')[];
      readonly diagnostics: readonly [];
    };

interface NormalizedRecordingRule {
  readonly ruleset: string;
  readonly group: string;
  readonly name: string;
  readonly file: string;
  readonly line: number;
  readonly labels: ReadonlyMap<string, string>;
}

type NormalizedInventory =
  | {
      readonly status: 'complete';
      readonly recordings: ReadonlyMap<string, NormalizedRecordingRule>;
    }
  | { readonly status: 'omitted' | 'parse_failed' };

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

const compareStrings = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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

function normalizeLabels(value: unknown): Map<string, string> {
  const labels = new Map<string, string>();
  if (value === undefined) return labels;
  if (!isRecord(value)) return invalid();
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return invalid();
  const keys = Object.keys(value);
  if (keys.length > LABEL_LIMIT) return invalid();
  for (const key of keys) {
    if (!LABEL_KEY_PATTERN.test(key)) return invalid();
    const rawValue = value[key];
    if (typeof rawValue !== 'string' || rawValue.length > LABEL_VALUE_MAX_LENGTH) return invalid();
    labels.set(key, rawValue);
  }
  return labels;
}

function logicalRecordingKey(ruleset: string, group: string, name: string): string {
  return JSON.stringify([ruleset, group, name]);
}

function normalizeInventory(value: unknown): NormalizedInventory {
  if (!isRecord(value)) return invalid();
  if (value.status === 'omitted' || value.status === 'parse_failed') {
    return { status: value.status };
  }
  if (value.status !== 'complete' || !Array.isArray(value.rules) || value.rules.length > RULE_LIMIT)
    return invalid();

  const locations = new Set<string>();
  const recordings = new Map<string, NormalizedRecordingRule>();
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
    ) {
      return invalid();
    }

    const locationKey = JSON.stringify([
      candidate.ruleset,
      candidate.group,
      candidate.kind,
      candidate.name,
      candidate.file,
      candidate.line,
    ]);
    if (locations.has(locationKey)) return invalid();
    locations.add(locationKey);

    if (candidate.kind === 'alert') continue;

    const id = logicalRecordingKey(candidate.ruleset, candidate.group, candidate.name);
    if (recordings.has(id)) return invalid();

    recordings.set(id, {
      ruleset: candidate.ruleset,
      group: candidate.group,
      name: candidate.name,
      file: candidate.file,
      line: candidate.line as number,
      labels: normalizeLabels(candidate.labels),
    });
  }

  return { status: 'complete', recordings };
}

/**
 * Reports explicit label keys removed or changed on retained Prometheus recording rules.
 * Diagnostics preserve file and line attribution and omit raw label values.
 */
export function compareRecordingRuleLabelLoss(input: {
  readonly base: RecordingRuleInventory;
  readonly head: RecordingRuleInventory;
}): RecordingRuleLabelLossResult {
  if (!isRecord(input)) return invalid();
  const base = normalizeInventory(input.base);
  const head = normalizeInventory(input.head);

  if (base.status !== 'complete' || head.status !== 'complete') {
    const unavailable: ('base' | 'head')[] = [];
    if (base.status !== 'complete') unavailable.push('base');
    if (head.status !== 'complete') unavailable.push('head');
    return {
      validatorVersion: RECORDING_RULE_LABEL_LOSS_VERSION,
      evidenceCeiling: 'static_tool',
      status: 'incomplete',
      unavailable,
      diagnostics: [],
    };
  }

  const diagnostics: RecordingRuleLabelDiagnostic[] = [];
  for (const [id, baseRule] of base.recordings) {
    const headRule = head.recordings.get(id);
    if (!headRule) continue;

    for (const [key, baseValue] of baseRule.labels) {
      if (!headRule.labels.has(key)) {
        diagnostics.push({
          ruleset: baseRule.ruleset,
          group: baseRule.group,
          record: baseRule.name,
          key,
          changeKind: 'removed',
          baseLocation: { file: baseRule.file, line: baseRule.line },
          headLocation: { file: headRule.file, line: headRule.line },
          evidenceLevel: 'static_tool',
        });
      } else if (headRule.labels.get(key) !== baseValue) {
        diagnostics.push({
          ruleset: baseRule.ruleset,
          group: baseRule.group,
          record: baseRule.name,
          key,
          changeKind: 'changed',
          baseLocation: { file: baseRule.file, line: baseRule.line },
          headLocation: { file: headRule.file, line: headRule.line },
          evidenceLevel: 'static_tool',
        });
      }
    }
  }

  diagnostics.sort(
    (a, b) =>
      compareStrings(a.ruleset, b.ruleset) ||
      compareStrings(a.group, b.group) ||
      compareStrings(a.record, b.record) ||
      compareStrings(a.key, b.key) ||
      compareStrings(a.changeKind, b.changeKind),
  );

  return {
    validatorVersion: RECORDING_RULE_LABEL_LOSS_VERSION,
    evidenceCeiling: 'static_tool',
    status: 'compared',
    diagnostics,
  };
}
