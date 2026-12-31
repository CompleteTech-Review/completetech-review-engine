import { indexChangedLines, repositoryRelativePath, type ChangedFile } from './changed-lines.js';
import { NormalizationError } from './sarif.js';
import type { RuffChangeEvidence } from './ruff-change-evidence.js';

export const RUFF_RULE_SELECTION_MAX_FILES = 5000;
export const RUFF_RULE_SELECTION_MAX_RULES = 100_000;
const MAX_TOKEN = 256;

export interface RuffRuleInventoryFile {
  readonly path: string;
  readonly ruleIds: readonly string[];
}

/** Already expanded inventory from a trusted configuration extraction boundary. */
export interface RuffRuleInventorySnapshot {
  readonly complete: boolean;
  readonly unsupportedDynamicSettings: boolean;
  readonly toolVersion: string;
  readonly configurationRef: string;
  readonly files: readonly RuffRuleInventoryFile[];
}

export interface RuffRuleFileCorrespondence {
  readonly basePath: string;
  readonly headPath: string;
}

export interface RuffRuleSelectionLossInput {
  readonly base: RuffRuleInventorySnapshot;
  readonly head: RuffRuleInventorySnapshot;
  readonly baseReport: RuffChangeEvidence;
  readonly headReport: RuffChangeEvidence;
  readonly changedFiles: readonly ChangedFile[];
  /** Explicit 1-to-1 correspondence for renamed/moved files; equal paths match implicitly. */
  readonly correspondence: readonly RuffRuleFileCorrespondence[];
}

export type RuffRuleSelectionLossResult =
  | {
      readonly comparable: true;
      readonly evidenceLevel: 'static_tool';
      readonly evidenceVersion: 'ruff-rule-selection-loss-v1';
      readonly tool: { readonly name: 'ruff'; readonly version: string };
      readonly globallyRemovedRules: readonly string[];
      readonly pathLosses: readonly {
        readonly path: string;
        readonly removedRules: readonly string[];
      }[];
      readonly retainedDiagnostics: readonly { readonly path: string; readonly ruleId: string }[];
      readonly cleanChangedFiles: readonly string[];
    }
  | {
      readonly comparable: false;
      readonly evidenceLevel: null;
      readonly evidenceVersion: 'ruff-rule-selection-loss-v1';
      readonly reason:
        | 'incomplete_inventory'
        | 'missing_inventory'
        | 'unsupported_dynamic_settings'
        | 'tool_version_mismatch'
        | 'configuration_mismatch'
        | 'unmatched_file';
    };

function uncertain(
  reason: Extract<RuffRuleSelectionLossResult, { comparable: false }>['reason'],
): RuffRuleSelectionLossResult {
  return Object.freeze({
    comparable: false,
    evidenceLevel: null,
    evidenceVersion: 'ruff-rule-selection-loss-v1',
    reason,
  });
}

function token(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_TOKEN &&
    value.trim() === value
  );
}

function readInventory(value: unknown): Map<string, Set<string>> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NormalizationError('invalid_input');
  const snapshot = value as RuffRuleInventorySnapshot;
  if (snapshot.complete !== true) return null;
  if (snapshot.unsupportedDynamicSettings !== false) return null;
  if (!Array.isArray(snapshot.files) || snapshot.files.length > RUFF_RULE_SELECTION_MAX_FILES)
    throw new NormalizationError('invalid_input');
  const files = new Map<string, Set<string>>();
  let totalRules = 0;
  for (const entry of snapshot.files) {
    if (
      !entry ||
      typeof entry !== 'object' ||
      typeof entry.path !== 'string' ||
      repositoryRelativePath(entry.path, 'invalid_input') !== entry.path ||
      files.has(entry.path) ||
      !Array.isArray(entry.ruleIds)
    )
      throw new NormalizationError('invalid_input');
    totalRules += entry.ruleIds.length;
    if (totalRules > RUFF_RULE_SELECTION_MAX_RULES) throw new NormalizationError('size_limit');
    const rules = new Set<string>();
    for (const id of entry.ruleIds) {
      if (!token(id) || rules.has(id)) throw new NormalizationError('invalid_input');
      rules.add(id);
    }
    files.set(entry.path, rules);
  }
  return files;
}

