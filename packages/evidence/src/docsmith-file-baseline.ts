import type { ChangedFile } from './changed-lines.js';
import {
  normalizeMarkdownLintEvidence,
  type MarkdownLintDiagnosticInput,
  type NormalizedMarkdownLintEvidence,
} from './markdown-lint-evidence.js';
import type { TrustedToolProvenance } from './sarif.js';
import {
  projectValeProseEvidence,
  type ValeObservation,
  type ValeProjectionResult,
} from './vale-prose-evidence.js';

export type BaselineFileStatus = 'reviewed' | 'skipped' | 'failed';
export type BaselineExecutionStatus = 'completed' | 'failed';

export interface DocSmithBaselineInput {
  /** The admitted changed Markdown snapshot. Omission means inventory is unavailable. */
  readonly inventory?: readonly string[];
  readonly changedFiles: readonly ChangedFile[];
  readonly markdownlint: {
    readonly execution: BaselineExecutionStatus;
    readonly provenance: TrustedToolProvenance;
    readonly files?: readonly { readonly path: string; readonly status: BaselineFileStatus }[];
    readonly diagnostics?: readonly MarkdownLintDiagnosticInput[];
  };
  readonly vale: {
    readonly execution: BaselineExecutionStatus;
    readonly toolVersion: string;
    readonly files?: readonly { readonly path: string; readonly status: BaselineFileStatus }[];
    readonly observations?: readonly ValeObservation[];
  };
}

export interface DocSmithBaselineFile {
  readonly path: string;
  readonly markdownlint: BaselineFileStatus | 'unavailable';
  readonly vale: BaselineFileStatus | 'unavailable';
}

export interface DocSmithFileBaseline {
  readonly inventory: 'available' | 'unavailable';
  readonly files: readonly DocSmithBaselineFile[];
  readonly markdownlint: {
    readonly execution: BaselineExecutionStatus;
    readonly status: 'clean' | 'findings' | 'incomplete' | 'failed' | 'unavailable';
    readonly evidence: Omit<NormalizedMarkdownLintEvidence, 'evidenceLevel'> & {
      readonly evidenceLevel?: 'static_tool';
    };
  };
  readonly vale: {
    readonly execution: BaselineExecutionStatus;
    readonly status: ValeProjectionResult['status'] | 'unavailable';
    readonly evidence: ValeProjectionResult;
  };
}

const MARKDOWN_PATH = /\.(?:md|markdown|mdx)$/iu;
const TEXT_ORDER = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function fail(): never {
  throw new Error('invalid DocSmith file baseline input');
}

function admittedInventory(paths: readonly string[] | undefined): readonly string[] | undefined {
  if (paths === undefined) return undefined;
  if (!Array.isArray(paths) || paths.length > 1000) fail();
  const seen = new Set<string>();
  for (const path of paths) {
    if (
      typeof path !== 'string' ||
      path.length === 0 ||
      path.length > 512 ||
      path.startsWith('/') ||
      path.includes('\\') ||
      path.split('/').some((part) => part === '' || part === '.' || part === '..') ||
      !MARKDOWN_PATH.test(path) ||
      seen.has(path)
    )
      fail();
    seen.add(path);
  }
  return [...seen].sort(TEXT_ORDER);
}

function fileStatuses(
  supplied: DocSmithBaselineInput['markdownlint']['files'],
  inventory: readonly string[] | undefined,
  execution: BaselineExecutionStatus,
): Map<string, BaselineFileStatus> {
  const result = new Map<string, BaselineFileStatus>();
  if (!inventory) {
    if (supplied?.length) fail();
    return result;
  }
  if (!Array.isArray(supplied) || supplied.length !== inventory.length) fail();
  const admitted = new Set(inventory);
  for (const file of supplied) {
    if (!file || !admitted.has(file.path) || result.has(file.path)) fail();
    if (!['reviewed', 'skipped', 'failed'].includes(file.status)) fail();
    if (execution === 'failed' && file.status === 'reviewed') fail();
    result.set(file.path, file.status);
  }
  if (result.size !== admitted.size) fail();
  return result;
}

