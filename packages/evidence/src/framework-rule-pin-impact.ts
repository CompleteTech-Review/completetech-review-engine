import {
  compareFrameworkRuleOptionDrift,
  FRAMEWORK_RULE_OPTION_DRIFT_LIMITS,
  type FrameworkRuleConfigurationSummary,
  type FrameworkRuleOptionDriftInput,
  type FrameworkRuleOptionDriftUnavailableReason,
  type FrameworkRuleOptionEntry,
  type FrameworkRuleSeverity,
  type UnsupportedOptionValueReason,
} from './framework-rule-option-drift.js';
import { unsafeCharacters } from './sarif.js';

export const FRAMEWORK_RULE_PIN_IMPACT_LIMITS = Object.freeze({
  maxWitnessesPerPlugin: 10,
});

export interface FrameworkRulePinImpactOptions {
  readonly maxWitnessesPerPlugin?: number;
}

export interface FrameworkRulePinWitness {
  readonly file: string;
  readonly ruleId: string;
  readonly severity: Exclude<FrameworkRuleSeverity, 'off'>;
}

export interface FrameworkRulePinSettingsChange {
  readonly file: string;
  readonly ruleId: string;
  readonly severity: Exclude<FrameworkRuleSeverity, 'off'>;
  readonly reason: 'options_changed';
}

export interface FrameworkRulePinUnsupportedEntry {
  readonly file: string;
  readonly ruleId: string;
  readonly side: 'before' | 'after';
  readonly reason: 'unsupported_value';
  readonly detail: UnsupportedOptionValueReason;
}

export interface FrameworkRulePinPluginImpact {
  readonly plugin: string;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly affectedFileCount: number;
  readonly affectedRuleEntryCount: number;
  readonly witnesses: readonly FrameworkRulePinWitness[];
  readonly witnessesTruncated: boolean;
  readonly settingsChanged: readonly FrameworkRulePinSettingsChange[];
  readonly unsupported: readonly FrameworkRulePinUnsupportedEntry[];
}

export type FrameworkRulePinOtherExclusion =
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

