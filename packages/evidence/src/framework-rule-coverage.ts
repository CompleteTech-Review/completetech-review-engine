import {
  selectFrameworkLintRules,
  type FrameworkLintExecutionFixture,
  type FrameworkRuleSetInventoryEntry,
} from './framework-rule-selection.js';
import type { ToolConfigSelectionInput } from './tool-config-source.js';

export interface FrameworkEffectiveSettingsFile {
  readonly source: 'platform' | 'repository';
  readonly configurationRef: string;
  readonly path: string;
  /** False means omitted rule settings cannot be interpreted as absent. */
  readonly complete: boolean;
  /** Explicit effective ESLint settings; values may use ESLint severity forms. */
  readonly rules: Readonly<Record<string, unknown>>;
}

export interface FrameworkRuleCoverageInput {
  readonly selection: ToolConfigSelectionInput;
  readonly inventory: readonly FrameworkRuleSetInventoryEntry[];
  readonly execution: FrameworkLintExecutionFixture;
  readonly reviewedFiles: readonly string[];
  readonly effectiveSettings: readonly FrameworkEffectiveSettingsFile[];
  /** Rule diagnostics supplied as data; never used to infer effective settings. */
  readonly diagnostics: readonly { readonly path: string; readonly ruleId: string }[];
}

export type FrameworkRuleCoverageObservation = {
  readonly source: 'platform' | 'repository';
  readonly configurationRef: string;
  readonly path: string;
  readonly ruleId: string;
  readonly state:
    'disabled' | 'ran_with_diagnostics' | 'ran_without_diagnostics' | 'absent' | 'unknown';
  readonly diagnosticCount: number;
};

export type FrameworkRuleCoverageResult =
  | {
      readonly status: 'complete' | 'incomplete';
      readonly reason?: 'partial_effective_settings';
      readonly source: 'platform' | 'repository';
      readonly configurationRef: string;
      readonly observations: readonly FrameworkRuleCoverageObservation[];
      readonly evidenceLevel: 'static_tool';
      readonly tier: 0;
    }
  | {
      readonly status: 'unavailable';
      readonly reason: string;
      readonly observations: readonly [];
      readonly evidenceLevel: 'static_tool';
      readonly tier: 0;
    };

function severity(value: unknown): 0 | 1 | 2 | undefined {
  const candidate = Array.isArray(value) ? value[0] : value;
  if (candidate === 0 || candidate === 'off') return 0;
  if (candidate === 1 || candidate === 'warn') return 1;
  if (candidate === 2 || candidate === 'error') return 2;
  return undefined;
}

/** Reconcile selected rule IDs with explicit, per-file effective settings evidence. */
export function reconcileFrameworkRuleCoverage(
  input: FrameworkRuleCoverageInput,
): FrameworkRuleCoverageResult {
  const selected = selectFrameworkLintRules(input);
  if (selected.status !== 'selected')
    return {
      status: 'unavailable',
      reason: selected.reason,
      observations: [],
      evidenceLevel: 'static_tool',
      tier: 0,
    };

  const relevant = input.effectiveSettings.filter(
    (file) =>
      file.source === selected.source && file.configurationRef === selected.configurationRef,
  );
  const observations: FrameworkRuleCoverageObservation[] = [];
  let incomplete = false;
  for (const path of input.reviewedFiles) {
    const matches = relevant.filter((file) => file.path === path);
    const file = matches.length === 1 ? matches[0] : undefined;
    if (matches.length !== 1 || !file?.complete) incomplete = true;
    for (const ruleId of selected.ruleIds) {
      const diagnosticCount = input.diagnostics.filter(
        (item) => item.path === path && item.ruleId === ruleId,
      ).length;
      const configured = file ? severity(file.rules[ruleId]) : undefined;
      let state: FrameworkRuleCoverageObservation['state'];
      if (configured === 0) state = 'disabled';
      else if (configured === 1 || configured === 2)
        state = diagnosticCount > 0 ? 'ran_with_diagnostics' : 'ran_without_diagnostics';
      else if (file?.complete && !Object.hasOwn(file.rules, ruleId)) state = 'absent';
      else state = 'unknown';
      observations.push({
        source: selected.source,
        configurationRef: selected.configurationRef,
        path,
        ruleId,
        state,
        diagnosticCount,
      });
    }
  }
  const result = {
    status: incomplete ? ('incomplete' as const) : ('complete' as const),
    ...(incomplete ? { reason: 'partial_effective_settings' as const } : {}),
    source: selected.source,
    configurationRef: selected.configurationRef,
    observations: Object.freeze(observations),
    evidenceLevel: 'static_tool' as const,
    tier: 0 as const,
  };
  return Object.freeze(result);
}
