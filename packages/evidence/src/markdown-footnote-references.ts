import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
  type MarkdownReferenceDiagnosticCode,
  type MarkdownReferenceUse,
} from './markdown-reference-resolution.js';

/** Compares caller-extracted local footnote references across two snapshots. */
export const MARKDOWN_FOOTNOTE_REFERENCES_VERSION = '1.0.0';
const OCCURRENCE_ID_LIMIT = 256;
const REFERENCE_LIMIT = 1000;

export interface MarkdownFootnoteUse extends MarkdownReferenceUse {
  /** Caller-resolved identity that remains stable when the reference moves. */
  readonly occurrenceId: string;
}

export interface MarkdownFootnoteSnapshot {
  readonly complete: boolean;
  readonly uses: readonly MarkdownFootnoteUse[];
  readonly definitions: readonly MarkdownReferenceDefinition[];
}

export interface MarkdownFootnoteRegressionDiagnostic {
  readonly code: 'retained-reference-unresolved' | 'new-reference-unresolved';
  readonly resolution: MarkdownReferenceDiagnosticCode;
  readonly occurrenceId: string;
  readonly documentPath: string;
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

function validateSnapshot(snapshot: MarkdownFootnoteSnapshot): {
  readonly usesById: ReadonlyMap<string, MarkdownFootnoteUse>;
  readonly unresolvedById: ReadonlyMap<string, MarkdownReferenceDiagnosticCode>;
} {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !Array.isArray(snapshot.uses) ||
    snapshot.uses.length > REFERENCE_LIMIT
  )
    throw new Error('invalid normalized input');
  const usesById = new Map<string, MarkdownFootnoteUse>();
  for (const use of snapshot.uses) {
    if (
      !use ||
      typeof use !== 'object' ||
      Array.isArray(use) ||
      !validOccurrenceId(use.occurrenceId) ||
      usesById.has(use.occurrenceId)
    )
      throw new Error('invalid normalized input');
    usesById.set(use.occurrenceId, use);
  }
  const resolution = resolveMarkdownReferences({
    complete: snapshot.complete,
    uses: snapshot.uses,
    definitions: snapshot.definitions,
  });
  const unresolvedById = new Map<string, MarkdownReferenceDiagnosticCode>();
  const definitionCounts = new Map<string, number>();
  for (const definition of snapshot.definitions) {
    const key = `${definition.documentPath}\0${definition.label}`;
    definitionCounts.set(key, (definitionCounts.get(key) ?? 0) + 1);
  }
  const usesByPosition = new Map<string, MarkdownFootnoteUse[]>();
  for (const use of snapshot.uses) {
    if ((definitionCounts.get(`${use.documentPath}\0${use.label}`) ?? 0) === 1) continue;
    const key = `${use.documentPath}\0${use.line}`;
    const atPosition = usesByPosition.get(key) ?? [];
    atPosition.push(use);
    usesByPosition.set(key, atPosition);
  }
  for (const diagnostic of resolution.diagnostics) {
    const key = `${diagnostic.documentPath}\0${diagnostic.line}`;
    const use = usesByPosition.get(key)?.shift();
    if (!use) throw new Error('invalid normalized input');
    unresolvedById.set(use.occurrenceId, diagnostic.code);
  }
  return { usesById, unresolvedById };
}

/** Compares resolution independently per snapshot and reports unresolved head uses. */
export function compareMarkdownFootnoteReferences(input: {
  readonly base: MarkdownFootnoteSnapshot;
  readonly head: MarkdownFootnoteSnapshot;
}): {
  readonly validatorVersion: typeof MARKDOWN_FOOTNOTE_REFERENCES_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly MarkdownFootnoteRegressionDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const base = validateSnapshot(input.base);
  const head = validateSnapshot(input.head);
  const diagnostics: MarkdownFootnoteRegressionDiagnostic[] = [];
  for (const [occurrenceId, use] of head.usesById) {
    const resolution = head.unresolvedById.get(occurrenceId);
    if (!resolution) continue;
    const retained = base.usesById.has(occurrenceId);
    if (retained && base.unresolvedById.has(occurrenceId)) continue;
    diagnostics.push({
      code: retained ? 'retained-reference-unresolved' : 'new-reference-unresolved',
      resolution,
      occurrenceId,
      documentPath: use.documentPath,
      line: use.line,
    });
  }
  diagnostics.sort((left, right) =>
    left.documentPath < right.documentPath
      ? -1
      : left.documentPath > right.documentPath
        ? 1
        : left.line - right.line ||
          (left.occurrenceId < right.occurrenceId
            ? -1
            : left.occurrenceId > right.occurrenceId
              ? 1
              : 0),
  );
  return {
    validatorVersion: MARKDOWN_FOOTNOTE_REFERENCES_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
