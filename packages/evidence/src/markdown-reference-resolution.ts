/** Resolves caller-extracted, renderer-normalized Markdown reference labels. */
export const MARKDOWN_REFERENCE_RESOLUTION_VERSION = '1.0.0';
const LIMIT = 1000;
const TEXT_LIMIT = 2048;
const PATH_LIMIT = 512;

export interface MarkdownReferenceUse {
  readonly documentPath: string;
  readonly line: number;
  /** Label already normalized by the caller's Markdown renderer. */
  readonly label: string;
}
export interface MarkdownReferenceDefinition {
  readonly documentPath: string;
  readonly line: number;
  /** Label already normalized by the caller's Markdown renderer. */
  readonly label: string;
}
export type MarkdownReferenceDiagnosticCode =
  'missing-definition' | 'ambiguous-definition' | 'incomplete-inventory';

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}
function documentPath(value: unknown): value is string {
  return (
    text(value) &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function validRecord(value: unknown): value is MarkdownReferenceUse {
  if (!value || typeof value !== 'object') return false;
  const record = value as Partial<MarkdownReferenceUse>;
  return (
    documentPath(record.documentPath) &&
    Number.isSafeInteger(record.line) &&
    (record.line ?? 0) >= 1 &&
    text(record.label)
  );
}

/** Provenance, extraction completeness and authorization must be established by the caller. */
export function resolveMarkdownReferences(input: {
  readonly complete: boolean;
  readonly uses: readonly MarkdownReferenceUse[];
  readonly definitions: readonly MarkdownReferenceDefinition[];
}): {
  readonly validatorVersion: typeof MARKDOWN_REFERENCE_RESOLUTION_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly {
    readonly code: MarkdownReferenceDiagnosticCode;
    readonly documentPath: string;
    readonly line: number;
  }[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (
    !input ||
    typeof input.complete !== 'boolean' ||
    !Array.isArray(input.uses) ||
    !Array.isArray(input.definitions) ||
    input.uses.length > LIMIT ||
    input.definitions.length > LIMIT
  )
    invalid();
  for (const use of input.uses) if (!validRecord(use)) invalid();
  for (const definition of input.definitions) if (!validRecord(definition)) invalid();

  const byDocument = new Map<string, Map<string, number>>();
  for (const definition of input.definitions) {
    let labels = byDocument.get(definition.documentPath);
    if (!labels) {
      labels = new Map();
      byDocument.set(definition.documentPath, labels);
    }
    labels.set(definition.label, (labels.get(definition.label) ?? 0) + 1);
  }
  const diagnostics: {
    code: MarkdownReferenceDiagnosticCode;
    documentPath: string;
    line: number;
  }[] = [];
  for (const use of input.uses) {
    const count = byDocument.get(use.documentPath)?.get(use.label) ?? 0;
    if (count > 1) {
      diagnostics.push({
        code: 'ambiguous-definition',
        documentPath: use.documentPath,
        line: use.line,
      });
    } else if (count === 0) {
      diagnostics.push({
        code: input.complete ? 'missing-definition' : 'incomplete-inventory',
        documentPath: use.documentPath,
        line: use.line,
      });
    }
  }
  return {
    validatorVersion: MARKDOWN_REFERENCE_RESOLUTION_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
