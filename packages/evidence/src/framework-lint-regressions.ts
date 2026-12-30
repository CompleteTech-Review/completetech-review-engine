import type { ChangedFile, ChangeMatch } from './changed-lines.js';
import {
  projectFrameworkLintEvidence,
  type FrameworkLintEvidence,
} from './framework-lint-evidence.js';
import {
  TOOL_JSON_MAX_RESULTS,
  type JsonEvidenceOrigin,
  type NormalizedJsonResult,
} from './json-normalizer.js';
import { NormalizationError, unsafeCharacters, type TrustedToolProvenance } from './sarif.js';
import { selectToolConfigSource, type ToolConfigSelectionInput } from './tool-config-source.js';

export const FRAMEWORK_LINT_REGRESSIONS_VERSION = '1.0.0';
const MAX_PLUGINS = 200;
const MAX_PLUGIN_NAME = 256;
const MAX_PLUGIN_VERSION = 128;
const MAX_OCCURRENCE_ID = 256;
const MAX_RULE_ID = 512;
const MAX_PATH = 4096;

export type FrameworkLintSeverity = 'high' | 'medium' | 'info';

export type FrameworkLintClassification = 'new' | 'escalation' | 'existing' | 'indeterminate';

export type FrameworkLintIncomparableReason =
  | 'config_unavailable'
  | 'config_source_mismatch'
  | 'tool_version_mismatch'
  | 'origin_mismatch'
  | 'plugin_mismatch'
  | 'rule_selection_mismatch'
  | 'ambiguous_identity';

export interface FrameworkPluginPin {
  readonly name: string;
  readonly version: string;
}

/**
 * Independently supplied identity binding a diagnostic occurrence to a stable ID.
 * `indexInFile` is the zero-based position among active selected diagnostics with
 * the same normalized `path` and `ruleId` in report order.
 */
export interface FrameworkLintOccurrenceIdentity {
  readonly id: string;
  readonly path: string;
  readonly ruleId: string;
  readonly indexInFile: number;
}

export interface FrameworkLintSnapshot {
  /** Raw ESLint JSON bytes produced for this snapshot. */
  readonly report: Uint8Array;
  /** Trusted Tier 0 ESLint provenance (never taken from report contents). */
  readonly provenance: TrustedToolProvenance;
  /** Attested execution origin; only `'executed'` yields `static_tool`. */
  readonly origin: JsonEvidenceOrigin;
  /** Explicit selected framework rule IDs for this snapshot. */
  readonly ruleIds: readonly string[];
  /** Pinned ESLint framework plugin versions used for this snapshot. */
  readonly plugins: readonly FrameworkPluginPin[];
  /** Repository identity and trusted config reference selection input. */
  readonly configSelection: ToolConfigSelectionInput;
  /** Optional repository root for path normalization. */
  readonly repositoryRoot?: string;
  /** Independently supplied stable occurrence identities for active diagnostics. */
  readonly occurrenceIdentities: readonly FrameworkLintOccurrenceIdentity[];
  /** Whether the snapshot output is complete (not truncated or omitted). */
  readonly complete: boolean;
}

export interface CompareFrameworkLintInput {
  readonly base: FrameworkLintSnapshot;
  readonly head: FrameworkLintSnapshot;
  readonly changedFiles: readonly ChangedFile[];
}

export interface FrameworkLintComparisonEntry {
  readonly id: string;
  readonly ruleId: string;
  readonly path: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly change: ChangeMatch;
  readonly severity: FrameworkLintSeverity;
  readonly previousSeverity: FrameworkLintSeverity | null;
  readonly classification: FrameworkLintClassification;
  readonly source: 'static_tool' | 'model';
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
}

