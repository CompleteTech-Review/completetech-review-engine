import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
  type MarkdownReferenceUse,
} from './markdown-reference-resolution.js';

/** Compares normalized Markdown reference evidence without extracting Markdown. */
export const DOC_DUPLICATE_REFERENCE_LABELS_VERSION = '1.0.0';

export interface DocReferenceRevision {
  readonly complete: boolean;
  readonly uses: readonly MarkdownReferenceUse[];
  readonly definitions: readonly MarkdownReferenceDefinition[];
}

export interface DocDuplicateReferenceLabelDiagnostic {
  readonly documentPath: string;
  readonly label: string;
  readonly definitionLines: readonly number[];
  readonly uses: readonly { readonly line: number }[];
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** Reports retained uses that move from uniquely resolved in complete base evidence to ambiguous. */
export function findNewlyAmbiguousMarkdownReferences(input: {
  readonly base: DocReferenceRevision;
  readonly head: DocReferenceRevision;
}): {
  readonly validatorVersion: typeof DOC_DUPLICATE_REFERENCE_LABELS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DocDuplicateReferenceLabelDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const { base, head } = input;
  resolveMarkdownReferences(base);
  resolveMarkdownReferences(head);

  const useKey = (use: MarkdownReferenceUse) => `${use.documentPath}\0${use.line}\0${use.label}`;
  const baseUses = new Set(base.uses.map(useKey));
  const retained = head.uses.filter((use) => baseUses.has(useKey(use)));
  // A partial base cannot establish that a single observed definition was truly unique.
  if (!base.complete) {
    return {
      validatorVersion: DOC_DUPLICATE_REFERENCE_LABELS_VERSION,
      evidenceLevel: 'static_tool',
      diagnostics: [],
    };
  }

  const newAmbiguousUses = retained.filter((use) => {
    const baseResult = resolveMarkdownReferences({
      complete: true,
      uses: [use],
      definitions: base.definitions,
    });
    const headResult = resolveMarkdownReferences({
      complete: head.complete,
      uses: [use],
      definitions: head.definitions,
    });
    return (
      baseResult.diagnostics.length === 0 &&
      headResult.diagnostics.some((diagnostic) => diagnostic.code === 'ambiguous-definition')
    );
  });
  const byDocumentLabel = new Map<
    string,
    { documentPath: string; label: string; uses: Set<number> }
  >();
  for (const use of newAmbiguousUses) {
    const key = `${use.documentPath}\0${use.label}`;
    let group = byDocumentLabel.get(key);
    if (!group) {
      group = { documentPath: use.documentPath, label: use.label, uses: new Set() };
      byDocumentLabel.set(key, group);
    }
    group.uses.add(use.line);
  }

  const definitionsByKey = new Map<string, Set<number>>();
  for (const definition of head.definitions) {
    const key = `${definition.documentPath}\0${definition.label}`;
    let lines = definitionsByKey.get(key);
    if (!lines) {
      lines = new Set();
      definitionsByKey.set(key, lines);
    }
    lines.add(definition.line);
  }
  const diagnostics = [...byDocumentLabel.values()].map((group) => ({
    documentPath: group.documentPath,
    label: group.label,
    definitionLines: [
      ...(definitionsByKey.get(`${group.documentPath}\0${group.label}`) ?? []),
    ].sort((a, b) => a - b),
    uses: [...group.uses].sort((a, b) => a - b).map((line) => ({ line })),
  }));
  diagnostics.sort(
    (a, b) => compareText(a.documentPath, b.documentPath) || compareText(a.label, b.label),
  );
  return {
    validatorVersion: DOC_DUPLICATE_REFERENCE_LABELS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
