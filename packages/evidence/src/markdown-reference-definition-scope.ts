/** Compares first-definition reference resolution across explicit fragment assemblies. */
export const MARKDOWN_REFERENCE_DEFINITION_SCOPE_VERSION = '1.0.0';

const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;
const ID_LIMIT = 256;

export interface MarkdownReferenceDefinitionScopeUse {
  readonly occurrenceId: string;
  readonly fragmentId: string;
  readonly documentPath: string;
  readonly line: number;
  /** Label already normalized by the caller's Markdown renderer. */
  readonly label: string;
}
export interface MarkdownReferenceDefinitionScopeDefinition {
  readonly fragmentId: string;
  readonly documentPath: string;
  readonly line: number;
  /** Label already normalized by the caller's Markdown renderer. */
  readonly label: string;
  /** Destination already normalized by the caller. */
  readonly destination: string;
}
export interface MarkdownReferenceDefinitionScopeFragment {
  readonly id: string;
  readonly name: string;
  readonly uses: readonly MarkdownReferenceDefinitionScopeUse[];
  readonly definitions: readonly MarkdownReferenceDefinitionScopeDefinition[];
}
export interface MarkdownReferenceDefinitionScopeRetarget {
  readonly use: MarkdownReferenceDefinitionScopeUse;
  readonly beforeDefinition: Pick<
    MarkdownReferenceDefinitionScopeDefinition,
    'fragmentId' | 'documentPath' | 'line' | 'destination'
  >;
  readonly afterDefinition: Pick<
    MarkdownReferenceDefinitionScopeDefinition,
    'fragmentId' | 'documentPath' | 'line' | 'destination'
  >;
  readonly evidenceLevel: 'static_tool';
}