export interface FrameworkLintComparisonProvenance {
  readonly comparatorVersion: typeof FRAMEWORK_LINT_REGRESSIONS_VERSION;
  readonly toolName: 'eslint';
  readonly toolVersion: string;
  readonly tier: 0;
  readonly origin: JsonEvidenceOrigin;
  readonly source: 'static_tool' | 'model';
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
  readonly configSource: 'platform' | 'repository';
  readonly configurationRef: string;
  readonly plugins: readonly FrameworkPluginPin[];
  readonly ruleIds: readonly string[];
}

export interface FrameworkLintCompleteness {
  readonly base: boolean;
  readonly head: boolean;
  readonly baseParseErrorCount: number;
  readonly headParseErrorCount: number;
  readonly partial: boolean;
  readonly absenceClaimAllowed: boolean;
}

export interface FrameworkLintComparedResult {
  readonly status: 'compared';
  readonly provenance: FrameworkLintComparisonProvenance;
  readonly completeness: FrameworkLintCompleteness;
  readonly newDiagnostics: readonly FrameworkLintComparisonEntry[];
  readonly escalations: readonly FrameworkLintComparisonEntry[];
  readonly existing: readonly FrameworkLintComparisonEntry[];
  readonly indeterminate: readonly FrameworkLintComparisonEntry[];
}

export interface FrameworkLintIncomparableResult {
  readonly status: 'incomparable';
  readonly reason: FrameworkLintIncomparableReason;
  readonly configReason?:
    'repository_identity_unknown' | 'repository_config_invalid' | 'platform_config_unavailable';
}

export type FrameworkLintComparisonResult =
  FrameworkLintComparedResult | FrameworkLintIncomparableResult;

const SEVERITY_RANK: Readonly<Record<FrameworkLintSeverity, number>> = {
  info: 0,
  medium: 1,
  high: 2,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertCleanToken(value: unknown, maxLength: number): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > maxLength ||
    unsafeCharacters(value)
  ) {
    throw new NormalizationError('invalid_input');
  }
  return value;
}

function validatePlugins(value: unknown): Map<string, string> {
  if (!Array.isArray(value)) throw new NormalizationError('invalid_input');
  if (value.length > MAX_PLUGINS) throw new NormalizationError('size_limit');
  const map = new Map<string, string>();
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.hasOwn(value, i)) throw new NormalizationError('invalid_input');
    const item = value[i];
    if (!isRecord(item)) throw new NormalizationError('invalid_input');
    const name = assertCleanToken(item.name, MAX_PLUGIN_NAME);
    const version = assertCleanToken(item.version, MAX_PLUGIN_VERSION);
    if (map.has(name)) throw new NormalizationError('invalid_input');
    map.set(name, version);
  }
  return map;
}

function pluginsEqual(a: Map<string, string>, b: Map<string, string>): boolean {
  if (a.size !== b.size) return false;
  for (const [name, version] of a) {
    if (b.get(name) !== version) return false;
  }
  return true;
}

function sameRuleSelection(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  for (const id of b) {
    if (!setA.has(id)) return false;
  }
  return true;
}

function occurrenceSlotKey(path: string, ruleId: string, indexInFile: number): string {
  return JSON.stringify([path, ruleId, indexInFile]);
}

