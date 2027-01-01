import {
  compareInternalDocLinkRegressions,
  type DocLinkRegressionDiagnostic,
  type DocLinkRegressionSnapshot,
} from './doc-link-regressions.js';

/** Summarizes newly missing documentation targets across inbound link occurrences offline. */
export const DOC_LINK_BREAKAGE_IMPACT_VERSION = '1.0.0';
const LINK_LIMIT = 1000;
const ID_LIMIT = 256;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;

export interface DocLinkTargetIdentity {
  /** Caller-supplied occurrence ID matching an entry in `head.links`. */
  readonly occurrenceId: string;
  /** Canonical repository-relative target file path. */
  readonly targetPath: string;
  /** Canonical fragment on `targetPath`; required for `missing-anchor` diagnostics. */
  readonly fragment?: string;
}

export interface DocLinkBreakageImpactInput {
  readonly base: DocLinkRegressionSnapshot;
  readonly head: DocLinkRegressionSnapshot;
  readonly targets: readonly DocLinkTargetIdentity[];
}

export interface DocLinkBreakageOccurrence {
  readonly occurrenceId: string;
  readonly sourcePath: string;
  readonly line: number;
}

export interface DocLinkBreakageTargetGroup {
  readonly code: 'missing-file' | 'missing-anchor';
  readonly targetPath: string;
  readonly fragment?: string;
  readonly occurrenceCount: number;
  readonly affectedDocumentCount: number;
  readonly affectedDocuments: readonly string[];
  readonly occurrences: readonly DocLinkBreakageOccurrence[];
}

export interface DocLinkBreakageImpactResult {
  readonly validatorVersion: typeof DOC_LINK_BREAKAGE_IMPACT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly groups: readonly DocLinkBreakageTargetGroup[];
  readonly preExisting: readonly DocLinkRegressionDiagnostic[];
  readonly inconclusive: readonly DocLinkRegressionDiagnostic[];
  readonly otherNew: readonly DocLinkRegressionDiagnostic[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function hasControlChars(value: string): boolean {
  return [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code < 32 || code === 127;
  });
}

function validText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= TEXT_LIMIT && !hasControlChars(value);
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    !hasControlChars(value)
  );
}

function validFilePath(value: unknown): value is string {
  return (
    validText(value) &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

interface NormalizedTarget {
  readonly targetPath: string;
  readonly fragment: string | undefined;
}

function normalizeTargets(
  targets: readonly DocLinkTargetIdentity[],
  headOccurrenceIds: ReadonlySet<string>,
): Map<string, NormalizedTarget> {
  if (!Array.isArray(targets) || targets.length > LINK_LIMIT) invalid();
  const byOccurrenceId = new Map<string, NormalizedTarget>();
  for (const entry of targets) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) invalid();
    if (!validId(entry.occurrenceId)) invalid();
    if (byOccurrenceId.has(entry.occurrenceId)) invalid();
    if (!headOccurrenceIds.has(entry.occurrenceId)) invalid();
    if (!validFilePath(entry.targetPath)) invalid();
    let fragment: string | undefined;
    if (entry.fragment !== undefined) {
      if (!validText(entry.fragment) || entry.fragment.length === 0) invalid();
      fragment = entry.fragment;
    }
    byOccurrenceId.set(entry.occurrenceId, {
      targetPath: entry.targetPath,
      fragment,
    });
  }
  return byOccurrenceId;
}

/**
 * Reuses `compareInternalDocLinkRegressions` and groups newly missing files and
 * fragments by caller-supplied canonical target identity. Retains exact head
 * locations, counts repeated references in one source separately from affected
 * documents, and keeps pre-existing and inconclusive diagnostics separate.
 */
export function summarizeDocLinkBreakageImpact(
  input: DocLinkBreakageImpactInput,
): DocLinkBreakageImpactResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();

  const regression = compareInternalDocLinkRegressions({
    base: input.base,
    head: input.head,
  });

  const headOccurrenceIds = new Set(input.head.links.map((link) => link.occurrenceId));
  const targetsByOccurrenceId = normalizeTargets(input.targets, headOccurrenceIds);

  const grouped = new Map<
    string,
    {
      code: 'missing-file' | 'missing-anchor';
      targetPath: string;
      fragment: string | undefined;
      occurrences: DocLinkBreakageOccurrence[];
    }
  >();
  const preExisting: DocLinkRegressionDiagnostic[] = [];
  const inconclusive: DocLinkRegressionDiagnostic[] = [];
  const otherNew: DocLinkRegressionDiagnostic[] = [];

  for (const diagnostic of regression.diagnostics) {
    if (diagnostic.status === 'pre-existing') {
      preExisting.push(diagnostic);
      continue;
    }
    if (diagnostic.status === 'inconclusive') {
      inconclusive.push(diagnostic);
      continue;
    }
    if (diagnostic.code !== 'missing-file' && diagnostic.code !== 'missing-anchor') {
      otherNew.push(diagnostic);
      continue;
    }

    const target = targetsByOccurrenceId.get(diagnostic.occurrenceId);
    if (!target) invalid();
    if (diagnostic.code === 'missing-anchor' && target.fragment === undefined) invalid();

    const fragment = diagnostic.code === 'missing-anchor' ? target.fragment : undefined;
    const key = `${diagnostic.code}\0${target.targetPath}\0${fragment ?? ''}`;
    let bucket = grouped.get(key);
    if (!bucket) {
      bucket = {
        code: diagnostic.code,
        targetPath: target.targetPath,
        fragment,
        occurrences: [],
      };
      grouped.set(key, bucket);
    }
    bucket.occurrences.push({
      occurrenceId: diagnostic.occurrenceId,
      sourcePath: diagnostic.sourcePath,
      line: diagnostic.line,
    });
  }

  const groups: DocLinkBreakageTargetGroup[] = [...grouped.values()]
    .map((bucket): DocLinkBreakageTargetGroup => {
      const occurrences = [...bucket.occurrences].sort(
        (left, right) =>
          compareText(left.sourcePath, right.sourcePath) ||
          left.line - right.line ||
          compareText(left.occurrenceId, right.occurrenceId),
      );
      const affectedDocuments = [...new Set(occurrences.map((item) => item.sourcePath))].sort(
        compareText,
      );
      const baseGroup = {
        code: bucket.code,
        targetPath: bucket.targetPath,
        occurrenceCount: occurrences.length,
        affectedDocumentCount: affectedDocuments.length,
        affectedDocuments,
        occurrences,
      };
      return bucket.fragment === undefined
        ? baseGroup
        : { ...baseGroup, fragment: bucket.fragment };
    })
    .sort(
      (left, right) =>
        compareText(left.code, right.code) ||
        compareText(left.targetPath, right.targetPath) ||
        compareText(left.fragment ?? '', right.fragment ?? ''),
    );

  const byOccurrenceId = (left: DocLinkRegressionDiagnostic, right: DocLinkRegressionDiagnostic) =>
    compareText(left.occurrenceId, right.occurrenceId);
  preExisting.sort(byOccurrenceId);
  inconclusive.sort(byOccurrenceId);
  otherNew.sort(byOccurrenceId);

  return {
    validatorVersion: DOC_LINK_BREAKAGE_IMPACT_VERSION,
    evidenceLevel: regression.evidenceLevel,
    groups,
    preExisting,
    inconclusive,
    otherNew,
  };
}
