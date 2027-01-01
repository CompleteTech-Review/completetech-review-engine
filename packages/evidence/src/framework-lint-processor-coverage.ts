import {
  checkedRepositoryRoot,
  indexChangedLines,
  matchChange,
  repositoryRelativePath,
  type ChangedFile,
  type ChangeMatch,
  type ChangedLineIndex,
} from './changed-lines.js';
import { projectFrameworkLintEvidence } from './framework-lint-evidence.js';
import {
  selectFrameworkLintRules,
  type FrameworkRuleSelectionInput,
} from './framework-rule-selection.js';
import type { JsonEvidenceOrigin, NormalizedJsonResult } from './json-normalizer.js';
import { NormalizationError, unsafeCharacters, type TrustedToolProvenance } from './sarif.js';

export const FRAMEWORK_PROCESSOR_COVERAGE_VERSION = '1.0.0';

export const FRAMEWORK_PROCESSOR_COVERAGE_LIMITS = Object.freeze({
  maxFiles: 2_000,
  maxBlocks: 4_000,
  maxInventoryEntries: 2_000,
  maxIdentifierLength: 512,
  maxVirtualFilenameLength: 4_096,
});

export type FrameworkEmbeddedBlockKind = 'script' | 'template';

export interface FrameworkProcessorIdentity {
  readonly plugin: string;
  readonly pluginVersion: string;
  readonly processor: string;
}

export type FrameworkLintFileCoverageStatus = 'completed' | 'skipped' | 'not_measured';

export interface FrameworkLintFileCoverageEntry {
  readonly path: string;
  readonly status: FrameworkLintFileCoverageStatus;
  /** Effective processor assigned to this component file, if any (null when none). */
  readonly processor?: FrameworkProcessorIdentity | null;
}

export interface FrameworkLintFileCoverageInventory {
  /** Caller attestation that all component files in scope were inventoried. */
  readonly inventoryComplete: boolean;
  readonly files: readonly FrameworkLintFileCoverageEntry[];
}

export interface FrameworkProcessorBlockCoverage {
  readonly path: string;
  /** Explicit stable block identity, independent of virtual filename ordering. */
  readonly blockId: string;
  readonly blockKind: FrameworkEmbeddedBlockKind;
  /** Virtual filename emitted by the processor (validated, never used as identity). */
  readonly virtualFilename?: string;
  readonly processor: FrameworkProcessorIdentity;
}

export interface FrameworkProcessorCoverageInventory {
  /** Caller attestation that all processor-returned blocks in scope were inventoried. */
  readonly inventoryComplete: boolean;
  readonly blocks: readonly FrameworkProcessorBlockCoverage[];
}

export interface FrameworkSourceBlock {
  readonly path: string;
  readonly blockId: string;
  readonly blockKind: FrameworkEmbeddedBlockKind;
  /** Optional 1-based inclusive line span in the component source file. */
  readonly startLine?: number;
  readonly endLine?: number;
}

export interface FrameworkSourceBlockInventory {
  /** Caller attestation that all retained component files and embedded blocks were inventoried. */
  readonly inventoryComplete: boolean;
  /** Component files present in source at this revision. */
  readonly files: readonly string[];
  /** Explicit stable embedded script/template blocks present in source. */
  readonly blocks: readonly FrameworkSourceBlock[];
}

export interface FrameworkLintProcessorSnapshotInput {
  readonly report?: Uint8Array | undefined;
  readonly provenance: TrustedToolProvenance;
  readonly origin: JsonEvidenceOrigin;
  readonly changedFiles: readonly ChangedFile[];
  readonly repositoryRoot?: string;
  readonly ruleSelection: FrameworkRuleSelectionInput;
  readonly fileCoverage?: FrameworkLintFileCoverageInventory | undefined;
  readonly processorCoverage?: FrameworkProcessorCoverageInventory | undefined;
  /** Required on head to prove retained blocks remain in source; optional on baseline. */
  readonly sourceBlocks?: FrameworkSourceBlockInventory | undefined;
}

