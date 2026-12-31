import { repositoryRelativePath } from './changed-lines.js';
import {
  FRAMEWORK_RULE_OPTION_DRIFT_LIMITS as limits,
  type FrameworkRuleConfigSnapshot,
  type FrameworkRuleConfigurationSummary,
  type FrameworkRuleOptionEntry,
  type FrameworkRuleSeverity,
} from './framework-rule-option-drift.js';
import {
  selectFrameworkLintRules,
  type FrameworkRuleSelection,
} from './framework-rule-selection.js';
import type { JsonEvidenceOrigin } from './json-normalizer.js';
import { unsafeCharacters } from './sarif.js';

export interface FrameworkLintFileSnapshot extends Partial<FrameworkRuleConfigSnapshot> {
  readonly origin: JsonEvidenceOrigin;
  /** Attests the file list independently of effective rule extraction. */
  readonly inventoryComplete: boolean;
  readonly files?: readonly {
    readonly file: string;
    readonly status: 'complete' | 'unavailable';
  }[];
  /** Trusted namespace mappings for this extraction. Pins and selected IDs are canonical. */
  readonly aliases?: readonly { readonly alias: string; readonly plugin: string }[];
}

type SelectionFailure = Extract<FrameworkRuleSelection, { status: 'unavailable' }>;
type Side = 'before' | 'after';
type Identity = Pick<FrameworkRuleOptionEntry, 'file' | 'plugin' | 'ruleId'>;
type Loss = Identity & {
  readonly severity: Exclude<FrameworkRuleSeverity, 'off'>;
  readonly reason: 'removed' | 'explicit_off';
};
type Exclusion = Identity &
  (
    | { readonly reason: 'plugin_pin_missing'; readonly side: Side }
    | { readonly reason: 'plugin_version_changed' | 'rule_not_selected' }
  );
type UnavailableFile = { readonly file: string; readonly side: Side };

export type FrameworkLintFileRuleLossResult =
  | {
      readonly status: 'unavailable';
      readonly side: Side;
      readonly reason:
        | SelectionFailure['reason']
        | 'file_inventory_incomplete'
        | 'entries_missing'
        | 'plugins_missing';
    }
  | {
      readonly status: 'compared' | 'incomplete';
      readonly before: FrameworkRuleConfigurationSummary;
      readonly after: FrameworkRuleConfigurationSummary;
      readonly evidenceLevel: 'static_tool' | 'model_inferred';
      readonly losses: readonly Loss[];
      readonly excluded: readonly Exclusion[];
      readonly unavailableFiles: readonly UnavailableFile[];
    };

function invalid(): never {
  throw new Error('Invalid framework file rule snapshot');
}

function checkList(items: readonly unknown[], max: number = limits.maxEntries): void {
  if (!Array.isArray(items) || items.length > max) invalid();
  for (let i = 0; i < items.length; i++) {
    if (!Object.hasOwn(items, i) || items[i] === null || items[i] === undefined) invalid();
  }
}

function identifier(value: string): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > limits.maxIdentifierLength ||
    value.trim() !== value ||
    unsafeCharacters(value)
  )
    invalid();
  return value;
}

function filePath(value: string): string {
  return repositoryRelativePath(identifier(value), 'invalid_input');
}

function severity(value: FrameworkRuleOptionEntry['severity']): FrameworkRuleSeverity {
  if (value === 0 || value === 'off') return 'off';
  if (value === 1 || value === 'warn') return 'warn';
  if (value === 2 || value === 'error') return 'error';
  return invalid();
}

function select(snapshot: FrameworkLintFileSnapshot):
  | SelectionFailure
  | {
      status: 'selected';
      configuration: FrameworkRuleConfigurationSummary;
      ids: ReadonlySet<string>;
    } {
  const input = snapshot.ruleSelection;
  if (!input?.selection || !input.inventory) {
    return { status: 'unavailable', reason: 'configuration_missing' };
  }
  // Bound the selector's filter and copy before calling it.
  checkList(input.inventory);
  for (const item of input.inventory) {
    if (item.ruleIds?.length > limits.maxEntries) invalid();
  }
  const selected = selectFrameworkLintRules(input);
  if (selected.status === 'unavailable') return selected;
  if (!selected.ruleIds.length) return { status: 'unavailable', reason: 'configuration_missing' };
  const ids = new Set(selected.ruleIds.map(identifier));
  if (ids.size !== selected.ruleIds.length) invalid();
  const { source, configurationRef } = selected;
  return { status: 'selected', configuration: Object.freeze({ source, configurationRef }), ids };
}

