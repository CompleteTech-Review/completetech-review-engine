import {
  checkedRepositoryRoot,
  repositoryRelativePath,
  type ChangedFile,
  type ChangeMatch,
} from './changed-lines.js';
import { projectFrameworkLintEvidence } from './framework-lint-evidence.js';
import {
  TOOL_JSON_MAX_RESULTS,
  type JsonEvidenceOrigin,
  type NormalizedJsonResult,
} from './json-normalizer.js';
import { NormalizationError, unsafeCharacters, type TrustedToolProvenance } from './sarif.js';

export const FRAMEWORK_RULE_RENAME_MAX_CORRESPONDENCES = TOOL_JSON_MAX_RESULTS;
const MAX_IDENTIFIER_LENGTH = 512;

export interface FrameworkRulePluginPin {
  readonly plugin: string;
  readonly version: string;
}

/** A caller asserted rename, valid only for this exact pair of plugin versions. */
export interface FrameworkRuleCorrespondence {
  readonly plugin: string;
  readonly baselineVersion: string;
  readonly headVersion: string;
  readonly baselineRuleId: string;
  readonly headRuleId: string;
}

export interface FrameworkRuleConfigurationProvenance {
  readonly source: 'platform' | 'repository';
  readonly configurationRef: string;
}

export interface FrameworkRuleRenameSnapshotInput {
  readonly report?: Uint8Array | undefined;
  readonly changedFiles: readonly ChangedFile[];
  readonly provenance: TrustedToolProvenance;
  readonly origin: JsonEvidenceOrigin;
  readonly ruleIds: readonly string[];
  readonly pluginVersions: readonly FrameworkRulePluginPin[];
  /** Complete caller supplied set of files known to have been scanned. */
  readonly scannedPaths: readonly string[];
  readonly configuration: FrameworkRuleConfigurationProvenance;
  readonly repositoryRoot?: string;
}

export interface FrameworkRuleRenameContinuityInput {
  readonly baseline: FrameworkRuleRenameSnapshotInput;
  readonly head: FrameworkRuleRenameSnapshotInput;
  readonly correspondences: readonly FrameworkRuleCorrespondence[];
}

export interface FrameworkRuleOccurrenceDelta {
  readonly path: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly baselineRuleId: string;
  readonly headRuleId: string;
  readonly baselinePluginVersion: string | null;
  readonly headPluginVersion: string | null;
  readonly baselineCount: number;
  readonly headCount: number;
  readonly count: number;
  readonly change: ChangeMatch;
}

export interface FrameworkRuleAddedOccurrence extends FrameworkRuleOccurrenceDelta {
  readonly addedCount: number;
}

export type FrameworkRuleUnresolvedReason = 'ambiguous' | 'version_pair_mismatch';

export interface FrameworkRuleUnresolvedMapping {
  readonly plugin: string;
  readonly baselineVersion: string;
  readonly headVersion: string;
  readonly baselineRuleId: string;
  readonly headRuleId: string;
  readonly reason: FrameworkRuleUnresolvedReason;
}

export type FrameworkRuleRenameContinuityResult =
  | { readonly status: 'missing_evidence'; readonly side: 'baseline' | 'head' }
  | {
      readonly status: 'parse_errors';
      readonly baselineParseErrors: readonly NormalizedJsonResult[];
      readonly headParseErrors: readonly NormalizedJsonResult[];
    }
  | {
      readonly status: 'incomplete_coverage';
      readonly missingBaselinePaths: readonly string[];
      readonly missingHeadPaths: readonly string[];
    }
  | {
      readonly status: 'compared';
      readonly baselineConfiguration: FrameworkRuleConfigurationProvenance;
      readonly headConfiguration: FrameworkRuleConfigurationProvenance;
      readonly source: 'model' | 'static_tool' | 'test';
      readonly evidenceLevel: 'model_inferred' | 'static_tool' | 'test_reproduced';
      readonly unchanged: readonly FrameworkRuleOccurrenceDelta[];
      readonly added: readonly FrameworkRuleAddedOccurrence[];
      readonly unresolvedMappings: readonly FrameworkRuleUnresolvedMapping[];
    };