export interface FrameworkLintProcessorCoverageInput {
  readonly baseline: FrameworkLintProcessorSnapshotInput;
  readonly head: FrameworkLintProcessorSnapshotInput;
}

export type FrameworkProcessorCoverageUnavailableReason =
  | 'repository_identity_unknown'
  | 'repository_config_invalid'
  | 'platform_config_unavailable'
  | 'configuration_missing'
  | 'configuration_ambiguous'
  | 'execution_mismatch';

export type FrameworkProcessorCoverageMissingReason =
  | 'baseline_report_missing'
  | 'head_report_missing'
  | 'baseline_file_coverage_missing'
  | 'head_file_coverage_missing'
  | 'baseline_processor_coverage_missing'
  | 'head_processor_coverage_missing'
  | 'head_source_blocks_missing';

export type FrameworkProcessorPartialReportReason =
  | 'baseline_file_coverage_incomplete'
  | 'head_file_coverage_incomplete'
  | 'baseline_processor_coverage_incomplete'
  | 'head_processor_coverage_incomplete'
  | 'head_source_blocks_incomplete'
  | 'baseline_source_blocks_incomplete';

export interface FrameworkProcessorConfigurationSummary {
  readonly source: 'platform' | 'repository';
  readonly configurationRef: string;
}

export interface FrameworkProcessorCoverageLoss {
  readonly path: string;
  readonly blockId: string;
  readonly blockKind: FrameworkEmbeddedBlockKind;
  readonly baselineProcessor: FrameworkProcessorIdentity;
  readonly headProcessor: FrameworkProcessorIdentity | null;
  readonly change: ChangeMatch;
}

export interface FrameworkProcessorRetainedBlock {
  readonly path: string;
  readonly blockId: string;
  readonly blockKind: FrameworkEmbeddedBlockKind;
  readonly baselineProcessor: FrameworkProcessorIdentity;
  readonly headProcessor: FrameworkProcessorIdentity;
  readonly processorReplaced: boolean;
  readonly change: ChangeMatch;
}

export interface FrameworkProcessorSourceDeletedBlock {
  readonly path: string;
  readonly blockId: string;
  readonly blockKind: FrameworkEmbeddedBlockKind;
  readonly reason: 'file_deleted' | 'block_deleted';
  readonly baselineProcessor: FrameworkProcessorIdentity;
}

export type FrameworkProcessorIndeterminateReason =
  | 'baseline_parse_error'
  | 'head_parse_error'
  | 'head_file_not_covered'
  | 'head_file_skipped'
  | 'head_file_not_measured'
  | 'block_kind_changed';

export interface FrameworkProcessorIndeterminateBlock {
  readonly path: string;
  readonly blockId: string;
  readonly blockKind: FrameworkEmbeddedBlockKind;
  readonly reason: FrameworkProcessorIndeterminateReason;
  readonly baselineProcessor: FrameworkProcessorIdentity;
  readonly headProcessor: FrameworkProcessorIdentity | null;
}

export interface FrameworkProcessorCoverageMetadata {
  readonly version: typeof FRAMEWORK_PROCESSOR_COVERAGE_VERSION;
  readonly configuration: {
    readonly baseline: FrameworkProcessorConfigurationSummary;
    readonly head: FrameworkProcessorConfigurationSummary;
  };
  readonly tool: {
    readonly baseline: { readonly name: string; readonly version: string };
    readonly head: { readonly name: string; readonly version: string };
  };
  readonly origin: {
    readonly baseline: JsonEvidenceOrigin;
    readonly head: JsonEvidenceOrigin;
  };
  readonly source: 'model' | 'static_tool';
  readonly evidenceLevel: 'model_inferred' | 'static_tool';
  readonly tier: 0;
  readonly parseErrors: {
    readonly baseline: readonly NormalizedJsonResult[];
    readonly head: readonly NormalizedJsonResult[];
  };
}

