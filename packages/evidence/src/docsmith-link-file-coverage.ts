import {
  composeDocSmithFileBaseline,
  type BaselineExecutionStatus,
  type BaselineFileStatus,
  type DocSmithBaselineInput,
  type DocSmithFileBaseline,
} from './docsmith-file-baseline.js';
import {
  INTERNAL_DOC_LINKS_VERSION,
  validateInternalDocLinks,
  type DocFile,
  type DocLink,
  type DocLinkDiagnosticCode,
} from './internal-doc-links.js';

export type DocSmithLinkCheckStatus =
  'clean' | 'findings' | 'incomplete' | 'failed' | 'unavailable';

export interface DocSmithLinkExtractionInput {
  readonly execution: BaselineExecutionStatus;
  readonly revision: string;
  readonly files?: readonly {
    readonly path: string;
    readonly status: BaselineFileStatus;
  }[];
  /**
   * Extracted links from reviewed files.
   * Omitted means extraction output is unavailable (distinct from `[]`, which
   * means extraction completed with zero links found).
   */
  readonly links?: readonly DocLink[];
}

export interface DocSmithLinkTargetInventoryInput {
  readonly revision: string;
  /**
   * Complete repository target inventory, including unchanged destination files
   * and optional exact renderer-generated anchor inventories.
   * Omitted means the target inventory is unavailable.
   */
  readonly files?: readonly DocFile[];
}

export interface DocSmithLinkFileCoverageInput {
  readonly revision: string;
  readonly baseline: DocSmithBaselineInput;
  readonly linkExtraction: DocSmithLinkExtractionInput;
  readonly targetInventory: DocSmithLinkTargetInventoryInput;
}

export interface DocSmithLinkDiagnostic {
  readonly code: DocLinkDiagnosticCode;
  readonly linkIndex: number;
  readonly sourcePath: string;
  readonly line: number;
}

export interface DocSmithLinkFileCoverageFile {
  readonly path: string;
  readonly markdownlint: BaselineFileStatus | 'unavailable';
  readonly vale: BaselineFileStatus | 'unavailable';
  readonly linkExtraction: BaselineFileStatus | 'unavailable';
  readonly linkCheck: DocSmithLinkCheckStatus;
  readonly linkDiagnosticCount: number | null;
}

export interface DocSmithLinkFileCoverageResult {
  readonly revision: string;
  readonly inventory: 'available' | 'unavailable';
  readonly evidenceLevel: 'static_tool' | null;
  readonly baseline: DocSmithFileBaseline;
  readonly files: readonly DocSmithLinkFileCoverageFile[];
  readonly links: {
    readonly execution: BaselineExecutionStatus;
    readonly status: DocSmithLinkCheckStatus;
    readonly validatorVersion: typeof INTERNAL_DOC_LINKS_VERSION;
    readonly evidenceLevel: 'static_tool' | null;
    readonly targetInventory: 'available' | 'unavailable';
    readonly extractedLinkCount: number | null;
    readonly diagnostics: readonly DocSmithLinkDiagnostic[];
    readonly unverifiedCount: number;
  };
}

const MAX_FILES = 1000;
const MAX_LINKS = 1000;
const REVISION_LIMIT = 128;

function fail(): never {
  throw new Error('invalid DocSmith link file coverage input');
}

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function normalizeRevision(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > REVISION_LIMIT ||
    value !== value.trim() ||
    hasControlChars(value)
  ) {
    fail();
  }
  return value;
}

function validateFileStatuses(
  supplied: DocSmithLinkExtractionInput['files'],
  inventory: readonly string[],
  inventoryAvailable: boolean,
  execution: BaselineExecutionStatus,
): Map<string, BaselineFileStatus> {
  const result = new Map<string, BaselineFileStatus>();
  if (!inventoryAvailable) {
    if (supplied !== undefined) {
      if (!Array.isArray(supplied) || supplied.length > 0) fail();
    }
    return result;
  }
  if (!Array.isArray(supplied) || supplied.length !== inventory.length) fail();
  const admitted = new Set(inventory);
  for (let i = 0; i < supplied.length; i += 1) {
    if (!(i in supplied)) fail();
    const entry = supplied[i];
    if (!entry || typeof entry !== 'object') fail();
    if (!admitted.has(entry.path) || result.has(entry.path)) fail();
    if (!['reviewed', 'skipped', 'failed'].includes(entry.status)) fail();
    if (execution === 'failed' && entry.status === 'reviewed') fail();
    result.set(entry.path, entry.status);
  }
  if (result.size !== admitted.size) fail();
  return result;
}

