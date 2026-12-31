import {
  selectFrameworkLintRules,
  type FrameworkRuleSelectionInput,
} from './framework-rule-selection.js';
import { unsafeCharacters } from './sarif.js';

export const FRAMEWORK_RULE_OPTION_DRIFT_LIMITS = Object.freeze({
  maxDepth: 16,
  maxNodes: 1024,
  maxStringLength: 4096,
  maxArrayLength: 256,
  maxObjectKeys: 256,
  maxEntries: 2000,
  maxPlugins: 256,
  maxIdentifierLength: 512,
});

export type FrameworkRuleSeverity = 'off' | 'warn' | 'error';

export type FrameworkRuleSeverityInput = FrameworkRuleSeverity | 0 | 1 | 2;

export interface FrameworkPluginPin {
  readonly plugin: string;
  readonly version: string;
}

export interface FrameworkRuleOptionEntry {
  readonly file: string;
  readonly plugin: string;
  readonly ruleId: string;
  readonly severity: FrameworkRuleSeverityInput;
  readonly options?: unknown;
}

export interface FrameworkRuleConfigSnapshot {
  readonly ruleSelection: FrameworkRuleSelectionInput;
  readonly plugins: readonly FrameworkPluginPin[];
  readonly entries: readonly FrameworkRuleOptionEntry[];
}

export interface FrameworkRuleOptionDriftInput {
  readonly before: FrameworkRuleConfigSnapshot;
  readonly after: FrameworkRuleConfigSnapshot;
}

export interface FrameworkRuleConfigurationSummary {
  readonly source: 'platform' | 'repository';
  readonly configurationRef: string;
}

export interface FrameworkRuleOptionChange {
  readonly file: string;
  readonly plugin: string;
  readonly ruleId: string;
  readonly severity: Exclude<FrameworkRuleSeverity, 'off'>;
  readonly change: 'options_changed';
}

export type UnsupportedOptionValueReason =
  | 'depth_limit'
  | 'node_limit'
  | 'size_limit'
  | 'unsupported_type'
  | 'non_finite_number'
  | 'sparse_array'
  | 'circular_reference'
  | 'non_plain_object';

export type FrameworkRuleOptionExclusion =
  | {
      readonly file: string;
      readonly plugin: string;
      readonly ruleId: string;
      readonly reason: 'plugin_version_changed';
    }
  | {
      readonly file: string;
      readonly plugin: string;
      readonly ruleId: string;
      readonly reason: 'plugin_pin_missing';
      readonly side: 'before' | 'after';
    }
  | {
      readonly file: string;
      readonly plugin: string;
      readonly ruleId: string;
      readonly reason: 'unsupported_value';
      readonly side: 'before' | 'after';
      readonly detail: UnsupportedOptionValueReason;
    };

export type FrameworkRuleOptionDriftUnavailableReason =
  | 'repository_identity_unknown'
  | 'repository_config_invalid'
  | 'platform_config_unavailable'
  | 'configuration_missing'
  | 'configuration_ambiguous'
  | 'execution_mismatch';

export type FrameworkRuleOptionDriftResult =
  | {
      readonly status: 'unavailable';
      readonly side: 'before' | 'after';
      readonly reason: FrameworkRuleOptionDriftUnavailableReason;
    }
  | {
      readonly status: 'compared' | 'incomplete';
      readonly before: FrameworkRuleConfigurationSummary;
      readonly after: FrameworkRuleConfigurationSummary;
      readonly changes: readonly FrameworkRuleOptionChange[];
      readonly excluded: readonly FrameworkRuleOptionExclusion[];
      readonly unchangedCount: number;
      readonly skippedCount: number;
    };

const MISSING_OPTION = Symbol('missing_option');

type CanonicalJson =
  | typeof MISSING_OPTION
  | null
  | boolean
  | number
  | string
  | readonly CanonicalJson[]
  | { readonly [key: string]: CanonicalJson };