export type FrameworkLintProcessorCoverageResult =
  | {
      readonly version: typeof FRAMEWORK_PROCESSOR_COVERAGE_VERSION;
      readonly status: 'unavailable';
      readonly side: 'baseline' | 'head';
      readonly reason: FrameworkProcessorCoverageUnavailableReason;
    }
  | {
      readonly version: typeof FRAMEWORK_PROCESSOR_COVERAGE_VERSION;
      readonly status: 'missing_evidence';
      readonly reason: FrameworkProcessorCoverageMissingReason;
    }
  | (FrameworkProcessorCoverageMetadata & {
      readonly status: 'partial_report';
      readonly reasons: readonly FrameworkProcessorPartialReportReason[];
    })
  | (FrameworkProcessorCoverageMetadata & {
      readonly status: 'compared' | 'incomplete';
      readonly coverageLosses: readonly FrameworkProcessorCoverageLoss[];
      readonly retainedCoverage: readonly FrameworkProcessorRetainedBlock[];
      readonly sourceDeleted: readonly FrameworkProcessorSourceDeletedBlock[];
      readonly indeterminate: readonly FrameworkProcessorIndeterminateBlock[];
    });

interface NormalizedFileCoverageEntry {
  readonly path: string;
  readonly status: FrameworkLintFileCoverageStatus;
  readonly processor: FrameworkProcessorIdentity | null | undefined;
}

interface NormalizedFileCoverage {
  readonly inventoryComplete: boolean;
  readonly files: ReadonlyMap<string, NormalizedFileCoverageEntry>;
}

interface NormalizedProcessorBlock {
  readonly path: string;
  readonly blockId: string;
  readonly blockKind: FrameworkEmbeddedBlockKind;
  readonly processor: FrameworkProcessorIdentity;
}

interface NormalizedProcessorCoverage {
  readonly inventoryComplete: boolean;
  readonly blocks: ReadonlyMap<string, NormalizedProcessorBlock>;
  readonly fileProcessors: ReadonlyMap<string, FrameworkProcessorIdentity>;
}

interface NormalizedSourceBlock {
  readonly path: string;
  readonly blockId: string;
  readonly blockKind: FrameworkEmbeddedBlockKind;
  readonly startLine: number | null;
  readonly endLine: number | null;
}

interface NormalizedSourceBlocks {
  readonly inventoryComplete: boolean;
  readonly files: ReadonlySet<string>;
  readonly blocks: ReadonlyMap<string, NormalizedSourceBlock>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateText(
  value: unknown,
  maxLength: number = FRAMEWORK_PROCESSOR_COVERAGE_LIMITS.maxIdentifierLength,
): string {
  if (
    typeof value !== 'string' ||
    value.trim().length === 0 ||
    value !== value.trim() ||
    value.length > maxLength ||
    unsafeCharacters(value)
  ) {
    throw new NormalizationError('invalid_input');
  }
  return value;
}

function validateBlockKind(value: unknown): FrameworkEmbeddedBlockKind {
  if (value !== 'script' && value !== 'template') {
    throw new NormalizationError('invalid_input');
  }
  return value;
}

function validateLineInteger(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new NormalizationError('invalid_input');
  }
  return value as number;
}

function validateProcessorIdentity(value: unknown): FrameworkProcessorIdentity {
  if (!isRecord(value)) throw new NormalizationError('invalid_input');
  return Object.freeze({
    plugin: validateText(value.plugin),
    pluginVersion: validateText(value.pluginVersion),
    processor: validateText(value.processor),
  });
}

function sameProcessorIdentity(
  a: FrameworkProcessorIdentity,
  b: FrameworkProcessorIdentity,
): boolean {
  return (
    a.plugin === b.plugin && a.pluginVersion === b.pluginVersion && a.processor === b.processor
  );
}

function blockKey(path: string, blockId: string): string {
  return `${path}\0${blockId}`;
}

