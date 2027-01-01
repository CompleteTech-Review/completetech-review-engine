import {
  selectFrameworkLintRules,
  type FrameworkLintExecutionFixture,
} from './framework-rule-selection.js';
import type { ToolConfigSelectionInput } from './tool-config-source.js';

const ENTRY_LIMIT = 1000;
const RULE_LIMIT = 10000;
const TEXT = /^[A-Za-z0-9@][A-Za-z0-9@._/-]{0,255}$/u;

export interface FrameworkPluginInventory {
  readonly source: 'platform' | 'repository';
  readonly configurationRef: string;
  /** Caller attests that all installed framework plugins and their exports are listed. */
  readonly complete: boolean;
  readonly coreRuleNames: readonly string[];
  readonly aliases: readonly { readonly namespace: string; readonly packageName: string }[];
  readonly plugins: readonly {
    readonly packageName: string;
    readonly version: string;
    readonly ruleNames: readonly string[];
  }[];
}

export interface FrameworkPluginExecutionFixture extends FrameworkLintExecutionFixture {
  /** Plugin package versions observed by the execution fixture. */
  readonly pluginVersions: Readonly<Record<string, string>>;
}

export type FrameworkPluginRuleResolution =
  | {
      readonly status: 'resolved';
      readonly source: 'platform' | 'repository';
      readonly configurationRef: string;
      readonly ruleIds: readonly string[];
      readonly missingRuleIds: readonly string[];
      readonly evidenceCeiling: 'static_tool';
    }
  | {
      readonly status: 'unknown';
      readonly reason: 'incomplete_inventory' | 'invalid_inventory';
      readonly evidenceCeiling: 'static_tool';
    }
  | { readonly status: 'unavailable'; readonly reason: string };

function validText(value: unknown): value is string {
  return typeof value === 'string' && TEXT.test(value);
}

function splitRuleId(ruleId: string): { namespace?: string; ruleName: string } | undefined {
  if (!ruleId.startsWith('@')) {
    const slash = ruleId.indexOf('/');
    return slash < 0
      ? { ruleName: ruleId }
      : slash === 0 || slash === ruleId.length - 1
        ? undefined
        : { namespace: ruleId.slice(0, slash), ruleName: ruleId.slice(slash + 1) };
  }
  const slash = ruleId.indexOf('/');
  if (slash < 2 || slash === ruleId.length - 1) return undefined;
  return { namespace: ruleId.slice(0, slash), ruleName: ruleId.slice(slash + 1) };
}

function unavailable(reason: string): FrameworkPluginRuleResolution {
  return Object.freeze({ status: 'unavailable', reason });
}