/** Join offline normalized results over one admitted Markdown inventory. */
export function composeDocSmithFileBaseline(input: DocSmithBaselineInput): DocSmithFileBaseline {
  if (!input || typeof input !== 'object') fail();
  if (
    !input.markdownlint ||
    !input.vale ||
    !['completed', 'failed'].includes(input.markdownlint.execution) ||
    !['completed', 'failed'].includes(input.vale.execution)
  )
    fail();
  const inventory = admittedInventory(input.inventory);
  const markdownFiles = fileStatuses(
    input.markdownlint.files,
    inventory,
    input.markdownlint.execution,
  );
  const valeFiles = fileStatuses(input.vale.files, inventory, input.vale.execution);
  const changedFiles = input.changedFiles;
  const markdownReviewed = inventory?.filter((path) => markdownFiles.get(path) === 'reviewed');
  const valeProjectionFiles = inventory?.map((path) => ({
    path,
    status: input.vale.execution === 'failed' ? ('failed' as const) : valeFiles.get(path)!,
  }));
  const markdownEvidence = normalizeMarkdownLintEvidence({
    provenance: input.markdownlint.provenance,
    origin: 'executed',
    changedFiles,
    ...(input.markdownlint.execution === 'completed' && markdownReviewed
      ? {
          reviewedFiles: markdownReviewed,
          ...(input.markdownlint.diagnostics === undefined
            ? {}
            : { diagnostics: input.markdownlint.diagnostics }),
        }
      : {}),
  });
  const valeEvidence = projectValeProseEvidence(
    {
      status: input.vale.execution,
      tool: 'vale',
      toolVersion: input.vale.toolVersion,
    },
    {
      files:
        input.vale.execution === 'completed' && input.vale.observations === undefined
          ? []
          : (valeProjectionFiles ?? []),
      changedFiles,
      observations: inventory ? (input.vale.observations ?? []) : [],
    },
  );

  const markdownComplete = Boolean(
    inventory?.length &&
    input.markdownlint.execution === 'completed' &&
    markdownReviewed?.length === inventory.length,
  );
  const markdownStatus =
    !inventory ||
    (input.markdownlint.execution === 'completed' && input.markdownlint.diagnostics === undefined)
      ? 'unavailable'
      : input.markdownlint.execution === 'failed'
        ? 'failed'
        : !markdownComplete
          ? 'incomplete'
          : markdownEvidence.status;
  const exposedMarkdownEvidence: NormalizedMarkdownLintEvidence =
    markdownStatus === 'incomplete' ||
    markdownStatus === 'failed' ||
    markdownStatus === 'unavailable'
      ? Object.freeze({
          ...markdownEvidence,
          coverage: 'unavailable',
          status: 'unavailable',
          reviewedFileCount: null,
        })
      : markdownEvidence;
  const { evidenceLevel: _evidenceLevel, ...markdownEvidenceWithoutLevel } =
    exposedMarkdownEvidence;
  const finalMarkdownEvidence =
    markdownStatus !== 'clean' && markdownStatus !== 'findings'
      ? Object.freeze(markdownEvidenceWithoutLevel)
      : exposedMarkdownEvidence;
  const valeStatus =
    !inventory || (input.vale.execution === 'completed' && input.vale.observations === undefined)
      ? 'unavailable'
      : valeEvidence.status;
  const files = (inventory ?? []).map((path) => ({
    path,
    markdownlint: input.markdownlint.execution === 'failed' ? 'failed' : markdownFiles.get(path)!,
    vale: input.vale.execution === 'failed' ? 'failed' : valeFiles.get(path)!,
  }));

  return Object.freeze({
    inventory: inventory ? 'available' : 'unavailable',
    files: Object.freeze(files.map((file) => Object.freeze(file))),
    markdownlint: Object.freeze({
      execution: input.markdownlint.execution,
      status: markdownStatus,
      evidence: finalMarkdownEvidence,
    }),
    vale: Object.freeze({
      execution: input.vale.execution,
      status: valeStatus,
      evidence: valeEvidence,
    }),
  });
}
