/** Finds definitions whose final supplied use disappeared between complete inventories. */
export const MARKDOWN_UNUSED_REFERENCE_TARGETS_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;

export interface MarkdownReferenceUseInventory {
  readonly label: string;
  readonly line: number;
}

export interface MarkdownReferenceDocumentInventory {
  readonly documentPath: string;
  /** True only when definitions and both use kinds were fully extracted for this document. */
  readonly complete: boolean;
  readonly definitions: readonly MarkdownReferenceUseInventory[];
  /** Link references, including full, collapsed, and shortcut forms after renderer normalization. */
  readonly linkUses?: readonly MarkdownReferenceUseInventory[];
  /** Image references after the same renderer normalization as linkUses. */
  readonly imageUses?: readonly MarkdownReferenceUseInventory[];
}

export interface MarkdownDocumentRenameMapping {
  readonly from: string;
  readonly to: string;
}

type Diagnostic = {
  readonly code: 'lost-final-use';
  readonly documentPath: string;
  readonly line: number;
};

function validPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    ![...value].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function validEntry(value: unknown): value is MarkdownReferenceUseInventory {
  if (!value || typeof value !== 'object') return false;
  const entry = value as Partial<MarkdownReferenceUseInventory>;
  return (
    typeof entry.label === 'string' &&
    entry.label.length > 0 &&
    entry.label.length <= TEXT_LIMIT &&
    ![...entry.label].some(
      (character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127,
    ) &&
    Number.isSafeInteger(entry.line) &&
    (entry.line ?? 0) >= 1
  );
}

function validateInventories(
  value: unknown,
): value is readonly MarkdownReferenceDocumentInventory[] {
  if (!Array.isArray(value) || value.length > LIMIT) return false;
  const paths = new Set<string>();
  let entryCount = 0;
  for (const document of value) {
    if (
      !document ||
      typeof document !== 'object' ||
      !validPath(document.documentPath) ||
      paths.has(document.documentPath) ||
      typeof document.complete !== 'boolean' ||
      !Array.isArray(document.definitions) ||
      (document.linkUses !== undefined && !Array.isArray(document.linkUses)) ||
      (document.imageUses !== undefined && !Array.isArray(document.imageUses))
    )
      return false;
    paths.add(document.documentPath);
    const linkUses = document.linkUses ?? [];
    const imageUses = document.imageUses ?? [];
    entryCount += document.definitions.length + linkUses.length + imageUses.length;
    if (entryCount > LIMIT) return false;
    for (const entries of [document.definitions, linkUses, imageUses]) {
      for (const entry of entries) if (!validEntry(entry)) return false;
    }
  }
  return true;
}

/** Caller establishes extraction completeness, source authorization, and provenance. */
export function findMarkdownUnusedReferenceTargets(input: {
  readonly base: readonly MarkdownReferenceDocumentInventory[];
  readonly head: readonly MarkdownReferenceDocumentInventory[];
  readonly renameMappings?: readonly MarkdownDocumentRenameMapping[];
}): {
  readonly validatorVersion: typeof MARKDOWN_UNUSED_REFERENCE_TARGETS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly Diagnostic[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (!input || !validateInventories(input.base) || !validateInventories(input.head)) invalid();
  const mappings = input.renameMappings ?? [];
  if (!Array.isArray(mappings) || mappings.length > LIMIT) invalid();
  const renamed = new Map<string, string>();
  const targets = new Set<string>();
  for (const mapping of mappings) {
    if (
      !mapping ||
      typeof mapping !== 'object' ||
      !validPath(mapping.from) ||
      !validPath(mapping.to) ||
      renamed.has(mapping.from) ||
      targets.has(mapping.to)
    )
      invalid();
    renamed.set(mapping.from, mapping.to);
    targets.add(mapping.to);
  }

  const headByPath = new Map(input.head.map((document) => [document.documentPath, document]));
  const basePaths = new Set(input.base.map((document) => document.documentPath));
  for (const mapping of mappings) {
    if (!basePaths.has(mapping.from) || !headByPath.has(mapping.to)) invalid();
  }
  const matchedHeadPaths = new Set<string>();
  for (const document of input.base) {
    const path = renamed.get(document.documentPath) ?? document.documentPath;
    if (headByPath.has(path) && matchedHeadPaths.has(path)) invalid();
    if (headByPath.has(path)) matchedHeadPaths.add(path);
  }
  const diagnostics: Diagnostic[] = [];
  for (const baseDocument of input.base) {
    const headPath = renamed.get(baseDocument.documentPath) ?? baseDocument.documentPath;
    const headDocument = headByPath.get(headPath);
    if (!baseDocument.complete || !headDocument?.complete) continue;
    const baseCounts = new Map<string, { definitions: number; uses: number }>();
    const headCounts = new Map<string, { definitions: number; uses: number }>();
    const count = (
      document: MarkdownReferenceDocumentInventory,
      into: Map<string, { definitions: number; uses: number }>,
    ) => {
      for (const definition of document.definitions) {
        const current = into.get(definition.label) ?? { definitions: 0, uses: 0 };
        current.definitions++;
        into.set(definition.label, current);
      }
      for (const use of [...(document.linkUses ?? []), ...(document.imageUses ?? [])]) {
        const current = into.get(use.label) ?? { definitions: 0, uses: 0 };
        current.uses++;
        into.set(use.label, current);
      }
    };
    count(baseDocument, baseCounts);
    count(headDocument, headCounts);
    for (const definition of headDocument.definitions) {
      const before = baseCounts.get(definition.label);
      const after = headCounts.get(definition.label);
      if (
        before?.definitions === 1 &&
        before.uses > 0 &&
        after?.definitions === 1 &&
        after.uses === 0
      ) {
        diagnostics.push({ code: 'lost-final-use', documentPath: headPath, line: definition.line });
      }
    }
  }
  return {
    validatorVersion: MARKDOWN_UNUSED_REFERENCE_TARGETS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