function bindIdentities(
  evidence: FrameworkLintEvidence,
  identities: unknown,
): { ok: true; byId: Map<string, NormalizedJsonResult> } | { ok: false } {
  if (!Array.isArray(identities)) throw new NormalizationError('invalid_input');
  if (identities.length > TOOL_JSON_MAX_RESULTS) throw new NormalizationError('size_limit');

  const slotToId = new Map<string, string>();
  const seenIds = new Set<string>();
  let ambiguous = false;

  for (let i = 0; i < identities.length; i += 1) {
    if (!Object.hasOwn(identities, i)) throw new NormalizationError('invalid_input');
    const item = identities[i];
    if (!isRecord(item)) throw new NormalizationError('invalid_input');
    const id = assertCleanToken(item.id, MAX_OCCURRENCE_ID);
    const path = assertCleanToken(item.path, MAX_PATH);
    const ruleId = assertCleanToken(item.ruleId, MAX_RULE_ID);
    const indexInFile = item.indexInFile;
    if (!Number.isSafeInteger(indexInFile) || (indexInFile as number) < 0) {
      throw new NormalizationError('invalid_input');
    }
    const slot = occurrenceSlotKey(path, ruleId, indexInFile as number);
    if (seenIds.has(id) || slotToId.has(slot)) {
      ambiguous = true;
      continue;
    }
    seenIds.add(id);
    slotToId.set(slot, id);
  }

  if (ambiguous) return { ok: false };

  const counts = new Map<string, number>();
  const byId = new Map<string, NormalizedJsonResult>();
  for (const diag of evidence.diagnostics) {
    if (typeof diag.ruleId !== 'string') return { ok: false };
    const counterKey = JSON.stringify([diag.path, diag.ruleId]);
    const indexInFile = counts.get(counterKey) ?? 0;
    counts.set(counterKey, indexInFile + 1);
    const slot = occurrenceSlotKey(diag.path, diag.ruleId, indexInFile);
    const id = slotToId.get(slot);
    if (id === undefined || byId.has(id)) return { ok: false };
    byId.set(id, diag);
  }

  return { ok: true, byId };
}

function validateSnapshot(snapshot: unknown): FrameworkLintSnapshot {
  if (!isRecord(snapshot) || typeof snapshot.complete !== 'boolean') {
    throw new NormalizationError('invalid_input');
  }
  return snapshot as unknown as FrameworkLintSnapshot;
}

function incomparable(
  reason: FrameworkLintIncomparableReason,
  configReason?: FrameworkLintIncomparableResult['configReason'],
): FrameworkLintIncomparableResult {
  return Object.freeze({
    status: 'incomparable',
    reason,
    ...(configReason === undefined ? {} : { configReason }),
  });
}

/**
 * Internal paired FrontendForge comparison over two `projectFrameworkLintEvidence`
 * snapshots. It executes no ESLint binary or repository configuration, keeps raw
 * diagnostic prose out of results, and requires comparable provenance, plugin pins,
 * rule selection, config source (enforcing platform configuration on forks), and
 * unambiguous independently supplied occurrence identities.
 */
