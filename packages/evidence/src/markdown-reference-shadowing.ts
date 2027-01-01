/** Finds retained Markdown reference definitions displaced by a new earlier definition. */
export const MARKDOWN_REFERENCE_SHADOWING_VERSION = '1.0.0';

const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

export interface MarkdownReferenceShadowingUse {
  readonly referenceId: string;
  readonly documentId: string;
  readonly sourcePath: string;
  readonly line: number;
  /** Label normalized by the caller's Markdown renderer. */
  readonly label: string;
}
export interface MarkdownReferenceShadowingDefinition {
  readonly definitionId: string;
  readonly documentId: string;
  readonly sourcePath: string;
  readonly line: number;
  /** Renderer/source order within this document. */
  readonly order: number;
  /** Label normalized by the caller's Markdown renderer. */
  readonly label: string;
  /** Destination normalized by the caller, used to rule out edits. */
  readonly destination: string;
}
export interface MarkdownReferenceShadowingWinner {
  readonly documentId: string;
  readonly label: string;
  /** Definition selected by the renderer for this document and normalized label. */
  readonly definitionId: string;
}
export interface MarkdownReferenceShadowingRevision {
  /** True only when caller parsing captured the complete relevant reference inventory. */
  readonly complete: boolean;
  readonly uses: readonly MarkdownReferenceShadowingUse[];
  readonly definitions: readonly MarkdownReferenceShadowingDefinition[];
  readonly winners: readonly MarkdownReferenceShadowingWinner[];
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown, limit = TEXT_LIMIT): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}
function path(value: unknown): value is string {
  return (
    text(value, PATH_LIMIT) &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function id(value: unknown): value is string {
  return text(value, ID_LIMIT);
}
function key(documentId: string, label: string): string {
  return JSON.stringify([documentId, label]);
}
function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Caller owns provenance and completeness; incomplete revisions yield no shadowing claims. */
export function compareMarkdownReferenceShadowing(input: {
  readonly before: MarkdownReferenceShadowingRevision;
  readonly after: MarkdownReferenceShadowingRevision;
}): {
  readonly helperVersion: typeof MARKDOWN_REFERENCE_SHADOWING_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly complete: boolean;
  readonly shadowings: readonly {
    readonly documentId: string;
    readonly label: string;
    readonly shadowedDefinition: {
      readonly definitionId: string;
      readonly sourcePath: string;
      readonly line: number;
    };
    readonly winningDefinition: {
      readonly definitionId: string;
      readonly sourcePath: string;
      readonly line: number;
    };
    readonly affectedUses: readonly {
      readonly referenceId: string;
      readonly sourcePath: string;
      readonly line: number;
    }[];
  }[];
} {
  if (!record(input)) return invalid();
  const normalize = (revision: unknown) => {
    if (
      !record(revision) ||
      typeof revision.complete !== 'boolean' ||
      !Array.isArray(revision.uses) ||
      !Array.isArray(revision.definitions) ||
      !Array.isArray(revision.winners) ||
      revision.uses.length + revision.definitions.length > LIMIT ||
      revision.winners.length > LIMIT
    )
      return invalid();
    const uses = new Map<string, MarkdownReferenceShadowingUse>();
    const documentPaths = new Map<string, string>();
    const bindPath = (documentId: string, sourcePath: string) => {
      const existing = documentPaths.get(documentId);
      if (existing !== undefined && existing !== sourcePath) invalid();
      documentPaths.set(documentId, sourcePath);
    };
    for (const raw of revision.uses) {
      if (
        !record(raw) ||
        !id(raw.referenceId) ||
        !id(raw.documentId) ||
        !path(raw.sourcePath) ||
        !Number.isSafeInteger(raw.line) ||
        (raw.line as number) < 1 ||
        !text(raw.label) ||
        uses.has(raw.referenceId)
      )
        return invalid();
      bindPath(raw.documentId, raw.sourcePath);
      uses.set(raw.referenceId, raw as unknown as MarkdownReferenceShadowingUse);
    }
    const definitions = new Map<string, MarkdownReferenceShadowingDefinition>();
    const orderKeys = new Set<string>();
    for (const raw of revision.definitions) {
      if (
        !record(raw) ||
        !id(raw.definitionId) ||
        !id(raw.documentId) ||
        !path(raw.sourcePath) ||
        !Number.isSafeInteger(raw.line) ||
        (raw.line as number) < 1 ||
        !Number.isSafeInteger(raw.order) ||
        (raw.order as number) < 0 ||
        !text(raw.label) ||
        typeof raw.destination !== 'string' ||
        raw.destination.length > TEXT_LIMIT ||
        [...raw.destination].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127) ||
        definitions.has(raw.definitionId)
      )
        return invalid();
      bindPath(raw.documentId, raw.sourcePath);
      const orderKey = JSON.stringify([raw.documentId, raw.order]);
      if (orderKeys.has(orderKey)) return invalid();
      orderKeys.add(orderKey);
      definitions.set(raw.definitionId, raw as unknown as MarkdownReferenceShadowingDefinition);
    }
    const winners = new Map<string, MarkdownReferenceShadowingDefinition>();
    for (const raw of revision.winners) {
      if (!record(raw) || !id(raw.documentId) || !text(raw.label) || !id(raw.definitionId))
        return invalid();
      const k = key(raw.documentId, raw.label);
      const definition = definitions.get(raw.definitionId);
      if (
        winners.has(k) ||
        !definition ||
        definition.documentId !== raw.documentId ||
        definition.label !== raw.label
      )
        return invalid();
      winners.set(k, definition);
    }
    for (const definition of definitions.values())
      if (!winners.has(key(definition.documentId, definition.label))) return invalid();
    return { uses, definitions, winners };
  };
  const before = normalize(input.before);
  const after = normalize(input.after);
  const complete = input.before.complete && input.after.complete;
  const shadowings: {
    documentId: string;
    label: string;
    shadowedDefinition: { definitionId: string; sourcePath: string; line: number };
    winningDefinition: { definitionId: string; sourcePath: string; line: number };
    affectedUses: { referenceId: string; sourcePath: string; line: number }[];
  }[] = [];
  if (complete) {
    for (const [k, oldWinner] of before.winners) {
      const newWinner = after.winners.get(k);
      if (
        !newWinner ||
        newWinner.definitionId === oldWinner.definitionId ||
        before.definitions.has(newWinner.definitionId)
      )
        continue;
      const retained = after.definitions.get(oldWinner.definitionId);
      if (
        !retained ||
        retained.documentId !== oldWinner.documentId ||
        retained.label !== oldWinner.label ||
        retained.destination !== oldWinner.destination ||
        retained.sourcePath !== oldWinner.sourcePath
      )
        continue;
      if (newWinner.order >= retained.order) continue;
      const affectedUses = [...before.uses.values()]
        .filter(
          (use) =>
            use.documentId === oldWinner.documentId &&
            use.label === oldWinner.label &&
            after.uses.get(use.referenceId)?.documentId === use.documentId &&
            after.uses.get(use.referenceId)?.label === use.label,
        )
        .map((use) => ({
          referenceId: use.referenceId,
          sourcePath: use.sourcePath,
          line: use.line,
        }))
        .sort(
          (a, b) =>
            compareText(a.referenceId, b.referenceId) ||
            compareText(a.sourcePath, b.sourcePath) ||
            a.line - b.line,
        );
      if (!affectedUses.length) continue;
      shadowings.push({
        documentId: oldWinner.documentId,
        label: oldWinner.label,
        shadowedDefinition: {
          definitionId: retained.definitionId,
          sourcePath: retained.sourcePath,
          line: retained.line,
        },
        winningDefinition: {
          definitionId: newWinner.definitionId,
          sourcePath: newWinner.sourcePath,
          line: newWinner.line,
        },
        affectedUses,
      });
    }
  }
  shadowings.sort(
    (a, b) => compareText(a.documentId, b.documentId) || compareText(a.label, b.label),
  );
  return {
    helperVersion: MARKDOWN_REFERENCE_SHADOWING_VERSION,
    evidenceLevel: 'static_tool',
    complete,
    shadowings,
  };
}
