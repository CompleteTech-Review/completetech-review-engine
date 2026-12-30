import {
  validateInternalDocLinks,
  type DocFile,
  type DocLink,
  type DocLinkDiagnosticCode,
} from './internal-doc-links.js';

/** Compares two caller-extracted, complete documentation link snapshots offline. */
export const DOC_LINK_REGRESSIONS_VERSION = '1.0.0';
const OCCURRENCE_ID_LIMIT = 256;
const LINK_LIMIT = 1000;

export interface DocLinkOccurrence extends DocLink {
  readonly occurrenceId: string;
}

export interface DocLinkRegressionSnapshot {
  readonly files: readonly DocFile[];
  readonly links: readonly DocLinkOccurrence[];
}

export interface DocLinkRegressionDiagnostic {
  readonly status: 'new' | 'pre-existing' | 'inconclusive';
  readonly code: DocLinkDiagnosticCode;
  readonly occurrenceId: string;
  readonly sourcePath: string;
  readonly line: number;
}

function validOccurrenceId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= OCCURRENCE_ID_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function normalizeLinks(links: readonly DocLinkOccurrence[]): {
  links: DocLink[];
  occurrenceIds: string[];
} {
  if (!Array.isArray(links) || links.length > LINK_LIMIT)
    throw new Error('invalid normalized input');
  const seen = new Set<string>();
  const normalized: DocLink[] = [];
  const occurrenceIds: string[] = [];
  for (const link of links) {
    if (
      !link ||
      typeof link !== 'object' ||
      Array.isArray(link) ||
      !validOccurrenceId(link.occurrenceId) ||
      seen.has(link.occurrenceId)
    )
      throw new Error('invalid normalized input');
    seen.add(link.occurrenceId);
    normalized.push({
      sourcePath: link.sourcePath,
      line: link.line,
      destination: link.destination,
    });
    occurrenceIds.push(link.occurrenceId);
  }
  return { links: normalized, occurrenceIds };
}

interface MappedDocLinkDiagnostic {
  readonly code: DocLinkDiagnosticCode;
  readonly sourcePath: string;
  readonly line: number;
}

function validateSnapshot(
  snapshot: DocLinkRegressionSnapshot,
): Map<string, MappedDocLinkDiagnostic> {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
    throw new Error('invalid normalized input');
  const normalized = normalizeLinks(snapshot.links);
  const result = validateInternalDocLinks({ files: snapshot.files, links: normalized.links });
  const diagnostics = new Map<string, MappedDocLinkDiagnostic>();
  for (const diagnostic of result.diagnostics) {
    const occurrenceId = normalized.occurrenceIds[diagnostic.linkIndex];
    const link = snapshot.links[diagnostic.linkIndex];
    if (occurrenceId === undefined || !link) throw new Error('invalid normalized input');
    diagnostics.set(occurrenceId, {
      code: diagnostic.code,
      sourcePath: link.sourcePath,
      line: link.line,
    });
  }
  return diagnostics;
}

/**
 * Validates each revision independently, then compares diagnostics by stable
 * caller-provided occurrence ID. Returned locations always come from `head`.
 */
export function compareInternalDocLinkRegressions(input: {
  readonly base: DocLinkRegressionSnapshot;
  readonly head: DocLinkRegressionSnapshot;
}): {
  readonly validatorVersion: typeof DOC_LINK_REGRESSIONS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DocLinkRegressionDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const base = validateSnapshot(input.base);
  const head = validateSnapshot(input.head);
  const diagnostics: DocLinkRegressionDiagnostic[] = [];
  for (const [occurrenceId, headDiagnostic] of head) {
    const baseCode = base.get(occurrenceId)?.code;
    const code = headDiagnostic.code;
    let status: DocLinkRegressionDiagnostic['status'];
    if (code === 'unknown-anchors' || (code === 'missing-anchor' && baseCode === 'unknown-anchors'))
      status = 'inconclusive';
    else if (baseCode === code) status = 'pre-existing';
    else status = 'new';
    diagnostics.push({
      status,
      code,
      occurrenceId,
      sourcePath: headDiagnostic.sourcePath,
      line: headDiagnostic.line,
    });
  }
  diagnostics.sort((a, b) =>
    a.occurrenceId < b.occurrenceId ? -1 : a.occurrenceId > b.occurrenceId ? 1 : 0,
  );
  return {
    validatorVersion: DOC_LINK_REGRESSIONS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
