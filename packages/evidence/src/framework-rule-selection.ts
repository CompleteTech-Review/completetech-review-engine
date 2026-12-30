import { selectToolConfigSource, type ToolConfigSelectionInput } from './tool-config-source.js';

/** A trusted, pre-reviewed inventory entry. Its rule IDs are supplied independently of the PR. */
export interface FrameworkRuleSetInventoryEntry {
  readonly source: 'platform' | 'repository';
  readonly configurationRef: string;
  readonly ruleIds: readonly string[];
}

export interface FrameworkLintExecutionFixture {
  /** Namespace attested by the trusted execution fixture. */
  readonly source: 'platform' | 'repository';
  /** Reference attested by the trusted execution fixture. */
  readonly configurationRef?: string;
}

export interface FrameworkRuleSelectionInput {
  readonly selection: ToolConfigSelectionInput;
  readonly inventory: readonly FrameworkRuleSetInventoryEntry[];
  readonly execution: FrameworkLintExecutionFixture;
}

export type FrameworkRuleSelection =
  | {
      readonly status: 'selected';
      readonly source: 'platform' | 'repository';
      readonly configurationRef: string;
      readonly ruleIds: readonly string[];
    }
  | {
      readonly status: 'unavailable';
      readonly reason:
        | 'repository_identity_unknown'
        | 'repository_config_invalid'
        | 'platform_config_unavailable'
        | 'configuration_missing'
        | 'configuration_ambiguous'
        | 'execution_mismatch';
    };

/** Resolve selected rules from trusted inventory only after the execution fixture agrees. */
export function selectFrameworkLintRules(
  input: FrameworkRuleSelectionInput,
): FrameworkRuleSelection {
  const selected = selectToolConfigSource(input.selection);
  if (selected.status === 'unavailable') return selected;

  const matches = input.inventory.filter(
    (entry) =>
      entry.source === selected.source && entry.configurationRef === selected.configurationRef,
  );
  if (matches.length === 0)
    return Object.freeze({ status: 'unavailable', reason: 'configuration_missing' });
  if (matches.length !== 1)
    return Object.freeze({ status: 'unavailable', reason: 'configuration_ambiguous' });
  if (
    input.execution?.source !== selected.source ||
    input.execution?.configurationRef !== selected.configurationRef
  )
    return Object.freeze({ status: 'unavailable', reason: 'execution_mismatch' });

  const ruleIds = matches[0]?.ruleIds;
  if (!Array.isArray(ruleIds))
    return Object.freeze({ status: 'unavailable', reason: 'configuration_missing' });
  return Object.freeze({
    status: 'selected',
    source: selected.source,
    configurationRef: selected.configurationRef,
    ruleIds: Object.freeze([...ruleIds]),
  });
}
