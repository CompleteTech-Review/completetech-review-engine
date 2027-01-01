import {
  checkedRepositoryRoot,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import {
  normalizeMarkdownLintEvidence,
  MARKDOWN_LINT_MAX_DIAGNOSTICS,
  MARKDOWN_LINT_MAX_FILES,
  type MarkdownLintOrigin,
  type NormalizedMarkdownLintEvidence,
} from './markdown-lint-evidence.js';
import { NormalizationError, type TrustedToolProvenance } from './sarif.js';

export interface MarkdownlintJsonDiagnostic {
  readonly lineNumber: number;
  readonly ruleNames: readonly string[];
  readonly errorRange?: readonly [number, number];
}

export interface MarkdownlintJsonObservationsInput {
  readonly provenance: TrustedToolProvenance;
  readonly origin: MarkdownLintOrigin;
  readonly reviewedFiles: readonly string[];
  readonly changedFiles: readonly ChangedFile[];
  /** Omission means the report was not available. Keys are markdownlint file paths. */
  readonly results?: Readonly<Record<string, readonly MarkdownlintJsonDiagnostic[]>>;
  /** Trusted absolute POSIX checkout root used to resolve absolute report paths. */
  readonly checkoutRoot?: string;
}

const MAX_ALIASES = 32;

function canonicalFilePath(value: unknown, root: string | undefined): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096)
    throw new NormalizationError('invalid_input');
  return repositoryRelativePath(value, 'invalid_input', root);
}

function ruleIdentifier(value: unknown): string {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ALIASES)
    throw new NormalizationError('invalid_input');
  const names: string[] = [];
  for (let i = 0; i < value.length; i++) {
    if (!Object.hasOwn(value, i)) throw new NormalizationError('invalid_input');
    const name = value[i];
    if (
      typeof name !== 'string' ||
      name.length === 0 ||
      name.length > 128 ||
      name !== name.trim() ||
      /\s/u.test(name)
    ) {
      throw new NormalizationError('invalid_input');
    }
    names.push(name);
  }
  const canonical = [...new Set(names.filter((name) => /^MD[0-9]{3}$/u.test(name)))];
  if (canonical.length !== 1) throw new NormalizationError('invalid_input');
  return canonical[0]!;
}

function diagnostic(value: unknown, path: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NormalizationError('invalid_input');
  const item = value as MarkdownlintJsonDiagnostic;
  const column = item.errorRange;
  if (
    column !== undefined &&
    (!Array.isArray(column) ||
      column.length !== 2 ||
      !Number.isSafeInteger(column[0]) ||
      (column[0] as number) < 1 ||
      !Number.isSafeInteger(column[1]) ||
      (column[1] as number) < 1)
  ) {
    throw new NormalizationError('invalid_input');
  }
  return {
    path,
    ruleId: ruleIdentifier(item.ruleNames),
    startLine: item.lineNumber,
    ...(column === undefined ? {} : { column: column[0] }),
  };
}

/** Adapts decoded markdownlint library results to the shared markdownlint evidence normalizer. */
export function normalizeMarkdownlintJsonObservations(
  input: MarkdownlintJsonObservationsInput,
): NormalizedMarkdownLintEvidence {
  if (!input || typeof input !== 'object' || !Array.isArray(input.reviewedFiles))
    throw new NormalizationError('invalid_input');
  if (input.reviewedFiles.length > MARKDOWN_LINT_MAX_FILES)
    throw new NormalizationError('size_limit');
  for (let i = 0; i < input.reviewedFiles.length; i++)
    if (!Object.hasOwn(input.reviewedFiles, i)) throw new NormalizationError('invalid_input');
  const root = checkedRepositoryRoot(input.checkoutRoot, 'invalid_input');
  const report = input.results;
  if (report === undefined) {
    return normalizeMarkdownLintEvidence({
      provenance: input.provenance,
      origin: input.origin,
      reviewedFiles: input.reviewedFiles,
      changedFiles: input.changedFiles,
    });
  }
  if (!report || typeof report !== 'object' || Array.isArray(report))
    throw new NormalizationError('invalid_input');

  const keys = Object.keys(report);
  if (keys.length > MARKDOWN_LINT_MAX_FILES) throw new NormalizationError('size_limit');
  const reviewed = new Set(input.reviewedFiles.map((file) => canonicalFilePath(file, undefined)));
  const resultByPath = new Map<string, readonly MarkdownlintJsonDiagnostic[]>();
  let count = 0;
  for (const key of keys) {
    const path = canonicalFilePath(key, root);
    if (!reviewed.has(path) || resultByPath.has(path))
      throw new NormalizationError('invalid_input');
    const entries = report[key];
    if (!Array.isArray(entries)) throw new NormalizationError('invalid_input');
    count += entries.length;
    if (count > MARKDOWN_LINT_MAX_DIAGNOSTICS) throw new NormalizationError('size_limit');
    for (let i = 0; i < entries.length; i++)
      if (!Object.hasOwn(entries, i)) throw new NormalizationError('invalid_input');
    resultByPath.set(path, entries);
  }

  const diagnostics = [...resultByPath].flatMap(([path, entries]) =>
    entries.map((entry) => diagnostic(entry, path)),
  );
  // A report is complete only when it explicitly accounts for every reviewed file.
  if ([...reviewed].some((path) => !resultByPath.has(path))) {
    return normalizeMarkdownLintEvidence({
      provenance: input.provenance,
      origin: input.origin,
      reviewedFiles: input.reviewedFiles,
      changedFiles: input.changedFiles,
    });
  }
  return normalizeMarkdownLintEvidence({
    provenance: input.provenance,
    origin: input.origin,
    reviewedFiles: input.reviewedFiles,
    changedFiles: input.changedFiles,
    diagnostics,
  });
}