/** Resolves selected ESLint IDs against independent, version-bound plugin export evidence. */
export function resolveFrameworkPluginRules(input: {
  readonly selection: ToolConfigSelectionInput;
  readonly inventory: FrameworkPluginInventory;
  readonly execution: FrameworkPluginExecutionFixture;
  readonly ruleIds: readonly string[];
}): FrameworkPluginRuleResolution {
  if (!input || typeof input !== 'object')
    return { status: 'unknown', reason: 'invalid_inventory', evidenceCeiling: 'static_tool' };
  const selected = selectFrameworkLintRules({
    selection: input.selection,
    inventory: input.inventory
      ? [
          {
            source: input.inventory.source,
            configurationRef: input.inventory.configurationRef,
            ruleIds: Array.isArray(input.ruleIds) ? input.ruleIds : [],
          },
        ]
      : [],
    execution: input.execution,
  });
  if (selected.status === 'unavailable') return unavailable(selected.reason);
  const inventory = input.inventory;
  const execution = input.execution;
  if (
    !inventory ||
    typeof inventory !== 'object' ||
    !Array.isArray(inventory.coreRuleNames) ||
    inventory.coreRuleNames.length > ENTRY_LIMIT ||
    !Array.isArray(inventory.aliases) ||
    inventory.aliases.length > ENTRY_LIMIT ||
    !Array.isArray(inventory.plugins) ||
    inventory.plugins.length > ENTRY_LIMIT ||
    !Array.isArray(input.ruleIds) ||
    input.ruleIds.length > RULE_LIMIT ||
    !execution ||
    typeof execution !== 'object' ||
    !execution.pluginVersions ||
    typeof execution.pluginVersions !== 'object'
  )
    return { status: 'unknown', reason: 'invalid_inventory', evidenceCeiling: 'static_tool' };

  const core = new Set<string>();
  for (const name of inventory.coreRuleNames) {
    if (!validText(name) || name.includes('/') || core.has(name))
      return { status: 'unknown', reason: 'invalid_inventory', evidenceCeiling: 'static_tool' };
    core.add(name);
  }
  const aliases = new Map<string, string>();
  const aliasPackages = new Set<string>();
  for (const alias of inventory.aliases) {
    if (
      !alias ||
      !validText(alias.namespace) ||
      alias.namespace.includes('/') ||
      !validText(alias.packageName) ||
      aliases.has(alias.namespace) ||
      aliasPackages.has(alias.packageName)
    )
      return { status: 'unknown', reason: 'invalid_inventory', evidenceCeiling: 'static_tool' };
    aliases.set(alias.namespace, alias.packageName);
    aliasPackages.add(alias.packageName);
  }
  const plugins = new Map<string, (typeof inventory.plugins)[number]>();
  for (const plugin of inventory.plugins) {
    if (
      !plugin ||
      !validText(plugin.packageName) ||
      !validText(plugin.version) ||
      !Array.isArray(plugin.ruleNames) ||
      plugin.ruleNames.length > RULE_LIMIT ||
      plugins.has(plugin.packageName)
    )
      return { status: 'unknown', reason: 'invalid_inventory', evidenceCeiling: 'static_tool' };
    const names = new Set<string>();
    for (const name of plugin.ruleNames) {
      if (!validText(name) || name.includes('/') || names.has(name))
        return { status: 'unknown', reason: 'invalid_inventory', evidenceCeiling: 'static_tool' };
      names.add(name);
    }
    plugins.set(plugin.packageName, plugin);
    if (execution.pluginVersions[plugin.packageName] !== plugin.version)
      return unavailable('execution_mismatch');
  }
  if ([...aliases.values()].some((packageName) => !plugins.has(packageName)))
    return { status: 'unknown', reason: 'invalid_inventory', evidenceCeiling: 'static_tool' };

  const uniqueRules = new Set<string>();
  for (const ruleId of input.ruleIds) {
    if (!validText(ruleId) || uniqueRules.has(ruleId) || !splitRuleId(ruleId))
      return { status: 'unknown', reason: 'invalid_inventory', evidenceCeiling: 'static_tool' };
    uniqueRules.add(ruleId);
  }
  const ruleIds = [...uniqueRules].sort();
  const missing: string[] = [];
  for (const ruleId of ruleIds) {
    const parsed = splitRuleId(ruleId)!;
    if (!parsed.namespace) {
      if (!core.has(parsed.ruleName)) missing.push(ruleId);
      continue;
    }
    const packageName = aliases.get(parsed.namespace);
    const plugin = packageName ? plugins.get(packageName) : undefined;
    if (!plugin || !plugin.ruleNames.includes(parsed.ruleName)) missing.push(ruleId);
  }
  if (missing.length > 0 && inventory.complete !== true)
    return { status: 'unknown', reason: 'incomplete_inventory', evidenceCeiling: 'static_tool' };
  if (inventory.complete !== true)
    return { status: 'unknown', reason: 'incomplete_inventory', evidenceCeiling: 'static_tool' };
  return Object.freeze({
    status: 'resolved',
    source: selected.source,
    configurationRef: selected.configurationRef,
    ruleIds: Object.freeze(ruleIds),
    missingRuleIds: Object.freeze(missing.sort()),
    evidenceCeiling: 'static_tool',
  });
}