function validateRuleSelectionShape(value: unknown): FrameworkRuleSelectionInput {
  if (!isRecord(value)) throw new NormalizationError('invalid_input');
  if (!isRecord(value.selection) || !isRecord(value.execution) || !Array.isArray(value.inventory)) {
    throw new NormalizationError('invalid_input');
  }
  const inventory = value.inventory;
  if (inventory.length > FRAMEWORK_PROCESSOR_COVERAGE_LIMITS.maxInventoryEntries) {
    throw new NormalizationError('size_limit');
  }
  for (let i = 0; i < inventory.length; i++) {
    if (!Object.hasOwn(inventory, i) || !isRecord(inventory[i])) {
      throw new NormalizationError('invalid_input');
    }
  }
  return value as unknown as FrameworkRuleSelectionInput;
}

function normalizeFileCoverage(raw: unknown, root: string | undefined): NormalizedFileCoverage {
  if (!isRecord(raw) || typeof raw.inventoryComplete !== 'boolean' || !Array.isArray(raw.files)) {
    throw new NormalizationError('invalid_input');
  }
  const count = raw.files.length;
  if (count > FRAMEWORK_PROCESSOR_COVERAGE_LIMITS.maxFiles) {
    throw new NormalizationError('size_limit');
  }
  const files = new Map<string, NormalizedFileCoverageEntry>();
  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(raw.files, i)) throw new NormalizationError('invalid_input');
    const entry = raw.files[i];
    if (!isRecord(entry)) throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(
      typeof entry.path === 'string' ? entry.path : '',
      'invalid_input',
      root,
    );
    if (files.has(path)) throw new NormalizationError('invalid_input');
    const status = entry.status;
    if (status !== 'completed' && status !== 'skipped' && status !== 'not_measured') {
      throw new NormalizationError('invalid_input');
    }
    let processor: FrameworkProcessorIdentity | null | undefined = undefined;
    if (entry.processor === null) {
      processor = null;
    } else if (entry.processor !== undefined) {
      processor = validateProcessorIdentity(entry.processor);
    }
    files.set(path, { path, status, processor });
  }
  return {
    inventoryComplete: raw.inventoryComplete,
    files,
  };
}

function normalizeProcessorCoverage(
  raw: unknown,
  root: string | undefined,
  fileCoverage: NormalizedFileCoverage,
): NormalizedProcessorCoverage {
  if (!isRecord(raw) || typeof raw.inventoryComplete !== 'boolean' || !Array.isArray(raw.blocks)) {
    throw new NormalizationError('invalid_input');
  }
  const count = raw.blocks.length;
  if (count > FRAMEWORK_PROCESSOR_COVERAGE_LIMITS.maxBlocks) {
    throw new NormalizationError('size_limit');
  }
  const blocks = new Map<string, NormalizedProcessorBlock>();
  const fileProcessors = new Map<string, FrameworkProcessorIdentity>();

  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(raw.blocks, i)) throw new NormalizationError('invalid_input');
    const entry = raw.blocks[i];
    if (!isRecord(entry)) throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(
      typeof entry.path === 'string' ? entry.path : '',
      'invalid_input',
      root,
    );
    const blockId = validateText(entry.blockId);
    const blockKind = validateBlockKind(entry.blockKind);
    if (entry.virtualFilename !== undefined) {
      validateText(
        entry.virtualFilename,
        FRAMEWORK_PROCESSOR_COVERAGE_LIMITS.maxVirtualFilenameLength,
      );
    }
    const processor = validateProcessorIdentity(entry.processor);

    const fileEntry = fileCoverage.files.get(path);
    if (!fileEntry || fileEntry.status !== 'completed') {
      throw new NormalizationError('invalid_input');
    }
    if (fileEntry.processor === null) {
      throw new NormalizationError('invalid_input');
    }
    if (
      fileEntry.processor !== undefined &&
      !sameProcessorIdentity(fileEntry.processor, processor)
    ) {
      throw new NormalizationError('invalid_input');
    }

    const existingFileProcessor = fileProcessors.get(path);
    if (existingFileProcessor && !sameProcessorIdentity(existingFileProcessor, processor)) {
      throw new NormalizationError('invalid_input');
    }
    fileProcessors.set(path, processor);

    const key = blockKey(path, blockId);
    if (blocks.has(key)) throw new NormalizationError('invalid_input');
    blocks.set(key, {
      path,
      blockId,
      blockKind,
      processor,
    });
  }

  return {
    inventoryComplete: raw.inventoryComplete,
    blocks,
    fileProcessors,
  };
}