interface NormalizedEntry {
  readonly file: string;
  readonly plugin: string;
  readonly ruleId: string;
  readonly severity: FrameworkRuleSeverity;
  readonly hasOptions: boolean;
  readonly rawOptions: unknown;
}

type ValidationResult =
  | { readonly ok: true; readonly value: CanonicalJson }
  | { readonly ok: false; readonly detail: UnsupportedOptionValueReason };

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateIdentifier(value: unknown, label: string): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value !== value.trim() ||
    value.length > FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxIdentifierLength ||
    unsafeCharacters(value)
  ) {
    throw new Error(`Invalid ${label}`);
  }
  return value;
}

function normalizeSeverity(value: unknown): FrameworkRuleSeverity {
  if (value === 'off' || value === 0) return 'off';
  if (value === 'warn' || value === 1) return 'warn';
  if (value === 'error' || value === 2) return 'error';
  throw new Error('Invalid rule severity');
}

function buildPluginMap(pins: readonly FrameworkPluginPin[]): Map<string, string> {
  if (!Array.isArray(pins)) throw new Error('Invalid plugin pins');
  if (pins.length > FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxPlugins) {
    throw new Error('Plugin pin count exceeds limit');
  }
  const map = new Map<string, string>();
  for (let i = 0; i < pins.length; i++) {
    if (!Object.hasOwn(pins, i)) throw new Error('Sparse plugin pins array');
    const pin = pins[i];
    if (!pin || typeof pin !== 'object') throw new Error('Invalid plugin pin');
    const plugin = validateIdentifier(pin.plugin, 'plugin name');
    const version = validateIdentifier(pin.version, 'plugin version');
    if (map.has(plugin)) throw new Error(`Duplicate plugin pin: ${plugin}`);
    map.set(plugin, version);
  }
  return map;
}

function buildEntryKey(file: string, plugin: string, ruleId: string): string {
  return `${file}\0${plugin}\0${ruleId}`;
}

function buildEntryMap(entries: readonly FrameworkRuleOptionEntry[]): Map<string, NormalizedEntry> {
  if (!Array.isArray(entries)) throw new Error('Invalid rule entries');
  if (entries.length > FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxEntries) {
    throw new Error('Rule entry count exceeds limit');
  }
  const map = new Map<string, NormalizedEntry>();
  for (let i = 0; i < entries.length; i++) {
    if (!Object.hasOwn(entries, i)) throw new Error('Sparse rule entries array');
    const entry = entries[i];
    if (!entry || typeof entry !== 'object') throw new Error('Invalid rule entry');
    const file = validateIdentifier(entry.file, 'file path');
    const plugin = validateIdentifier(entry.plugin, 'plugin name');
    const ruleId = validateIdentifier(entry.ruleId, 'rule ID');
    const severity = normalizeSeverity(entry.severity);
    const key = buildEntryKey(file, plugin, ruleId);
    if (map.has(key)) throw new Error(`Duplicate rule entry for ${file} / ${plugin} / ${ruleId}`);
    const hasOptions = Object.hasOwn(entry, 'options') && entry.options !== undefined;
    map.set(key, {
      file,
      plugin,
      ruleId,
      severity,
      hasOptions,
      rawOptions: hasOptions ? entry.options : MISSING_OPTION,
    });
  }
  return map;
}