/** Compare trusted expanded inventories and normalized Ruff reports without invoking Ruff or reading config. */
export function compareRuffRuleSelectionLoss(
  input: RuffRuleSelectionLossInput,
): RuffRuleSelectionLossResult {
  if (!input || typeof input !== 'object') throw new NormalizationError('invalid_input');
  const base = input.base;
  const head = input.head;
  if (
    !base ||
    !head ||
    !token(base.toolVersion) ||
    !token(head.toolVersion) ||
    !token(base.configurationRef) ||
    !token(head.configurationRef)
  )
    throw new NormalizationError('invalid_provenance');
  const baseFiles = readInventory(base);
  const headFiles = readInventory(head);
  if (base.complete !== true || head.complete !== true) return uncertain('incomplete_inventory');
  if (base.unsupportedDynamicSettings !== false || head.unsupportedDynamicSettings !== false)
    return uncertain('unsupported_dynamic_settings');
  if (!baseFiles || !headFiles) return uncertain('missing_inventory');
  if (
    base.toolVersion !== head.toolVersion ||
    input.baseReport?.tool?.version !== base.toolVersion ||
    input.headReport?.tool?.version !== head.toolVersion
  )
    return uncertain('tool_version_mismatch');
  if (base.configurationRef !== head.configurationRef) return uncertain('configuration_mismatch');
  for (const report of [input.baseReport, input.headReport]) {
    if (
      report?.tool?.name !== 'ruff' ||
      report.source !== 'static_tool' ||
      report.evidenceLevel !== 'static_tool' ||
      report.tier !== 0 ||
      !Array.isArray(report.observations)
    )
      return uncertain('missing_inventory');
  }
  const headByBasePath = new Map<string, string>();
  const usedHeadPaths = new Set<string>();
  const changes = indexChangedLines(input.changedFiles);
  if (
    !Array.isArray(input.correspondence) ||
    input.correspondence.length > RUFF_RULE_SELECTION_MAX_FILES
  )
    throw new NormalizationError('invalid_input');
  for (const pair of input.correspondence) {
    if (
      !pair ||
      repositoryRelativePath(pair.basePath, 'invalid_input') !== pair.basePath ||
      repositoryRelativePath(pair.headPath, 'invalid_input') !== pair.headPath ||
      headByBasePath.has(pair.basePath) ||
      usedHeadPaths.has(pair.headPath)
    )
      throw new NormalizationError('invalid_input');
    headByBasePath.set(pair.basePath, pair.headPath);
    usedHeadPaths.add(pair.headPath);
  }
  for (const path of baseFiles.keys()) {
    if (!headByBasePath.has(path) && headFiles.has(path) && !usedHeadPaths.has(path)) {
      headByBasePath.set(path, path);
      usedHeadPaths.add(path);
    }
  }
  for (const pair of input.correspondence) {
    if (!baseFiles.has(pair.basePath) || !headFiles.has(pair.headPath))
      return uncertain('unmatched_file');
  }
  for (const changedPath of changes.keys()) {
    if (!headFiles.has(changedPath)) return uncertain('missing_inventory');
  }
  for (const path of baseFiles.keys())
    if (!headByBasePath.has(path) || !headFiles.has(headByBasePath.get(path)!))
      return uncertain('unmatched_file');

  const globalHeadRules = new Set([...headFiles.values()].flatMap((set) => [...set]));
  const globalBaseRules = new Set([...baseFiles.values()].flatMap((set) => [...set]));
  const globallyRemovedRules = [...globalBaseRules]
    .filter((rule) => !globalHeadRules.has(rule))
    .sort();
  const pathLosses: { path: string; removedRules: string[] }[] = [];
  for (const [basePath, baseRules] of baseFiles) {
    const headPath = headByBasePath.get(basePath)!;
    const current = headFiles.get(headPath)!;
    const removedRules = [...baseRules].filter((rule) => !current.has(rule)).sort();
    if (removedRules.length) pathLosses.push({ path: headPath, removedRules });
  }
  pathLosses.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const cleanChangedFiles = [...changes.keys()]
    .filter(
      (path) =>
        !input.headReport.observations.some((obs) => obs.path === path && obs.overlapsChangedLines),
    )
    .sort();
  const retainedDiagnostics = input.headReport.observations
    .filter((obs) => headFiles.get(obs.path)?.has(obs.ruleId))
    .map(({ path, ruleId }) => ({ path, ruleId }))
    .sort((a, b) =>
      a.path < b.path
        ? -1
        : a.path > b.path
          ? 1
          : a.ruleId < b.ruleId
            ? -1
            : a.ruleId > b.ruleId
              ? 1
              : 0,
    );
  return Object.freeze({
    comparable: true,
    evidenceLevel: 'static_tool',
    evidenceVersion: 'ruff-rule-selection-loss-v1',
    tool: Object.freeze({ name: 'ruff', version: base.toolVersion }),
    globallyRemovedRules: Object.freeze(globallyRemovedRules),
    pathLosses: Object.freeze(
      pathLosses.map((loss) =>
        Object.freeze({ path: loss.path, removedRules: Object.freeze(loss.removedRules) }),
      ),
    ),
    retainedDiagnostics: Object.freeze(retainedDiagnostics.map((entry) => Object.freeze(entry))),
    cleanChangedFiles: Object.freeze(cleanChangedFiles),
  });
}