interface Occurrence {
  readonly diagnostic: NormalizedJsonResult;
  readonly originalRuleId: string;
  readonly pluginVersion: string | null;
  readonly identity: string;
}

function identifier(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > MAX_IDENTIFIER_LENGTH ||
    unsafeCharacters(value)
  )
    throw new NormalizationError('invalid_input');
  return value;
}

function validateConfiguration(
  value: FrameworkRuleConfigurationProvenance,
): FrameworkRuleConfigurationProvenance {
  if (
    !value ||
    typeof value !== 'object' ||
    (value.source !== 'platform' && value.source !== 'repository')
  ) {
    throw new NormalizationError('invalid_input');
  }
  return Object.freeze({
    source: value.source,
    configurationRef: identifier(value.configurationRef),
  });
}

function pluginPins(pins: readonly FrameworkRulePluginPin[]): Map<string, string> {
  if (!Array.isArray(pins) || pins.length > 256) throw new NormalizationError('invalid_input');
  const output = new Map<string, string>();
  for (let i = 0; i < pins.length; i++) {
    if (!Object.hasOwn(pins, i)) throw new NormalizationError('invalid_input');
    const pin = pins[i];
    if (!pin || typeof pin !== 'object' || Array.isArray(pin))
      throw new NormalizationError('invalid_input');
    const plugin = identifier(pin.plugin);
    const version = identifier(pin.version);
    if (output.has(plugin)) throw new NormalizationError('invalid_input');
    output.set(plugin, version);
  }
  return output;
}

function correspondenceRows(
  rows: readonly FrameworkRuleCorrespondence[],
): FrameworkRuleCorrespondence[] {
  if (!Array.isArray(rows)) throw new NormalizationError('invalid_input');
  if (rows.length > FRAMEWORK_RULE_RENAME_MAX_CORRESPONDENCES)
    throw new NormalizationError('size_limit');
  const output: FrameworkRuleCorrespondence[] = [];
  for (let i = 0; i < rows.length; i++) {
    if (!Object.hasOwn(rows, i)) throw new NormalizationError('invalid_input');
    const row = rows[i];
    if (!row || typeof row !== 'object' || Array.isArray(row))
      throw new NormalizationError('invalid_input');
    output.push(
      Object.freeze({
        plugin: identifier(row.plugin),
        baselineVersion: identifier(row.baselineVersion),
        headVersion: identifier(row.headVersion),
        baselineRuleId: identifier(row.baselineRuleId),
        headRuleId: identifier(row.headRuleId),
      }),
    );
  }
  return output;
}

function normalizeCoverage(paths: readonly string[], root: string | undefined): Set<string> {
  if (!Array.isArray(paths) || paths.length > TOOL_JSON_MAX_RESULTS)
    throw new NormalizationError('invalid_input');
  const checkedRoot = checkedRepositoryRoot(root, 'invalid_input');
  const result = new Set<string>();
  for (let i = 0; i < paths.length; i++) {
    if (!Object.hasOwn(paths, i)) throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(paths[i], 'invalid_input', checkedRoot);
    if (result.has(path)) throw new NormalizationError('invalid_input');
    result.add(path);
  }
  return result;
}

