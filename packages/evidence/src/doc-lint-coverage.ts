import { repositoryRelativePath, type ChangedFile } from './changed-lines.js';
import {
  normalizeMarkdownLintEvidence,
  type MarkdownLintDiagnosticInput,
  type MarkdownLintOrigin,
} from './markdown-lint-evidence.js';
import {
  projectValeProseEvidence,
  type ValeExecutionMetadata,
  type ValeFileCoverage,
  type ValeObservation,
} from './vale-prose-evidence.js';
import type { TrustedToolProvenance } from './sarif.js';

export interface DocLintCoverageInput {
  readonly admittedFiles: readonly string[];
  readonly changedFiles: readonly ChangedFile[];
  readonly valeExecution: ValeExecutionMetadata;
  readonly valeFiles: readonly ValeFileCoverage[];
  readonly valeObservations: readonly ValeObservation[];
  readonly markdownlintProvenance: TrustedToolProvenance;
  readonly markdownlintOrigin: MarkdownLintOrigin;
  readonly markdownlintFiles?: readonly string[];
  readonly markdownlintDiagnostics?: readonly MarkdownLintDiagnosticInput[];
}

export interface DocLintCoverageDocument {
  readonly path: string;
  readonly vale: 'reviewed' | 'skipped' | 'failed' | 'missing';
  readonly markdownlint: 'reviewed' | 'missing' | 'unavailable';
  readonly explicitlyReviewedByBoth: boolean;
  readonly coverage: 'complete' | 'partial';
  readonly valeFindings: readonly {
    readonly check: string;
    readonly severity: string;
    readonly line: number;
  }[];
  readonly markdownlintFindings: readonly {
    readonly ruleId: string;
    readonly startLine: number;
    readonly endLine: number;
  }[];
}

export interface DocLintCoverageResult {
  readonly toolVersions: { readonly vale: string; readonly markdownlint: string };
  readonly documents: readonly DocLintCoverageDocument[];
  readonly mismatchedPaths: readonly string[];
}

const MARKDOWN = /\.(?:md|markdown|mdx)$/iu;
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Composes offline tool projectors over a single caller-admitted document set. */
export function projectDocLintCoverage(input: DocLintCoverageInput): DocLintCoverageResult {
  const admitted = new Set<string>();
  for (const path of input.admittedFiles) {
    if (
      repositoryRelativePath(path, 'invalid_input') !== path ||
      !MARKDOWN.test(path) ||
      admitted.has(path)
    )
      throw new Error('invalid admitted Markdown inventory');
    admitted.add(path);
  }

  const mismatched = new Set<string>();
  const valeFiles = input.valeFiles.filter((file) => {
    if (!admitted.has(file.path)) {
      mismatched.add(file.path);
      return false;
    }
    return true;
  });
  for (const path of input.markdownlintFiles ?? []) if (!admitted.has(path)) mismatched.add(path);
  for (const item of input.valeObservations)
    if (!admitted.has(item.path)) mismatched.add(item.path);
  for (const item of input.markdownlintDiagnostics ?? [])
    if (!admitted.has(item.path)) mismatched.add(item.path);

  const valeReviewed = new Set(
    valeFiles.filter((file) => file.status === 'reviewed').map((file) => file.path),
  );
  const vale = projectValeProseEvidence(input.valeExecution, {
    files: valeFiles,
    observations: input.valeObservations.filter((item) => valeReviewed.has(item.path)),
    changedFiles: input.changedFiles,
  });
  const mdFiles = (input.markdownlintFiles ?? []).filter((path) => admitted.has(path));
  const mdFileSet = new Set(mdFiles);
  const markdownlint = normalizeMarkdownLintEvidence({
    provenance: input.markdownlintProvenance,
    origin: input.markdownlintOrigin,
    ...(input.markdownlintFiles === undefined ? {} : { reviewedFiles: mdFiles }),
    ...(input.markdownlintDiagnostics === undefined
      ? {}
      : { diagnostics: input.markdownlintDiagnostics.filter((item) => mdFileSet.has(item.path)) }),
    changedFiles: input.changedFiles,
  });
  const valeByPath = new Map(vale.files.map((file) => [file.path, file.status]));
  const valeFindings = new Map<string, typeof vale.findings>();
  for (const finding of vale.findings)
    valeFindings.set(finding.path, [...(valeFindings.get(finding.path) ?? []), finding]);
  const mdFindings = new Map<string, typeof markdownlint.diagnostics>();
  for (const finding of markdownlint.diagnostics)
    mdFindings.set(finding.path, [...(mdFindings.get(finding.path) ?? []), finding]);
  const documents = input.changedFiles
    .map(({ path }) => path)
    .filter((path) => admitted.has(path))
    .sort(compare)
    .map((path) => {
      const v: DocLintCoverageDocument['vale'] =
        vale.status === 'failed' ? 'failed' : (valeByPath.get(path) ?? 'missing');
      const m =
        input.markdownlintFiles === undefined || input.markdownlintDiagnostics === undefined
          ? ('unavailable' as const)
          : mdFileSet.has(path)
            ? ('reviewed' as const)
            : ('missing' as const);
      const both = v === 'reviewed' && m === 'reviewed' && vale.status !== 'failed';
      return {
        path,
        vale: v,
        markdownlint: m,
        explicitlyReviewedByBoth: both,
        coverage: both ? ('complete' as const) : ('partial' as const),
        valeFindings: (valeFindings.get(path) ?? []).map(({ check, severity, line }) => ({
          check,
          severity,
          line,
        })),
        markdownlintFindings: (mdFindings.get(path) ?? []).map(
          ({ ruleId, startLine, endLine }) => ({ ruleId, startLine, endLine }),
        ),
      };
    });
  return {
    toolVersions: { vale: vale.toolVersion, markdownlint: markdownlint.tool.version },
    documents,
    mismatchedPaths: [...mismatched].sort(compare),
  };
}
