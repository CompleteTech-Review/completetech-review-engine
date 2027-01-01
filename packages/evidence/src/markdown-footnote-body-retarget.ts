import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
  type MarkdownReferenceUse,
} from './markdown-reference-resolution.js';

/** Detects retained local footnote uses that resolve to a different logical definition. */
export const MARKDOWN_FOOTNOTE_BODY_RETARGET_VERSION = '1.0.0';
const ID_LIMIT = 256;
const REFERENCE_LIMIT = 1000;

export interface MarkdownFootnoteBodyRetargetUse extends MarkdownReferenceUse {
  /** Caller-resolved identity that remains stable when the reference moves or is relabeled. */
  readonly occurrenceId: string;
}

export interface MarkdownFootnoteBodyRetargetDefinition extends MarkdownReferenceDefinition {
  /** Caller-provided logical identity, separate from label spelling, line and body text. */
  readonly definitionId: string;
}

export interface MarkdownFootnoteBodyRetargetSnapshot {
  readonly complete: boolean;
  readonly uses: readonly MarkdownFootnoteBodyRetargetUse[];
  readonly definitions: readonly MarkdownFootnoteBodyRetargetDefinition[];
}

export interface MarkdownFootnoteBodyRetargetDiagnostic {
  readonly code: 'retained-reference-retargeted';
  readonly occurrenceId: string;
  readonly documentPath: string;
  readonly baseLine: number;
  readonly headLine: number;
  readonly baseDefinitionLine: number;
  readonly headDefinitionLine: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= ID_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function compositeKey(documentPath: string, value: string): string {
  return `${documentPath}\0${value}`;
}

function validateSnapshot(snapshot: MarkdownFootnoteBodyRetargetSnapshot): {
  readonly usesByKey: ReadonlyMap<string, MarkdownFootnoteBodyRetargetUse>;
  readonly resolvedByKey: ReadonlyMap<string, MarkdownFootnoteBodyRetargetDefinition>;
} {
  if (
    !isRecord(snapshot) ||
    !Array.isArray(snapshot.uses) ||
    !Array.isArray(snapshot.definitions) ||
    snapshot.uses.length > REFERENCE_LIMIT ||
    snapshot.definitions.length > REFERENCE_LIMIT
  ) {
    throw new Error('invalid normalized input');
  }

  for (const use of snapshot.uses) {
    if (!isRecord(use) || !validId(use.occurrenceId)) {
      throw new Error('invalid normalized input');
    }
  }
  for (const definition of snapshot.definitions) {
    if (!isRecord(definition) || !validId(definition.definitionId)) {
      throw new Error('invalid normalized input');
    }
  }

  resolveMarkdownReferences({
    complete: snapshot.complete,
    uses: snapshot.uses,
    definitions: snapshot.definitions,
  });

  const usesByKey = new Map<string, MarkdownFootnoteBodyRetargetUse>();
  for (const use of snapshot.uses) {
    const key = compositeKey(use.documentPath, use.occurrenceId);
    if (usesByKey.has(key)) throw new Error('invalid normalized input');
    usesByKey.set(key, use);
  }

  const definitionCounts = new Map<string, number>();
  const singleDefinitionByLabel = new Map<string, MarkdownFootnoteBodyRetargetDefinition>();
  for (const definition of snapshot.definitions) {
    const labelKey = compositeKey(definition.documentPath, definition.label);
    const nextCount = (definitionCounts.get(labelKey) ?? 0) + 1;
    definitionCounts.set(labelKey, nextCount);
    if (nextCount === 1) {
      singleDefinitionByLabel.set(labelKey, definition);
    } else {
      singleDefinitionByLabel.delete(labelKey);
    }
  }

  const resolvedByKey = new Map<string, MarkdownFootnoteBodyRetargetDefinition>();
  for (const [useKey, use] of usesByKey) {
    const definition = singleDefinitionByLabel.get(compositeKey(use.documentPath, use.label));
    if (definition) resolvedByKey.set(useKey, definition);
  }

  return { usesByKey, resolvedByKey };
}

/**
 * Compares uniquely resolved local footnote targets across two snapshots and emits
 * source locations when a retained use points to a different logical definition ID.
 */
export function compareMarkdownFootnoteBodyRetargets(input: {
  readonly base: MarkdownFootnoteBodyRetargetSnapshot;
  readonly head: MarkdownFootnoteBodyRetargetSnapshot;
}): {
  readonly validatorVersion: typeof MARKDOWN_FOOTNOTE_BODY_RETARGET_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly MarkdownFootnoteBodyRetargetDiagnostic[];
} {
  if (!isRecord(input)) throw new Error('invalid normalized input');
  const base = validateSnapshot(input.base);
  const head = validateSnapshot(input.head);
  const diagnostics: MarkdownFootnoteBodyRetargetDiagnostic[] = [];

  for (const [useKey, headUse] of head.usesByKey) {
    const baseUse = base.usesByKey.get(useKey);
    const baseTarget = base.resolvedByKey.get(useKey);
    const headTarget = head.resolvedByKey.get(useKey);
    if (!baseUse || !baseTarget || !headTarget) continue;
    if (baseTarget.definitionId === headTarget.definitionId) continue;

    diagnostics.push({
      code: 'retained-reference-retargeted',
      occurrenceId: headUse.occurrenceId,
      documentPath: headUse.documentPath,
      baseLine: baseUse.line,
      headLine: headUse.line,
      baseDefinitionLine: baseTarget.line,
      headDefinitionLine: headTarget.line,
    });
  }

  diagnostics.sort((left, right) =>
    left.documentPath < right.documentPath
      ? -1
      : left.documentPath > right.documentPath
        ? 1
        : left.headLine - right.headLine ||
          (left.occurrenceId < right.occurrenceId
            ? -1
            : left.occurrenceId > right.occurrenceId
              ? 1
              : 0),
  );

  return {
    validatorVersion: MARKDOWN_FOOTNOTE_BODY_RETARGET_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