function expectedPaths(snapshot: FrameworkRuleRenameSnapshotInput): Set<string> {
  const root = checkedRepositoryRoot(snapshot.repositoryRoot, 'invalid_input');
  if (
    !Array.isArray(snapshot.changedFiles) ||
    snapshot.changedFiles.length > TOOL_JSON_MAX_RESULTS
  ) {
    throw new NormalizationError('invalid_input');
  }
  return new Set(
    snapshot.changedFiles.map((file) => repositoryRelativePath(file.path, 'invalid_input', root)),
  );
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function locationKey(
  path: string,
  start: number | null,
  end: number | null,
  identity: string,
): string {
  return `${path}\0${start ?? ''}\0${end ?? ''}\0${identity}`;
}

function occurrences(
  diagnostics: readonly NormalizedJsonResult[],
  selected: ReadonlySet<string>,
  pins: ReadonlyMap<string, string>,
  side: 'baseline' | 'head',
  mappings: ReadonlyMap<string, FrameworkRuleCorrespondence>,
): Occurrence[] {
  return diagnostics.flatMap((diagnostic) => {
    const id = diagnostic.ruleId;
    if (typeof id !== 'string' || !selected.has(id)) return [];
    const mapping = mappings.get(`${side}\0${id}`);
    return [
      {
        diagnostic,
        originalRuleId: id,
        pluginVersion: mapping
          ? side === 'baseline'
            ? mapping.baselineVersion
            : mapping.headVersion
          : null,
        identity: mapping
          ? `mapped\0${mapping.plugin}\0${mapping.baselineRuleId}\0${mapping.headRuleId}`
          : `rule\0${id}`,
      },
    ];
  });
}

/** Compare caller projected ESLint evidence using only explicit, version-bound rule mappings. */
export function compareFrameworkRuleRenameContinuity(
  input: FrameworkRuleRenameContinuityInput,
): FrameworkRuleRenameContinuityResult {
  if (!input || !input.baseline || !input.head) throw new NormalizationError('invalid_input');
  const { baseline, head } = input;
  if (baseline.report === undefined)
    return Object.freeze({ status: 'missing_evidence', side: 'baseline' });
  if (head.report === undefined) return Object.freeze({ status: 'missing_evidence', side: 'head' });

  const baselinePins = pluginPins(baseline.pluginVersions);
  const headPins = pluginPins(head.pluginVersions);
  const rows = correspondenceRows(input.correspondences);
  const unresolved: FrameworkRuleUnresolvedMapping[] = [];
  const eligible = new Map<string, FrameworkRuleCorrespondence[]>();
  for (const row of rows) {
    if (
      baselinePins.get(row.plugin) !== row.baselineVersion ||
      headPins.get(row.plugin) !== row.headVersion
    ) {
      unresolved.push(Object.freeze({ ...row, reason: 'version_pair_mismatch' }));
      continue;
    }
    for (const key of [`baseline\0${row.baselineRuleId}`, `head\0${row.headRuleId}`]) {
      const bucket = eligible.get(key) ?? [];
      bucket.push(row);
      eligible.set(key, bucket);
    }
  }
  const mappings = new Map<string, FrameworkRuleCorrespondence>();
  const ambiguous = new Set<FrameworkRuleCorrespondence>();
  for (const [key, bucket] of eligible) {
    if (bucket.length === 1) mappings.set(key, bucket[0]!);
    else for (const row of bucket) ambiguous.add(row);
  }
  for (const row of ambiguous) unresolved.push(Object.freeze({ ...row, reason: 'ambiguous' }));
  for (const row of ambiguous) {
    mappings.delete(`baseline\0${row.baselineRuleId}`);
    mappings.delete(`head\0${row.headRuleId}`);
  }

  const baselineEvidence = projectFrameworkLintEvidence(
    baseline.report,
    baseline.provenance,
    baseline.changedFiles,
    {
      origin: baseline.origin,
      ruleIds: baseline.ruleIds,
      ...(baseline.repositoryRoot === undefined ? {} : { repositoryRoot: baseline.repositoryRoot }),
    },
  );
  const headEvidence = projectFrameworkLintEvidence(
    head.report,
    head.provenance,
    head.changedFiles,
    {
      origin: head.origin,
      ruleIds: head.ruleIds,
      ...(head.repositoryRoot === undefined ? {} : { repositoryRoot: head.repositoryRoot }),
    },
  );
  if (baselineEvidence.parseErrors.length || headEvidence.parseErrors.length) {
    return Object.freeze({
      status: 'parse_errors',
      baselineParseErrors: baselineEvidence.parseErrors,
      headParseErrors: headEvidence.parseErrors,
    });
  }
  const baselineCoverage = normalizeCoverage(baseline.scannedPaths, baseline.repositoryRoot);
  const headCoverage = normalizeCoverage(head.scannedPaths, head.repositoryRoot);
  const missingBaselinePaths = [...expectedPaths(baseline)]
    .filter((path) => !baselineCoverage.has(path))
    .sort(compareText);
  const missingHeadPaths = [...expectedPaths(head)]
    .filter((path) => !headCoverage.has(path))
    .sort(compareText);
  if (missingBaselinePaths.length || missingHeadPaths.length) {
    return Object.freeze({
      status: 'incomplete_coverage',
      missingBaselinePaths: Object.freeze(missingBaselinePaths),
      missingHeadPaths: Object.freeze(missingHeadPaths),
    });
  }

  const baselineSelected = new Set(baseline.ruleIds);
  const headSelected = new Set(head.ruleIds);
  const before = occurrences(
    baselineEvidence.diagnostics,
    baselineSelected,
    baselinePins,
    'baseline',
    mappings,
  );
  const after = occurrences(headEvidence.diagnostics, headSelected, headPins, 'head', mappings);
  const beforeBuckets = new Map<string, Occurrence[]>();
  const afterBuckets = new Map<string, Occurrence[]>();
  for (const occurrence of before) {
    const key = locationKey(
      occurrence.diagnostic.path,
      occurrence.diagnostic.startLine,
      occurrence.diagnostic.endLine,
      occurrence.identity,
    );
    beforeBuckets.set(key, [...(beforeBuckets.get(key) ?? []), occurrence]);
  }
  for (const occurrence of after) {
    const key = locationKey(
      occurrence.diagnostic.path,
      occurrence.diagnostic.startLine,
      occurrence.diagnostic.endLine,
      occurrence.identity,
    );
    afterBuckets.set(key, [...(afterBuckets.get(key) ?? []), occurrence]);
  }
  const unchanged: FrameworkRuleOccurrenceDelta[] = [];
  const added: FrameworkRuleAddedOccurrence[] = [];
  for (const key of [...new Set([...beforeBuckets.keys(), ...afterBuckets.keys()])].sort(
    compareText,
  )) {
    const oldRows = beforeBuckets.get(key) ?? [];
    const newRows = afterBuckets.get(key) ?? [];
    const representative = newRows[0] ?? oldRows[0]!;
    const oldCount = oldRows.length;
    const newCount = newRows.length;
    const common = Math.min(oldCount, newCount);
    const old = oldRows[0];
    const current = newRows[0];
    const baseId = old?.originalRuleId ?? current!.originalRuleId;
    const headId = current?.originalRuleId ?? old!.originalRuleId;
    const baseVersion =
      old?.pluginVersion ??
      rows.find((row) => row.baselineRuleId === baseId)?.baselineVersion ??
      null;
    const currentVersion =
      current?.pluginVersion ?? rows.find((row) => row.headRuleId === headId)?.headVersion ?? null;
    const record = {
      path: representative.diagnostic.path,
      startLine: representative.diagnostic.startLine,
      endLine: representative.diagnostic.endLine,
      baselineRuleId: baseId,
      headRuleId: headId,
      baselinePluginVersion: baseVersion,
      headPluginVersion: currentVersion,
      baselineCount: oldCount,
      headCount: newCount,
      count: common,
      change: current?.diagnostic.change ?? old!.diagnostic.change,
    };
    if (common) unchanged.push(Object.freeze(record));
    if (newCount > oldCount)
      added.push(Object.freeze({ ...record, addedCount: newCount - oldCount }));
  }
  const configBase = validateConfiguration(baseline.configuration);
  const configHead = validateConfiguration(head.configuration);
  return Object.freeze({
    status: 'compared',
    baselineConfiguration: configBase,
    headConfiguration: configHead,
    source:
      baselineEvidence.source === 'model' || headEvidence.source === 'model'
        ? 'model'
        : baselineEvidence.source,
    evidenceLevel:
      baselineEvidence.evidenceLevel === 'model_inferred' ||
      headEvidence.evidenceLevel === 'model_inferred'
        ? 'model_inferred'
        : baselineEvidence.evidenceLevel,
    unchanged: Object.freeze(unchanged),
    added: Object.freeze(added),
    unresolvedMappings: Object.freeze(
      unresolved.sort((a, b) =>
        compareText(
          `${a.plugin}\0${a.baselineRuleId}\0${a.headRuleId}\0${a.reason}`,
          `${b.plugin}\0${b.baselineRuleId}\0${b.headRuleId}\0${b.reason}`,
        ),
      ),
    ),
  });
}