function validateExtractedLinks(
  links: readonly DocLink[],
  admitted: ReadonlySet<string>,
  extractionStatuses: ReadonlyMap<string, BaselineFileStatus>,
  execution: BaselineExecutionStatus,
): readonly DocLink[] {
  if (!Array.isArray(links) || links.length > MAX_LINKS) fail();
  const sanitized: DocLink[] = [];
  for (let i = 0; i < links.length; i += 1) {
    if (!(i in links)) fail();
    const link = links[i];
    if (!link || typeof link !== 'object') fail();
    if (!admitted.has(link.sourcePath)) fail();
    if (execution === 'completed' && extractionStatuses.get(link.sourcePath) !== 'reviewed') {
      fail();
    }
    sanitized.push({
      sourcePath: link.sourcePath,
      line: link.line,
      destination: link.destination,
    });
  }
  return sanitized;
}

/**
 * Internal offline helper joining DocSmith's Markdown file baseline with
 * internal link validation on the same caller-admitted revision and changed
 * Markdown inventory. Always capped at `static_tool`; never fetches links.
 */
export function composeDocSmithLinkFileCoverage(
  input: DocSmithLinkFileCoverageInput,
): DocSmithLinkFileCoverageResult {
  if (!input || typeof input !== 'object') fail();
  if (!input.baseline || !input.linkExtraction || !input.targetInventory) fail();

  const revision = normalizeRevision(input.revision);
  const extractionRevision = normalizeRevision(input.linkExtraction.revision);
  const targetRevision = normalizeRevision(input.targetInventory.revision);
  if (extractionRevision !== revision || targetRevision !== revision) fail();

  const execution = input.linkExtraction.execution;
  if (execution !== 'completed' && execution !== 'failed') fail();

  const baseline = composeDocSmithFileBaseline(input.baseline);
  const inventoryAvailable = baseline.inventory === 'available';
  const inventory = baseline.files.map((file) => file.path);
  const admitted = new Set(inventory);

  const extractionStatuses = validateFileStatuses(
    input.linkExtraction.files,
    inventory,
    inventoryAvailable,
    execution,
  );

  const rawLinks = input.linkExtraction.links;
  const sanitizedLinks =
    rawLinks === undefined
      ? undefined
      : validateExtractedLinks(rawLinks, admitted, extractionStatuses, execution);

  const rawTargetFiles = input.targetInventory.files;
  const targetInventoryAvailable = rawTargetFiles !== undefined;
  if (targetInventoryAvailable) {
    if (!Array.isArray(rawTargetFiles) || rawTargetFiles.length > MAX_FILES) fail();
    for (let i = 0; i < rawTargetFiles.length; i += 1) {
      if (!(i in rawTargetFiles)) fail();
    }
  }

  let diagnostics: DocSmithLinkDiagnostic[] = [];
  let unverifiedCount = 0;
  let brokenCount = 0;
  const fileBrokenCounts = new Map<string, number>();
  const fileUnknownCounts = new Map<string, number>();

  const canValidate =
    inventoryAvailable &&
    execution === 'completed' &&
    sanitizedLinks !== undefined &&
    targetInventoryAvailable;

  if (canValidate) {
    const validation = validateInternalDocLinks({
      files: rawTargetFiles,
      links: sanitizedLinks,
    });
    diagnostics = validation.diagnostics.map((diagnostic) => {
      const source = sanitizedLinks[diagnostic.linkIndex]!;
      if (diagnostic.code === 'unknown-anchors') {
        unverifiedCount += 1;
        fileUnknownCounts.set(
          source.sourcePath,
          (fileUnknownCounts.get(source.sourcePath) ?? 0) + 1,
        );
      } else {
        brokenCount += 1;
        fileBrokenCounts.set(source.sourcePath, (fileBrokenCounts.get(source.sourcePath) ?? 0) + 1);
      }
      return Object.freeze({
        code: diagnostic.code,
        linkIndex: diagnostic.linkIndex,
        sourcePath: source.sourcePath,
        line: source.line,
      });
    });
  }

  const hasUnreviewedFile = inventory.some((path) => extractionStatuses.get(path) !== 'reviewed');

  const linkStatus: DocSmithLinkCheckStatus = !inventoryAvailable
    ? 'unavailable'
    : execution === 'failed'
      ? 'failed'
      : sanitizedLinks === undefined || !targetInventoryAvailable
        ? 'unavailable'
        : brokenCount > 0
          ? 'findings'
          : hasUnreviewedFile || inventory.length === 0 || unverifiedCount > 0
            ? 'incomplete'
            : 'clean';

  const linkEvidenceLevel: 'static_tool' | null =
    linkStatus === 'clean' || linkStatus === 'findings' ? 'static_tool' : null;

  const extractedLinkCount =
    execution === 'failed' || sanitizedLinks === undefined ? null : sanitizedLinks.length;

  const files: DocSmithLinkFileCoverageFile[] = baseline.files.map((baseFile) => {
    const extractionStatus: BaselineFileStatus | 'unavailable' =
      execution === 'failed' ? 'failed' : (extractionStatuses.get(baseFile.path) ?? 'unavailable');

    const brokenForFile = fileBrokenCounts.get(baseFile.path) ?? 0;
    const unknownForFile = fileUnknownCounts.get(baseFile.path) ?? 0;

    let fileLinkCheck: DocSmithLinkCheckStatus;
    let fileDiagnosticCount: number | null;

    if (execution === 'failed') {
      fileLinkCheck = 'failed';
      fileDiagnosticCount = null;
    } else if (sanitizedLinks === undefined || !targetInventoryAvailable) {
      fileLinkCheck = 'unavailable';
      fileDiagnosticCount = null;
    } else if (extractionStatus === 'failed') {
      fileLinkCheck = 'failed';
      fileDiagnosticCount = 0;
    } else if (extractionStatus !== 'reviewed') {
      fileLinkCheck = 'incomplete';
      fileDiagnosticCount = 0;
    } else if (brokenForFile > 0) {
      fileLinkCheck = 'findings';
      fileDiagnosticCount = brokenForFile + unknownForFile;
    } else if (unknownForFile > 0) {
      fileLinkCheck = 'incomplete';
      fileDiagnosticCount = unknownForFile;
    } else {
      fileLinkCheck = 'clean';
      fileDiagnosticCount = 0;
    }

    return Object.freeze({
      path: baseFile.path,
      markdownlint: baseFile.markdownlint,
      vale: baseFile.vale,
      linkExtraction: extractionStatus,
      linkCheck: fileLinkCheck,
      linkDiagnosticCount: fileDiagnosticCount,
    });
  });

  const evidenceLevel: 'static_tool' | null =
    baseline.markdownlint.evidence.evidenceLevel === 'static_tool' ||
    baseline.vale.evidence.evidenceLevel === 'static_tool' ||
    linkEvidenceLevel === 'static_tool'
      ? 'static_tool'
      : null;

  return Object.freeze({
    revision,
    inventory: baseline.inventory,
    evidenceLevel,
    baseline,
    files: Object.freeze(files),
    links: Object.freeze({
      execution,
      status: linkStatus,
      validatorVersion: INTERNAL_DOC_LINKS_VERSION,
      evidenceLevel: linkEvidenceLevel,
      targetInventory: targetInventoryAvailable ? 'available' : 'unavailable',
      extractedLinkCount,
      diagnostics: Object.freeze(diagnostics),
      unverifiedCount,
    }),
  });
}