function isPlainObject(value: object): value is Record<string, unknown> {
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function validateAndCanonicalize(value: unknown, allowMissing: boolean): ValidationResult {
  if (allowMissing && value === MISSING_OPTION) {
    return { ok: true, value: MISSING_OPTION };
  }
  const seen = new WeakSet<object>();
  let nodes = 0;

  const visit = (current: unknown, depth: number): ValidationResult => {
    nodes += 1;
    if (nodes > FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxNodes) {
      return { ok: false, detail: 'node_limit' };
    }
    if (current === null || typeof current === 'boolean') {
      return { ok: true, value: current };
    }
    if (typeof current === 'number') {
      if (!Number.isFinite(current)) {
        return { ok: false, detail: 'non_finite_number' };
      }
      return { ok: true, value: current === 0 ? 0 : current };
    }
    if (typeof current === 'string') {
      if (current.length > FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxStringLength) {
        return { ok: false, detail: 'size_limit' };
      }
      return { ok: true, value: current };
    }
    if (typeof current !== 'object') {
      return { ok: false, detail: 'unsupported_type' };
    }
    if (seen.has(current)) {
      return { ok: false, detail: 'circular_reference' };
    }
    if (depth >= FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxDepth) {
      return { ok: false, detail: 'depth_limit' };
    }

    seen.add(current);
    try {
      if (Array.isArray(current)) {
        if (current.length > FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxArrayLength) {
          return { ok: false, detail: 'size_limit' };
        }
        const result: CanonicalJson[] = [];
        for (let i = 0; i < current.length; i++) {
          if (!Object.hasOwn(current, i)) {
            return { ok: false, detail: 'sparse_array' };
          }
          const item = visit(current[i], depth + 1);
          if (!item.ok) return item;
          result.push(item.value);
        }
        return { ok: true, value: result };
      }

      if (!isPlainObject(current)) {
        return { ok: false, detail: 'non_plain_object' };
      }

      const keys = Object.keys(current).sort(compareText);
      if (keys.length > FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxObjectKeys) {
        return { ok: false, detail: 'size_limit' };
      }
      const normalized: Record<string, CanonicalJson> = Object.create(null) as Record<
        string,
        CanonicalJson
      >;
      for (const key of keys) {
        if (key.length > FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxStringLength) {
          return { ok: false, detail: 'size_limit' };
        }
        const child = visit(current[key], depth + 1);
        if (!child.ok) return child;
        normalized[key] = child.value;
      }
      return { ok: true, value: normalized };
    } finally {
      seen.delete(current);
    }
  };

  return visit(value, 0);
}

function canonicalEqual(a: CanonicalJson, b: CanonicalJson): boolean {
  if (a === MISSING_OPTION || b === MISSING_OPTION) {
    return a === b;
  }
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return a === b;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!canonicalEqual(a[i]!, b[i]!)) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const aRecord = a as { readonly [key: string]: CanonicalJson };
  const bRecord = b as { readonly [key: string]: CanonicalJson };
  const aKeys = Object.keys(aRecord);
  const bKeys = Object.keys(bRecord);
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i++) {
    const key = aKeys[i]!;
    if (key !== bKeys[i]) return false;
    if (!canonicalEqual(aRecord[key]!, bRecord[key]!)) return false;
  }
  return true;
}

function sortByAttribution<
  T extends { readonly file: string; readonly plugin: string; readonly ruleId: string },
>(items: readonly T[]): readonly T[] {
  return Object.freeze(
    [...items].sort(
      (a, b) =>
        compareText(a.file, b.file) ||
        compareText(a.plugin, b.plugin) ||
        compareText(a.ruleId, b.ruleId),
    ),
  );
}

/**
 * Compare effective options of retained ESLint framework rules across two
 * caller-supplied configuration snapshots. Never loads repository configuration,
 * executes ESLint, infers a lint failure, or copies raw option values.
 */