function invalid(): never {
  throw new Error('invalid normalized input');
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function text(value: unknown, limit = TEXT_LIMIT, allowEmpty = false): value is string {
  return (
    typeof value === 'string' &&
    (allowEmpty || value.length > 0) &&
    value.length <= limit &&
    ![...value].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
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
function key(documentPath: string, label: string): string {
  return JSON.stringify([documentPath, label]);
}

/** Provenance and extraction completeness are caller-owned; only supplied definitions are compared. */
export function compareMarkdownReferenceDefinitionScope(input: {
  readonly fragments: readonly MarkdownReferenceDefinitionScopeFragment[];
  readonly beforeOrder?: readonly string[];
  readonly afterOrder?: readonly string[];
}): {
  readonly helperVersion: typeof MARKDOWN_REFERENCE_DEFINITION_SCOPE_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly complete: boolean;
  readonly retargets: readonly MarkdownReferenceDefinitionScopeRetarget[];
} {
  if (!record(input) || !Array.isArray(input.fragments) || input.fragments.length > LIMIT)
    return invalid();
  const fragments = new Map<string, MarkdownReferenceDefinitionScopeFragment>();
  let total = 0;
  const occurrenceIds = new Set<string>();
  for (const raw of input.fragments) {
    if (
      !record(raw) ||
      !id(raw.id) ||
      !text(raw.name, TEXT_LIMIT) ||
      !Array.isArray(raw.uses) ||
      !Array.isArray(raw.definitions) ||
      fragments.has(raw.id)
    )
      return invalid();
    total += raw.uses.length + raw.definitions.length;
    if (total > LIMIT) return invalid();
    for (const use of raw.uses) {
      if (
        !record(use) ||
        use.fragmentId !== raw.id ||
        !id(use.occurrenceId) ||
        occurrenceIds.has(use.occurrenceId) ||
        !path(use.documentPath) ||
        !Number.isSafeInteger(use.line) ||
        (use.line as number) < 1 ||
        !text(use.label)
      )
        return invalid();
      occurrenceIds.add(use.occurrenceId);
    }
    for (const definition of raw.definitions) {
      if (
        !record(definition) ||
        definition.fragmentId !== raw.id ||
        !path(definition.documentPath) ||
        !Number.isSafeInteger(definition.line) ||
        (definition.line as number) < 1 ||
        !text(definition.label) ||
        !text(definition.destination, TEXT_LIMIT, true)
      )
        return invalid();
    }
    fragments.set(raw.id, raw as unknown as MarkdownReferenceDefinitionScopeFragment);
  }
  const validateOrder = (order: unknown): order is readonly string[] | undefined => {
    if (order === undefined) return true;
    if (!Array.isArray(order) || order.length > LIMIT) return invalid();
    const seen = new Set<string>();
    for (const fragmentId of order) {
      if (!id(fragmentId) || seen.has(fragmentId) || !fragments.has(fragmentId)) return invalid();
      seen.add(fragmentId);
    }
    return true;
  };
  validateOrder(input.beforeOrder);
  validateOrder(input.afterOrder);
  const complete =
    input.beforeOrder?.length === fragments.size && input.afterOrder?.length === fragments.size;
  if (!complete)
    return {
      helperVersion: MARKDOWN_REFERENCE_DEFINITION_SCOPE_VERSION,
      evidenceLevel: 'static_tool',
      complete: false,
      retargets: [],
    };

  const resolve = (order: readonly string[]) => {
    const definitions = new Map<string, MarkdownReferenceDefinitionScopeDefinition>();
    order.forEach((fragmentId) => {
      const fragment = fragments.get(fragmentId)!;
      const sorted = [...fragment.definitions].sort(
        (a, b) =>
          a.line - b.line ||
          (a.documentPath < b.documentPath
            ? -1
            : a.documentPath > b.documentPath
              ? 1
              : a.label < b.label
                ? -1
                : a.label > b.label
                  ? 1
                  : 0),
      );
      for (const definition of sorted) {
        const k = key(definition.documentPath, definition.label);
        if (!definitions.has(k)) definitions.set(k, definition);
      }
    });
    const uses = new Map<string, MarkdownReferenceDefinitionScopeUse>();
    for (const fragment of fragments.values())
      for (const use of fragment.uses) uses.set(use.occurrenceId, use);
    return { definitions, uses };
  };
  const before = resolve(input.beforeOrder!);
  const after = resolve(input.afterOrder!);
  const retargets: MarkdownReferenceDefinitionScopeRetarget[] = [];
  for (const [occurrenceId, beforeUse] of before.uses) {
    const afterUse = after.uses.get(occurrenceId);
    if (
      !afterUse ||
      beforeUse.documentPath !== afterUse.documentPath ||
      beforeUse.label !== afterUse.label
    )
      continue;
    const k = key(beforeUse.documentPath, beforeUse.label);
    const beforeDefinition = before.definitions.get(k);
    const afterDefinition = after.definitions.get(k);
    if (
      !beforeDefinition ||
      !afterDefinition ||
      beforeDefinition.destination === afterDefinition.destination
    )
      continue;
    retargets.push({
      use: beforeUse,
      beforeDefinition: {
        fragmentId: beforeDefinition.fragmentId,
        documentPath: beforeDefinition.documentPath,
        line: beforeDefinition.line,
        destination: beforeDefinition.destination,
      },
      afterDefinition: {
        fragmentId: afterDefinition.fragmentId,
        documentPath: afterDefinition.documentPath,
        line: afterDefinition.line,
        destination: afterDefinition.destination,
      },
      evidenceLevel: 'static_tool',
    });
  }
  retargets.sort((a, b) =>
    a.use.occurrenceId < b.use.occurrenceId ? -1 : a.use.occurrenceId > b.use.occurrenceId ? 1 : 0,
  );
  return {
    helperVersion: MARKDOWN_REFERENCE_DEFINITION_SCOPE_VERSION,
    evidenceLevel: 'static_tool',
    complete: true,
    retargets,
  };
}