function index(snapshot: FrameworkLintFileSnapshot) {
  const { files } = snapshot;
  if (snapshot.inventoryComplete !== true || !files)
    return { reason: 'file_inventory_incomplete' } as const;
  const { plugins, entries, aliases = [] } = snapshot;
  if (!entries) return { reason: 'entries_missing' } as const;
  if (!plugins) return { reason: 'plugins_missing' } as const;
  checkList(files);
  checkList(entries);
  checkList(plugins, limits.maxPlugins);
  checkList(aliases, limits.maxPlugins);

  const complete = new Map<string, boolean>();
  for (const row of files) {
    const file = filePath(row.file);
    if (complete.has(file) || (row.status !== 'complete' && row.status !== 'unavailable'))
      invalid();
    complete.set(file, row.status === 'complete');
  }

  const pins = new Map<string, string>();
  for (const pin of plugins) {
    const plugin = identifier(pin.plugin);
    if (pins.has(plugin)) invalid();
    pins.set(plugin, identifier(pin.version));
  }

  const names = new Map<string, string>();
  for (const mapping of aliases) {
    const alias = identifier(mapping.alias);
    const plugin = identifier(mapping.plugin);
    if (names.has(alias) || pins.has(alias) || !pins.has(plugin)) invalid();
    names.set(alias, plugin);
  }

  const rules = new Map<string, Identity & { severity: FrameworkRuleSeverity }>();
  for (const entry of entries) {
    const file = filePath(entry.file);
    if (!complete.has(file)) invalid();
    const name = identifier(entry.plugin);
    const plugin = names.get(name) ?? name;
    const raw = identifier(entry.ruleId);
    const slash = raw.lastIndexOf('/');
    const namespace = raw.slice(0, slash);
    if (slash < 1 || slash === raw.length - 1 || (names.get(namespace) ?? namespace) !== plugin)
      invalid();
    const ruleId = identifier(plugin + raw.slice(slash));
    // Validated identifiers exclude NUL, so key order is also tuple order.
    const key = [file, plugin, ruleId].join('\0');
    if (rules.has(key)) invalid();
    rules.set(key, { file, plugin, ruleId, severity: severity(entry.severity) });
  }
  return { complete, pins, rules };
}

/** Compare trusted effective configurations, never diagnostics or raw option values. */
export function compareFrameworkLintFileRuleLoss(input: {
  readonly before: FrameworkLintFileSnapshot;
  readonly after: FrameworkLintFileSnapshot;
}): FrameworkLintFileRuleLossResult {
  const base = select(input.before);
  if (base.status === 'unavailable') {
    return Object.freeze({ status: 'unavailable', side: 'before', reason: base.reason });
  }
  const head = select(input.after);
  if (head.status === 'unavailable') {
    return Object.freeze({ status: 'unavailable', side: 'after', reason: head.reason });
  }
  const before = index(input.before);
  if (before.reason)
    return Object.freeze({ status: 'unavailable', side: 'before', reason: before.reason });
  const after = index(input.after);
  if (after.reason)
    return Object.freeze({ status: 'unavailable', side: 'after', reason: after.reason });

  const unavailableFiles: UnavailableFile[] = [];
  for (const file of [...before.complete.keys()].sort()) {
    if (!after.complete.has(file)) continue;
    if (!before.complete.get(file)) unavailableFiles.push(Object.freeze({ file, side: 'before' }));
    if (!after.complete.get(file)) unavailableFiles.push(Object.freeze({ file, side: 'after' }));
  }

  const losses: Loss[] = [];
  const excluded: Exclusion[] = [];
  for (const key of [...before.rules.keys()].sort()) {
    const { file, plugin, ruleId, severity } = before.rules.get(key)!;
    if (
      severity === 'off' ||
      !base.ids.has(ruleId) ||
      !before.complete.get(file) ||
      !after.complete.get(file)
    )
      continue;

    const identity = { file, plugin, ruleId };
    if (!head.ids.has(ruleId)) {
      excluded.push(Object.freeze({ ...identity, reason: 'rule_not_selected' }));
    } else if (!before.pins.has(plugin) || !after.pins.has(plugin)) {
      const side = before.pins.has(plugin) ? 'after' : 'before';
      excluded.push(Object.freeze({ ...identity, reason: 'plugin_pin_missing', side }));
    } else if (before.pins.get(plugin) !== after.pins.get(plugin)) {
      excluded.push(Object.freeze({ ...identity, reason: 'plugin_version_changed' }));
    } else {
      const current = after.rules.get(key);
      if (!current || current.severity === 'off') {
        losses.push(
          Object.freeze({
            ...identity,
            severity,
            reason: current ? 'explicit_off' : 'removed',
          }),
        );
      }
    }
  }

  const executed = input.before.origin === 'executed' && input.after.origin === 'executed';
  return Object.freeze({
    status: excluded.length || unavailableFiles.length ? 'incomplete' : 'compared',
    before: base.configuration,
    after: head.configuration,
    evidenceLevel: executed ? 'static_tool' : 'model_inferred',
    losses: Object.freeze(losses),
    excluded: Object.freeze(excluded),
    unavailableFiles: Object.freeze(unavailableFiles),
  });
}