export type FrameworkRulePinImpactResult =
  | {
      readonly status: 'unavailable';
      readonly side: 'before' | 'after';
      readonly reason: FrameworkRuleOptionDriftUnavailableReason;
    }
  | {
      readonly status: 'compared' | 'incomplete';
      readonly before: FrameworkRuleConfigurationSummary;
      readonly after: FrameworkRuleConfigurationSummary;
      readonly affectedPlugins: readonly FrameworkRulePinPluginImpact[];
      readonly otherExclusions: readonly FrameworkRulePinOtherExclusion[];
      readonly settingsChangedCount: number;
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

type ValidationResult =
  | { readonly ok: true; readonly value: CanonicalJson }
  | { readonly ok: false; readonly detail: UnsupportedOptionValueReason };

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function buildEntryKey(file: string, plugin: string, ruleId: string): string {
  return `${file}\0${plugin}\0${ruleId}`;
}

function normalizeEnabledSeverity(value: unknown): Exclude<FrameworkRuleSeverity, 'off'> {
  if (value === 'warn' || value === 1) return 'warn';
  if (value === 'error' || value === 2) return 'error';
  throw new Error('Expected enabled rule severity');
}

function resolveMaxWitnesses(options?: FrameworkRulePinImpactOptions): number {
  if (options === undefined) return FRAMEWORK_RULE_PIN_IMPACT_LIMITS.maxWitnessesPerPlugin;
  if (!options || typeof options !== 'object') {
    throw new Error('Invalid pin impact options');
  }
  const value = options.maxWitnessesPerPlugin;
  if (value === undefined) return FRAMEWORK_RULE_PIN_IMPACT_LIMITS.maxWitnessesPerPlugin;
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > FRAMEWORK_RULE_PIN_IMPACT_LIMITS.maxWitnessesPerPlugin
  ) {
    throw new Error('maxWitnessesPerPlugin must be a positive integer within limit');
  }
  return value;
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

function sortByFileAndRule<T extends { readonly file: string; readonly ruleId: string }>(
  items: readonly T[],
): readonly T[] {
  return Object.freeze(
    [...items].sort((a, b) => compareText(a.file, b.file) || compareText(a.ruleId, b.ruleId)),
  );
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

function indexEntries(
  entries: readonly FrameworkRuleOptionEntry[],
): Map<string, FrameworkRuleOptionEntry> {
  const map = new Map<string, FrameworkRuleOptionEntry>();
  for (const entry of entries) {
    map.set(buildEntryKey(entry.file, entry.plugin, entry.ruleId), entry);
  }
  return map;
}

function readRawOptions(entry: FrameworkRuleOptionEntry): {
  readonly hasOptions: boolean;
  readonly rawOptions: unknown;
} {
  const hasOptions = Object.hasOwn(entry, 'options') && entry.options !== undefined;
  return {
    hasOptions,
    rawOptions: hasOptions ? entry.options : MISSING_OPTION,
  };
}

function validatePinVersion(version: string | undefined, label: string): string {
  if (
    typeof version !== 'string' ||
    version.trim().length === 0 ||
    version !== version.trim() ||
    version.length > FRAMEWORK_RULE_OPTION_DRIFT_LIMITS.maxIdentifierLength ||
    unsafeCharacters(version)
  ) {
    throw new Error(`Invalid ${label}`);
  }
  return version;
}

interface PluginAccumulator {
  readonly plugin: string;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly affectedFiles: Set<string>;
  readonly witnesses: FrameworkRulePinWitness[];
  readonly settingsChanged: FrameworkRulePinSettingsChange[];
  readonly unsupported: FrameworkRulePinUnsupportedEntry[];
}

/**
 * Group retained enabled framework lint rules whose plugin version changed
 * across two caller-supplied snapshots. Separates rules with identical effective
 * settings (which lose reproducible comparison) from changed settings and
 * unsupported comparison inputs. Never loads plugins, executes repository
 * configuration, copies raw option values, or asserts a version change caused a
 * defect.
 */
export function summarizeFrameworkRulePinImpact(
  input: FrameworkRuleOptionDriftInput,
  options?: FrameworkRulePinImpactOptions,
): FrameworkRulePinImpactResult {
  const maxWitnesses = resolveMaxWitnesses(options);
  const drift = compareFrameworkRuleOptionDrift(input);
  if (drift.status === 'unavailable') {
    return Object.freeze({
      status: 'unavailable',
      side: drift.side,
      reason: drift.reason,
    });
  }

  const beforePins = new Map(input.before.plugins.map((pin) => [pin.plugin, pin.version]));
  const afterPins = new Map(input.after.plugins.map((pin) => [pin.plugin, pin.version]));
  const beforeEntries = indexEntries(input.before.entries);
  const afterEntries = indexEntries(input.after.entries);

  const byPlugin = new Map<string, PluginAccumulator>();
  const otherExclusions: FrameworkRulePinOtherExclusion[] = [];

  for (const exclusion of drift.excluded) {
    if (exclusion.reason !== 'plugin_version_changed') {
      otherExclusions.push(Object.freeze({ ...exclusion }));
      continue;
    }

    const beforeVersion = validatePinVersion(
      beforePins.get(exclusion.plugin),
      'before plugin version',
    );
    const afterVersion = validatePinVersion(
      afterPins.get(exclusion.plugin),
      'after plugin version',
    );

    let group = byPlugin.get(exclusion.plugin);
    if (!group) {
      group = {
        plugin: exclusion.plugin,
        beforeVersion,
        afterVersion,
        affectedFiles: new Set<string>(),
        witnesses: [],
        settingsChanged: [],
        unsupported: [],
      };
      byPlugin.set(exclusion.plugin, group);
    }

    const key = buildEntryKey(exclusion.file, exclusion.plugin, exclusion.ruleId);
    const beforeEntry = beforeEntries.get(key);
    const afterEntry = afterEntries.get(key);
    if (!beforeEntry || !afterEntry) {
      throw new Error(
        `Missing paired entry for ${exclusion.file} / ${exclusion.plugin} / ${exclusion.ruleId}`,
      );
    }

    const severity = normalizeEnabledSeverity(beforeEntry.severity);
    const beforeRaw = readRawOptions(beforeEntry);
    const beforeCanonical = validateAndCanonicalize(beforeRaw.rawOptions, !beforeRaw.hasOptions);
    if (!beforeCanonical.ok) {
      group.unsupported.push(
        Object.freeze({
          file: exclusion.file,
          ruleId: exclusion.ruleId,
          side: 'before',
          reason: 'unsupported_value',
          detail: beforeCanonical.detail,
        }),
      );
      continue;
    }

    const afterRaw = readRawOptions(afterEntry);
    const afterCanonical = validateAndCanonicalize(afterRaw.rawOptions, !afterRaw.hasOptions);
    if (!afterCanonical.ok) {
      group.unsupported.push(
        Object.freeze({
          file: exclusion.file,
          ruleId: exclusion.ruleId,
          side: 'after',
          reason: 'unsupported_value',
          detail: afterCanonical.detail,
        }),
      );
      continue;
    }

    if (canonicalEqual(beforeCanonical.value, afterCanonical.value)) {
      group.affectedFiles.add(exclusion.file);
      group.witnesses.push(
        Object.freeze({
          file: exclusion.file,
          ruleId: exclusion.ruleId,
          severity,
        }),
      );
    } else {
      group.settingsChanged.push(
        Object.freeze({
          file: exclusion.file,
          ruleId: exclusion.ruleId,
          severity,
          reason: 'options_changed',
        }),
      );
    }
  }

  const affectedPlugins = Object.freeze(
    [...byPlugin.values()]
      .sort(
        (a, b) =>
          compareText(a.plugin, b.plugin) ||
          compareText(a.beforeVersion, b.beforeVersion) ||
          compareText(a.afterVersion, b.afterVersion),
      )
      .map((group) => {
        const sortedWitnesses = sortByFileAndRule(group.witnesses);
        const witnesses = Object.freeze(sortedWitnesses.slice(0, maxWitnesses));
        return Object.freeze({
          plugin: group.plugin,
          beforeVersion: group.beforeVersion,
          afterVersion: group.afterVersion,
          affectedFileCount: group.affectedFiles.size,
          affectedRuleEntryCount: sortedWitnesses.length,
          witnesses,
          witnessesTruncated: sortedWitnesses.length > maxWitnesses,
          settingsChanged: sortByFileAndRule(group.settingsChanged),
          unsupported: sortByFileAndRule(group.unsupported),
        });
      }),
  );

  return Object.freeze({
    status: drift.status,
    before: drift.before,
    after: drift.after,
    affectedPlugins,
    otherExclusions: sortByAttribution(otherExclusions),
    settingsChangedCount: drift.changes.length,
    skippedCount: drift.skippedCount,
  });
}