function normalizeSourceBlocks(
  raw: unknown,
  root: string | undefined,
  processorCoverage: NormalizedProcessorCoverage,
): NormalizedSourceBlocks {
  if (
    !isRecord(raw) ||
    typeof raw.inventoryComplete !== 'boolean' ||
    !Array.isArray(raw.files) ||
    !Array.isArray(raw.blocks)
  ) {
    throw new NormalizationError('invalid_input');
  }
  const fileCount = raw.files.length;
  if (fileCount > FRAMEWORK_PROCESSOR_COVERAGE_LIMITS.maxFiles) {
    throw new NormalizationError('size_limit');
  }
  const files = new Set<string>();
  for (let i = 0; i < fileCount; i++) {
    if (!Object.hasOwn(raw.files, i)) throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(
      typeof raw.files[i] === 'string' ? (raw.files[i] as string) : '',
      'invalid_input',
      root,
    );
    if (files.has(path)) throw new NormalizationError('invalid_input');
    files.add(path);
  }

  const blockCount = raw.blocks.length;
  if (blockCount > FRAMEWORK_PROCESSOR_COVERAGE_LIMITS.maxBlocks) {
    throw new NormalizationError('size_limit');
  }
  const blocks = new Map<string, NormalizedSourceBlock>();
  for (let i = 0; i < blockCount; i++) {
    if (!Object.hasOwn(raw.blocks, i)) throw new NormalizationError('invalid_input');
    const entry = raw.blocks[i];
    if (!isRecord(entry)) throw new NormalizationError('invalid_input');
    const path = repositoryRelativePath(
      typeof entry.path === 'string' ? entry.path : '',
      'invalid_input',
      root,
    );
    if (!files.has(path)) throw new NormalizationError('invalid_input');
    const blockId = validateText(entry.blockId);
    const blockKind = validateBlockKind(entry.blockKind);

    const hasStart = entry.startLine !== undefined;
    const hasEnd = entry.endLine !== undefined;
    if (hasStart !== hasEnd) throw new NormalizationError('invalid_input');
    let startLine: number | null = null;
    let endLine: number | null = null;
    if (hasStart && hasEnd) {
      startLine = validateLineInteger(entry.startLine);
      endLine = validateLineInteger(entry.endLine);
      if (endLine < startLine) throw new NormalizationError('invalid_input');
    }

    const key = blockKey(path, blockId);
    if (blocks.has(key)) throw new NormalizationError('invalid_input');

    const processorBlock = processorCoverage.blocks.get(key);
    if (processorBlock && processorBlock.blockKind !== blockKind) {
      throw new NormalizationError('invalid_input');
    }

    blocks.set(key, {
      path,
      blockId,
      blockKind,
      startLine,
      endLine,
    });
  }

  return {
    inventoryComplete: raw.inventoryComplete,
    files,
    blocks,
  };
}

function assertReportMatchesFileCoverage(
  results: readonly NormalizedJsonResult[],
  fileCoverage: NormalizedFileCoverage,
): void {
  for (const item of results) {
    const fileEntry = fileCoverage.files.get(item.path);
    if (fileEntry && fileEntry.status !== 'completed') {
      throw new NormalizationError('invalid_input');
    }
  }
}

function matchBlockChange(
  changes: ChangedLineIndex,
  path: string,
  startLine: number | null,
  endLine: number | null,
): ChangeMatch {
  if (startLine !== null && endLine !== null) {
    const changed = changes
      .get(path)
      ?.some((range) => range.start <= endLine && range.end >= startLine);
    if (changed) return 'changed_line';
  }
  return matchChange(changes, path, startLine);
}

