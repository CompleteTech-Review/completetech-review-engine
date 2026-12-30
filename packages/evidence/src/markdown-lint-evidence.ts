import {
  indexChangedLines,
  repositoryRelativePath,
  type ChangedFile,
  type ChangeMatch,
  type LineRange,
} from './changed-lines.js';
import {
  assertProvenance,
  NormalizationError,
  unsafeCharacters,
  type TrustedToolProvenance,
} from './sarif.js';

export const MARKDOWN_LINT_MAX_FILES = 2000;
export const MARKDOWN_LINT_MAX_DIAGNOSTICS = 2000;
export const MARKDOWN_LINT_PATH_MAX_LENGTH = 512;
export const MARKDOWN_LINT_RULE_MAX_LENGTH = 128;

export type MarkdownLintOrigin = 'executed' | 'caller_claimed' | 'model_inferred';
export type MarkdownLintCoverage = 'complete' | 'unavailable';
export type MarkdownLintStatus = 'unavailable' | 'clean' | 'findings';

/**
 * Caller-supplied normalized markdownlint diagnostic.
 * Extra fields such as excerpts, messages or fix suggestions are intentionally ignored.
 */
export interface MarkdownLintDiagnosticInput {
  readonly path: string;
  readonly ruleId: string;
  readonly startLine: number;
  readonly endLine?: number;
  readonly column?: number;
}

export interface MarkdownLintEvidenceInput {
  /** Trusted Tier 0 execution provenance for markdownlint; never taken from report content. */
  readonly provenance: TrustedToolProvenance;
  /** Must be attested as 'executed' at the execution boundary. */
  readonly origin: MarkdownLintOrigin;
  /** Scoped inventory of reviewed Markdown files; omitted means unavailable coverage. */
  readonly reviewedFiles?: readonly string[];
  readonly changedFiles: readonly ChangedFile[];
  /** Normalized markdownlint diagnostics; omitted means unavailable coverage. */
  readonly diagnostics?: readonly MarkdownLintDiagnosticInput[];
  /** Explicit coverage state; omitted infers 'complete' only when both lists are provided. */
  readonly coverage?: MarkdownLintCoverage;
}

export interface NormalizedMarkdownLintDiagnostic {
  readonly path: string;
  readonly ruleId: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly column: number | null;
  readonly change: ChangeMatch;
}

export interface NormalizedMarkdownLintEvidence {
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly tier: 0;
  readonly tool: { readonly name: 'markdownlint'; readonly version: string };
  readonly coverage: MarkdownLintCoverage;
  readonly status: MarkdownLintStatus;
  readonly reviewedFiles: readonly string[];
  readonly reviewedFileCount: number | null;
  readonly diagnostics: readonly NormalizedMarkdownLintDiagnostic[];
}

const MARKDOWN_EXTENSION = /\.(?:md|markdown|mdx)$/iu;

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assertExecutedTier0Provenance(
  provenance: TrustedToolProvenance,
  origin: MarkdownLintOrigin,
): void {
  assertProvenance(provenance);
  if (
    provenance.tier !== 0 ||
    provenance.toolName !== 'markdownlint' ||
    provenance.toolVersion !== provenance.toolVersion.trim() ||
    origin !== 'executed'
  ) {
    throw new NormalizationError('invalid_provenance');
  }
}

function normalizeReviewedPath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MARKDOWN_LINT_PATH_MAX_LENGTH
  ) {
    throw new NormalizationError('invalid_input');
  }
  const normalized = repositoryRelativePath(value, 'invalid_input');
  if (normalized !== value || !MARKDOWN_EXTENSION.test(normalized)) {
    throw new NormalizationError('invalid_input');
  }
  return normalized;
}

function normalizeDiagnosticPath(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MARKDOWN_LINT_PATH_MAX_LENGTH
  ) {
    throw new NormalizationError('invalid_input');
  }
  return repositoryRelativePath(value, 'invalid_input');
}

function normalizeRuleId(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MARKDOWN_LINT_RULE_MAX_LENGTH ||
    value !== value.trim() ||
    /\s/u.test(value) ||
    unsafeCharacters(value)
  ) {
    throw new NormalizationError('invalid_input');
  }
  return value;
}

function rangeOverlapsChangedLines(
  ranges: readonly LineRange[],
  startLine: number,
  endLine: number,
): boolean {
  for (const range of ranges) {
    if (startLine <= range.end && endLine >= range.start) {
      return true;
    }
  }
  return false;
}

function classifyChange(
  changedIndex: ReadonlyMap<string, readonly LineRange[]>,
  path: string,
  startLine: number,
  endLine: number,
): ChangeMatch {
  const ranges = changedIndex.get(path);
  if (!ranges) return 'unchanged_file';
  return rangeOverlapsChangedLines(ranges, startLine, endLine) ? 'changed_line' : 'changed_file';
}