export function compareFrameworkRuleOptionDrift(
  input: FrameworkRuleOptionDriftInput,
): FrameworkRuleOptionDriftResult {
  if (!input || typeof input !== 'object' || !input.before || !input.after) {
    throw new Error('Invalid option drift input');
  }

  const beforeSelection = selectFrameworkLintRules(input.before.ruleSelection);
  if (beforeSelection.status === 'unavailable') {
    return Object.freeze({
      status: 'unavailable',
      side: 'before',
      reason: beforeSelection.reason,
    });
  }

  const afterSelection = selectFrameworkLintRules(input.after.ruleSelection);
  if (afterSelection.status === 'unavailable') {
    return Object.freeze({
      status: 'unavailable',
      side: 'after',
      reason: afterSelection.reason,
    });
  }

  const beforePlugins = buildPluginMap(input.before.plugins);
  const afterPlugins = buildPluginMap(input.after.plugins);
  const beforeEntries = buildEntryMap(input.before.entries);
  const afterEntries = buildEntryMap(input.after.entries);

  const beforeAllowed = new Set(beforeSelection.ruleIds);
  const afterAllowed = new Set(afterSelection.ruleIds);

  const allKeys = new Set<string>([...beforeEntries.keys(), ...afterEntries.keys()]);
  const changes: FrameworkRuleOptionChange[] = [];
  const excluded: FrameworkRuleOptionExclusion[] = [];
  let unchangedCount = 0;
  let skippedCount = 0;

  for (const key of allKeys) {
    const beforeEntry = beforeEntries.get(key);
    const afterEntry = afterEntries.get(key);
    const refEntry = beforeEntry ?? afterEntry;
    if (!refEntry) continue;

    if (!beforeAllowed.has(refEntry.ruleId) || !afterAllowed.has(refEntry.ruleId)) {
      skippedCount += 1;
      continue;
    }

    if (!beforeEntry || !afterEntry) {
      skippedCount += 1;
      continue;
    }

    if (
      beforeEntry.severity === 'off' ||
      afterEntry.severity === 'off' ||
      beforeEntry.severity !== afterEntry.severity
    ) {
      skippedCount += 1;
      continue;
    }

    const beforeVersion = beforePlugins.get(refEntry.plugin);
    if (beforeVersion === undefined) {
      excluded.push(
        Object.freeze({
          file: refEntry.file,
          plugin: refEntry.plugin,
          ruleId: refEntry.ruleId,
          reason: 'plugin_pin_missing',
          side: 'before',
        }),
      );
      continue;
    }

    const afterVersion = afterPlugins.get(refEntry.plugin);
    if (afterVersion === undefined) {
      excluded.push(
        Object.freeze({
          file: refEntry.file,
          plugin: refEntry.plugin,
          ruleId: refEntry.ruleId,
          reason: 'plugin_pin_missing',
          side: 'after',
        }),
      );
      continue;
    }

    if (beforeVersion !== afterVersion) {
      excluded.push(
        Object.freeze({
          file: refEntry.file,
          plugin: refEntry.plugin,
          ruleId: refEntry.ruleId,
          reason: 'plugin_version_changed',
        }),
      );
      continue;
    }

    const beforeCanonical = validateAndCanonicalize(
      beforeEntry.rawOptions,
      !beforeEntry.hasOptions,
    );
    if (!beforeCanonical.ok) {
      excluded.push(
        Object.freeze({
          file: refEntry.file,
          plugin: refEntry.plugin,
          ruleId: refEntry.ruleId,
          reason: 'unsupported_value',
          side: 'before',
          detail: beforeCanonical.detail,
        }),
      );
      continue;
    }

    const afterCanonical = validateAndCanonicalize(afterEntry.rawOptions, !afterEntry.hasOptions);
    if (!afterCanonical.ok) {
      excluded.push(
        Object.freeze({
          file: refEntry.file,
          plugin: refEntry.plugin,
          ruleId: refEntry.ruleId,
          reason: 'unsupported_value',
          side: 'after',
          detail: afterCanonical.detail,
        }),
      );
      continue;
    }

    if (canonicalEqual(beforeCanonical.value, afterCanonical.value)) {
      unchangedCount += 1;
    } else {
      changes.push(
        Object.freeze({
          file: refEntry.file,
          plugin: refEntry.plugin,
          ruleId: refEntry.ruleId,
          severity: beforeEntry.severity,
          change: 'options_changed',
        }),
      );
    }
  }

  return Object.freeze({
    status: excluded.length > 0 ? 'incomplete' : 'compared',
    before: Object.freeze({
      source: beforeSelection.source,
      configurationRef: beforeSelection.configurationRef,
    }),
    after: Object.freeze({
      source: afterSelection.source,
      configurationRef: afterSelection.configurationRef,
    }),
    changes: sortByAttribution(changes),
    excluded: sortByAttribution(excluded),
    unchangedCount,
    skippedCount,
  });
}