function combineStaticCeiling(
  baselineLevel: 'model_inferred' | 'static_tool' | 'test_reproduced',
  headLevel: 'model_inferred' | 'static_tool' | 'test_reproduced',
): {
  readonly source: 'model' | 'static_tool';
  readonly evidenceLevel: 'model_inferred' | 'static_tool';
} {
  if (baselineLevel === 'static_tool' && headLevel === 'static_tool') {
    return { source: 'static_tool', evidenceLevel: 'static_tool' };
  }
  return { source: 'model', evidenceLevel: 'model_inferred' };
}

/**
 * Compare framework ESLint processor coverage for embedded script and template
 * blocks inside retained component files.
 *
 * Uses `selectFrameworkLintRules` (keeping fork configuration platform-supplied)
 * and `projectFrameworkLintEvidence` (preserving Tier 0 provenance, the
 * `static_tool` ceiling, and fatal parse error separation). Never loads ESLint,
 * plugins, or repository code.
 */
export function compareFrameworkLintProcessorCoverage(
  input: FrameworkLintProcessorCoverageInput,
): FrameworkLintProcessorCoverageResult {
  if (!isRecord(input) || !isRecord(input.baseline) || !isRecord(input.head)) {
    throw new NormalizationError('invalid_input');
  }
  const { baseline, head } = input;

  const baselineRuleSelection = validateRuleSelectionShape(baseline.ruleSelection);
  const headRuleSelection = validateRuleSelectionShape(head.ruleSelection);

  const baselineSelection = selectFrameworkLintRules(baselineRuleSelection);
  if (baselineSelection.status === 'unavailable') {
    return Object.freeze({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'unavailable',
      side: 'baseline',
      reason: baselineSelection.reason,
    });
  }

  const headSelection = selectFrameworkLintRules(headRuleSelection);
  if (headSelection.status === 'unavailable') {
    return Object.freeze({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'unavailable',
      side: 'head',
      reason: headSelection.reason,
    });
  }

  if (baseline.report === undefined) {
    return Object.freeze({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'missing_evidence',
      reason: 'baseline_report_missing',
    });
  }
  if (head.report === undefined) {
    return Object.freeze({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'missing_evidence',
      reason: 'head_report_missing',
    });
  }
  if (baseline.fileCoverage === undefined) {
    return Object.freeze({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'missing_evidence',
      reason: 'baseline_file_coverage_missing',
    });
  }
  if (head.fileCoverage === undefined) {
    return Object.freeze({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'missing_evidence',
      reason: 'head_file_coverage_missing',
    });
  }
  if (baseline.processorCoverage === undefined) {
    return Object.freeze({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'missing_evidence',
      reason: 'baseline_processor_coverage_missing',
    });
  }
  if (head.processorCoverage === undefined) {
    return Object.freeze({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'missing_evidence',
      reason: 'head_processor_coverage_missing',
    });
  }
  if (head.sourceBlocks === undefined) {
    return Object.freeze({
      version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
      status: 'missing_evidence',
      reason: 'head_source_blocks_missing',
    });
  }

  const baselineEvidence = projectFrameworkLintEvidence(
    baseline.report,
    baseline.provenance,
    baseline.changedFiles,
    {
      origin: baseline.origin,
      ruleIds: baselineSelection.ruleIds,
      ...(baseline.repositoryRoot === undefined ? {} : { repositoryRoot: baseline.repositoryRoot }),
    },
  );
  const headEvidence = projectFrameworkLintEvidence(
    head.report,
    head.provenance,
    head.changedFiles,
    {
      origin: head.origin,
      ruleIds: headSelection.ruleIds,
      ...(head.repositoryRoot === undefined ? {} : { repositoryRoot: head.repositoryRoot }),
    },
  );

  const baselineRoot = checkedRepositoryRoot(baseline.repositoryRoot, 'invalid_input');
  const headRoot = checkedRepositoryRoot(head.repositoryRoot, 'invalid_input');

  const baselineFileCoverage = normalizeFileCoverage(baseline.fileCoverage, baselineRoot);
  const headFileCoverage = normalizeFileCoverage(head.fileCoverage, headRoot);

  assertReportMatchesFileCoverage(baselineEvidence.diagnostics, baselineFileCoverage);
  assertReportMatchesFileCoverage(baselineEvidence.parseErrors, baselineFileCoverage);
  assertReportMatchesFileCoverage(headEvidence.diagnostics, headFileCoverage);
  assertReportMatchesFileCoverage(headEvidence.parseErrors, headFileCoverage);

  const baselineProcessorCoverage = normalizeProcessorCoverage(
    baseline.processorCoverage,
    baselineRoot,
    baselineFileCoverage,
  );
  const headProcessorCoverage = normalizeProcessorCoverage(
    head.processorCoverage,
    headRoot,
    headFileCoverage,
  );

  const headSourceBlocks = normalizeSourceBlocks(
    head.sourceBlocks,
    headRoot,
    headProcessorCoverage,
  );
  const baselineSourceBlocks =
    baseline.sourceBlocks === undefined
      ? null
      : normalizeSourceBlocks(baseline.sourceBlocks, baselineRoot, baselineProcessorCoverage);

  const { source, evidenceLevel } = combineStaticCeiling(
    baselineEvidence.evidenceLevel,
    headEvidence.evidenceLevel,
  );

  const metadata: FrameworkProcessorCoverageMetadata = {
    version: FRAMEWORK_PROCESSOR_COVERAGE_VERSION,
    configuration: Object.freeze({
      baseline: Object.freeze({
        source: baselineSelection.source,
        configurationRef: baselineSelection.configurationRef,
      }),
      head: Object.freeze({
        source: headSelection.source,
        configurationRef: headSelection.configurationRef,
      }),
    }),
    tool: Object.freeze({
      baseline: baselineEvidence.tool,
      head: headEvidence.tool,
    }),
    origin: Object.freeze({
      baseline: baselineEvidence.origin,
      head: headEvidence.origin,
    }),
    source,
    evidenceLevel,
    tier: 0,
    parseErrors: Object.freeze({
      baseline: baselineEvidence.parseErrors,
      head: headEvidence.parseErrors,
    }),
  };

  const incompleteReasons: FrameworkProcessorPartialReportReason[] = [];
  if (!baselineFileCoverage.inventoryComplete) {
    incompleteReasons.push('baseline_file_coverage_incomplete');
  }
  if (!headFileCoverage.inventoryComplete) {
    incompleteReasons.push('head_file_coverage_incomplete');
  }
  if (!baselineProcessorCoverage.inventoryComplete) {
    incompleteReasons.push('baseline_processor_coverage_incomplete');
  }
  if (!headProcessorCoverage.inventoryComplete) {
    incompleteReasons.push('head_processor_coverage_incomplete');
  }
  if (!headSourceBlocks.inventoryComplete) {
    incompleteReasons.push('head_source_blocks_incomplete');
  }
  if (baselineSourceBlocks !== null && !baselineSourceBlocks.inventoryComplete) {
    incompleteReasons.push('baseline_source_blocks_incomplete');
  }

  if (incompleteReasons.length > 0) {
    return Object.freeze({
      ...metadata,
      status: 'partial_report',
      reasons: Object.freeze(incompleteReasons),
    });
  }

  const baselineParseErrorPaths = new Set(baselineEvidence.parseErrors.map((item) => item.path));
  const headParseErrorPaths = new Set(headEvidence.parseErrors.map((item) => item.path));
  const headChanges = indexChangedLines(head.changedFiles);

  const sortedBaselineBlocks = [...baselineProcessorCoverage.blocks.values()].sort(
    (a, b) => compareText(a.path, b.path) || compareText(a.blockId, b.blockId),
  );

  const coverageLosses: FrameworkProcessorCoverageLoss[] = [];
  const retainedCoverage: FrameworkProcessorRetainedBlock[] = [];
  const sourceDeleted: FrameworkProcessorSourceDeletedBlock[] = [];
  const indeterminate: FrameworkProcessorIndeterminateBlock[] = [];

  for (const baseBlock of sortedBaselineBlocks) {
    const { path, blockId, blockKind, processor: baselineProcessor } = baseBlock;
    const key = blockKey(path, blockId);
    const headFileEntry = headFileCoverage.files.get(path);
    const headProcessor: FrameworkProcessorIdentity | null =
      headProcessorCoverage.fileProcessors.get(path) ?? headFileEntry?.processor ?? null;

    if (baselineParseErrorPaths.has(path)) {
      indeterminate.push(
        Object.freeze({
          path,
          blockId,
          blockKind,
          reason: 'baseline_parse_error',
          baselineProcessor,
          headProcessor,
        }),
      );
      continue;
    }

    if (headParseErrorPaths.has(path)) {
      indeterminate.push(
        Object.freeze({
          path,
          blockId,
          blockKind,
          reason: 'head_parse_error',
          baselineProcessor,
          headProcessor,
        }),
      );
      continue;
    }

    if (!headSourceBlocks.files.has(path)) {
      sourceDeleted.push(
        Object.freeze({
          path,
          blockId,
          blockKind,
          reason: 'file_deleted',
          baselineProcessor,
        }),
      );
      continue;
    }

    const headSourceBlock = headSourceBlocks.blocks.get(key);
    if (!headSourceBlock) {
      sourceDeleted.push(
        Object.freeze({
          path,
          blockId,
          blockKind,
          reason: 'block_deleted',
          baselineProcessor,
        }),
      );
      continue;
    }

    if (headSourceBlock.blockKind !== blockKind) {
      indeterminate.push(
        Object.freeze({
          path,
          blockId,
          blockKind,
          reason: 'block_kind_changed',
          baselineProcessor,
          headProcessor,
        }),
      );
      continue;
    }

    if (!headFileEntry) {
      indeterminate.push(
        Object.freeze({
          path,
          blockId,
          blockKind,
          reason: 'head_file_not_covered',
          baselineProcessor,
          headProcessor: null,
        }),
      );
      continue;
    }

    if (headFileEntry.status === 'skipped') {
      indeterminate.push(
        Object.freeze({
          path,
          blockId,
          blockKind,
          reason: 'head_file_skipped',
          baselineProcessor,
          headProcessor,
        }),
      );
      continue;
    }

    if (headFileEntry.status === 'not_measured') {
      indeterminate.push(
        Object.freeze({
          path,
          blockId,
          blockKind,
          reason: 'head_file_not_measured',
          baselineProcessor,
          headProcessor,
        }),
      );
      continue;
    }

    const change = matchBlockChange(
      headChanges,
      path,
      headSourceBlock.startLine,
      headSourceBlock.endLine,
    );
    const headBlock = headProcessorCoverage.blocks.get(key);

    if (headBlock) {
      if (headBlock.blockKind !== blockKind) {
        indeterminate.push(
          Object.freeze({
            path,
            blockId,
            blockKind,
            reason: 'block_kind_changed',
            baselineProcessor,
            headProcessor: headBlock.processor,
          }),
        );
        continue;
      }
      const processorReplaced =
        baselineProcessor.plugin !== headBlock.processor.plugin ||
        baselineProcessor.processor !== headBlock.processor.processor;
      retainedCoverage.push(
        Object.freeze({
          path,
          blockId,
          blockKind: headBlock.blockKind,
          baselineProcessor,
          headProcessor: headBlock.processor,
          processorReplaced,
          change,
        }),
      );
      continue;
    }

    coverageLosses.push(
      Object.freeze({
        path,
        blockId,
        blockKind,
        baselineProcessor,
        headProcessor,
        change,
      }),
    );
  }

  return Object.freeze({
    ...metadata,
    status: indeterminate.length > 0 ? 'incomplete' : 'compared',
    coverageLosses: Object.freeze(coverageLosses),
    retainedCoverage: Object.freeze(retainedCoverage),
    sourceDeleted: Object.freeze(sourceDeleted),
    indeterminate: Object.freeze(indeterminate),
  });
}