function parseLineNumber(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new NormalizationError('invalid_input');
  }
  return value as number;
}

/**
 * Offline Tier 0 normalizer for DocSmith's markdownlint baseline.
 * Does not execute markdownlint, run repository scripts, follow links or evaluate prose quality.
 * The caller independently authenticates repository, revision, execution provenance and inventory.
 */
export function normalizeMarkdownLintEvidence(
  input: MarkdownLintEvidenceInput,
): NormalizedMarkdownLintEvidence {
  if (!input || typeof input !== 'object') {
    throw new NormalizationError('invalid_input');
  }
  assertExecutedTier0Provenance(input.provenance, input.origin);
  if (
    input.coverage !== undefined &&
    input.coverage !== 'complete' &&
    input.coverage !== 'unavailable'
  ) {
    throw new NormalizationError('invalid_input');
  }
  const changedIndex = indexChangedLines(input.changedFiles);
  const hasFiles = input.reviewedFiles !== undefined;
  const hasDiagnostics = input.diagnostics !== undefined;

  if (input.coverage === 'complete' && (!hasFiles || !hasDiagnostics)) {
    throw new NormalizationError('invalid_input');
  }

  const tool = Object.freeze({
    name: 'markdownlint' as const,
    version: input.provenance.toolVersion,
  });

  if (input.coverage === 'unavailable' || !hasFiles || !hasDiagnostics) {
    return Object.freeze({
      source: 'static_tool',
      evidenceLevel: 'static_tool',
      tier: 0,
      tool,
      coverage: 'unavailable',
      status: 'unavailable',
      reviewedFiles: Object.freeze([]),
      reviewedFileCount: null,
      diagnostics: Object.freeze([]),
    });
  }

  const rawFiles = input.reviewedFiles!;
  if (!Array.isArray(rawFiles)) throw new NormalizationError('invalid_input');
  if (rawFiles.length > MARKDOWN_LINT_MAX_FILES) throw new NormalizationError('size_limit');

  const reviewedSet = new Set<string>();
  for (let i = 0; i < rawFiles.length; i++) {
    if (!Object.hasOwn(rawFiles, i)) throw new NormalizationError('invalid_input');
    const path = normalizeReviewedPath(rawFiles[i]);
    if (reviewedSet.has(path)) throw new NormalizationError('invalid_input');
    reviewedSet.add(path);
  }
  const reviewedFiles = Object.freeze([...reviewedSet].sort(compareText));

  const rawDiagnostics = input.diagnostics!;
  if (!Array.isArray(rawDiagnostics)) throw new NormalizationError('invalid_input');
  if (rawDiagnostics.length > MARKDOWN_LINT_MAX_DIAGNOSTICS) {
    throw new NormalizationError('size_limit');
  }

  const deduped = new Map<string, NormalizedMarkdownLintDiagnostic>();
  for (let i = 0; i < rawDiagnostics.length; i++) {
    if (!Object.hasOwn(rawDiagnostics, i)) throw new NormalizationError('invalid_input');
    const item = rawDiagnostics[i];
    if (!item || typeof item !== 'object') throw new NormalizationError('invalid_input');
    const path = normalizeDiagnosticPath(item.path);
    if (!reviewedSet.has(path)) throw new NormalizationError('invalid_input');
    const ruleId = normalizeRuleId(item.ruleId);
    const startLine = parseLineNumber(item.startLine);
    const endLine = item.endLine === undefined ? startLine : parseLineNumber(item.endLine);
    if (endLine < startLine) throw new NormalizationError('invalid_input');
    const column = item.column === undefined ? null : parseLineNumber(item.column);
    const key = `${path}\0${ruleId}\0${startLine}\0${endLine}\0${column ?? ''}`;
    if (!deduped.has(key)) {
      deduped.set(
        key,
        Object.freeze({
          path,
          ruleId,
          startLine,
          endLine,
          column,
          change: classifyChange(changedIndex, path, startLine, endLine),
        }),
      );
    }
  }

  const diagnostics = Object.freeze(
    [...deduped.values()].sort(
      (left, right) =>
        compareText(left.path, right.path) ||
        left.startLine - right.startLine ||
        left.endLine - right.endLine ||
        (left.column ?? 0) - (right.column ?? 0) ||
        compareText(left.ruleId, right.ruleId),
    ),
  );

  return Object.freeze({
    source: 'static_tool',
    evidenceLevel: 'static_tool',
    tier: 0,
    tool,
    coverage: 'complete',
    status: diagnostics.length === 0 ? 'clean' : 'findings',
    reviewedFiles,
    reviewedFileCount: reviewedFiles.length,
    diagnostics,
  });
}