export function compareFrameworkLintSnapshots(
  input: CompareFrameworkLintInput,
): FrameworkLintComparisonResult {
  if (!isRecord(input) || !Array.isArray(input.changedFiles)) {
    throw new NormalizationError('invalid_input');
  }
  const base = validateSnapshot(input.base);
  const head = validateSnapshot(input.head);

  const basePlugins = validatePlugins(base.plugins);
  const headPlugins = validatePlugins(head.plugins);

  const baseEvidence = projectFrameworkLintEvidence(
    base.report,
    base.provenance,
    input.changedFiles,
    {
      origin: base.origin,
      ruleIds: base.ruleIds,
      ...(base.repositoryRoot === undefined ? {} : { repositoryRoot: base.repositoryRoot }),
    },
  );
  const headEvidence = projectFrameworkLintEvidence(
    head.report,
    head.provenance,
    input.changedFiles,
    {
      origin: head.origin,
      ruleIds: head.ruleIds,
      ...(head.repositoryRoot === undefined ? {} : { repositoryRoot: head.repositoryRoot }),
    },
  );

  const baseConfig = selectToolConfigSource(base.configSelection);
  if (baseConfig.status === 'unavailable') {
    return incomparable('config_unavailable', baseConfig.reason);
  }
  const headConfig = selectToolConfigSource(head.configSelection);
  if (headConfig.status === 'unavailable') {
    return incomparable('config_unavailable', headConfig.reason);
  }
  if (
    baseConfig.source !== headConfig.source ||
    baseConfig.configurationRef !== headConfig.configurationRef
  ) {
    return incomparable('config_source_mismatch');
  }

  if (baseEvidence.tool.version !== headEvidence.tool.version) {
    return incomparable('tool_version_mismatch');
  }
  if (baseEvidence.origin !== headEvidence.origin) {
    return incomparable('origin_mismatch');
  }
  if (!pluginsEqual(basePlugins, headPlugins)) {
    return incomparable('plugin_mismatch');
  }
  if (!sameRuleSelection(base.ruleIds, head.ruleIds)) {
    return incomparable('rule_selection_mismatch');
  }

  const baseBound = bindIdentities(baseEvidence, base.occurrenceIdentities);
  if (!baseBound.ok) return incomparable('ambiguous_identity');
  const headBound = bindIdentities(headEvidence, head.occurrenceIdentities);
  if (!headBound.ok) return incomparable('ambiguous_identity');

  const baseComplete = base.complete && baseEvidence.parseErrors.length === 0;
  const headComplete = head.complete && headEvidence.parseErrors.length === 0;
  const partial = !baseComplete || !headComplete;

  const newDiagnostics: FrameworkLintComparisonEntry[] = [];
  const escalations: FrameworkLintComparisonEntry[] = [];
  const existing: FrameworkLintComparisonEntry[] = [];
  const indeterminate: FrameworkLintComparisonEntry[] = [];

  for (const [id, diag] of headBound.byId) {
    const ruleId = diag.ruleId as string;
    const prev = baseBound.byId.get(id);
    if (prev !== undefined && prev.ruleId !== ruleId) {
      return incomparable('ambiguous_identity');
    }

    let classification: FrameworkLintClassification;
    let previousSeverity: FrameworkLintSeverity | null = null;
    if (prev !== undefined) {
      previousSeverity = prev.severity;
      classification =
        SEVERITY_RANK[diag.severity] > SEVERITY_RANK[prev.severity] ? 'escalation' : 'existing';
    } else {
      classification = baseComplete ? 'new' : 'indeterminate';
    }

    const entry: FrameworkLintComparisonEntry = Object.freeze({
      id,
      ruleId,
      path: diag.path,
      startLine: diag.startLine,
      endLine: diag.endLine,
      change: diag.change,
      severity: diag.severity,
      previousSeverity,
      classification,
      source: headEvidence.source === 'static_tool' ? 'static_tool' : 'model',
      evidenceLevel:
        headEvidence.evidenceLevel === 'static_tool' ? 'static_tool' : 'model_inferred',
    });

    if (classification === 'new') newDiagnostics.push(entry);
    else if (classification === 'escalation') escalations.push(entry);
    else if (classification === 'existing') existing.push(entry);
    else indeterminate.push(entry);
  }

  const sortedPlugins = [...headPlugins.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, version]) => Object.freeze({ name, version }));
  const sortedRuleIds = [...head.ruleIds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  return Object.freeze({
    status: 'compared',
    provenance: Object.freeze({
      comparatorVersion: FRAMEWORK_LINT_REGRESSIONS_VERSION,
      toolName: 'eslint',
      toolVersion: headEvidence.tool.version,
      tier: 0,
      origin: headEvidence.origin,
      source: headEvidence.source === 'static_tool' ? 'static_tool' : 'model',
      evidenceLevel:
        headEvidence.evidenceLevel === 'static_tool' ? 'static_tool' : 'model_inferred',
      configSource: headConfig.source,
      configurationRef: headConfig.configurationRef,
      plugins: Object.freeze(sortedPlugins),
      ruleIds: Object.freeze(sortedRuleIds),
    }),
    completeness: Object.freeze({
      base: base.complete,
      head: head.complete,
      baseParseErrorCount: baseEvidence.parseErrors.length,
      headParseErrorCount: headEvidence.parseErrors.length,
      partial,
      absenceClaimAllowed: !partial,
    }),
    newDiagnostics: Object.freeze(newDiagnostics),
    escalations: Object.freeze(escalations),
    existing: Object.freeze(existing),
    indeterminate: Object.freeze(indeterminate),
  });
}
