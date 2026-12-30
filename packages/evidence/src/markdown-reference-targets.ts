import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
  type MarkdownReferenceUse,
} from './markdown-reference-resolution.js';
import {
  validateInternalDocLinks,
  type DocFile,
  type DocLinkDiagnosticCode,
} from './internal-doc-links.js';

/** Connects normalized reference definitions to the existing offline link validator. */
export const MARKDOWN_REFERENCE_TARGETS_VERSION = '1.0.0';

export interface MarkdownReferenceTargetDefinition extends MarkdownReferenceDefinition {
  /** Destination already decoded by the caller's Markdown extractor. */
  readonly destination: string;
}

export type MarkdownReferenceTargetDiagnosticCode =
  'missing-definition' | 'ambiguous-definition' | 'incomplete-inventory' | DocLinkDiagnosticCode;

type ReferenceDiagnostic = {
  readonly code: 'missing-definition' | 'ambiguous-definition' | 'incomplete-inventory';
  readonly documentPath: string;
  readonly line: number;
};
type TargetDiagnostic = {
  readonly code: DocLinkDiagnosticCode;
  readonly documentPath: string;
  readonly line: number;
  readonly definitionDocumentPath: string;
  readonly definitionLine: number;
};

export function validateMarkdownReferenceTargets(input: {
  readonly complete: boolean;
  readonly uses: readonly MarkdownReferenceUse[];
  readonly definitions: readonly MarkdownReferenceTargetDefinition[];
  readonly files: readonly DocFile[];
}): {
  readonly validatorVersion: typeof MARKDOWN_REFERENCE_TARGETS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly (ReferenceDiagnostic | TargetDiagnostic)[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (!input || !Array.isArray(input.definitions)) invalid();
  for (const definition of input.definitions) {
    if (
      !definition ||
      typeof definition !== 'object' ||
      typeof definition.destination !== 'string' ||
      definition.destination.length > 2048 ||
      [...definition.destination].some((character) => {
        const code = character.charCodeAt(0);
        return code < 32 || code === 127;
      })
    )
      invalid();
  }

  const resolution = resolveMarkdownReferences(input);
  const definitionCounts = new Map<string, number>();
  const definitionByKey = new Map<string, MarkdownReferenceTargetDefinition>();
  for (const definition of input.definitions) {
    const key = `${definition.documentPath}\0${definition.label}`;
    definitionCounts.set(key, (definitionCounts.get(key) ?? 0) + 1);
    definitionByKey.set(key, definition);
  }

  const diagnosticsByUse = new Map<number, ReferenceDiagnostic | TargetDiagnostic>();
  const links: { sourcePath: string; line: number; destination: string }[] = [];
  const origins: { useIndex: number; definition: MarkdownReferenceTargetDefinition }[] = [];
  for (const [useIndex, use] of input.uses.entries()) {
    const key = `${use.documentPath}\0${use.label}`;
    const count = definitionCounts.get(key) ?? 0;
    if (count > 1) {
      diagnosticsByUse.set(useIndex, {
        code: 'ambiguous-definition',
        documentPath: use.documentPath,
        line: use.line,
      });
      continue;
    }
    if (count === 0) {
      diagnosticsByUse.set(useIndex, {
        code: input.complete ? 'missing-definition' : 'incomplete-inventory',
        documentPath: use.documentPath,
        line: use.line,
      });
      continue;
    }
    if (input.complete) {
      const definition = definitionByKey.get(key)!;
      links.push({
        sourcePath: use.documentPath,
        line: use.line,
        destination: definition.destination,
      });
      origins.push({ useIndex, definition });
    }
  }
  const targets = validateInternalDocLinks({ files: input.files, links });
  for (const diagnostic of targets.diagnostics) {
    const origin = origins[diagnostic.linkIndex];
    if (!origin) continue;
    diagnosticsByUse.set(origin.useIndex, {
      code: diagnostic.code,
      documentPath: input.uses[origin.useIndex]!.documentPath,
      line: input.uses[origin.useIndex]!.line,
      definitionDocumentPath: origin.definition.documentPath,
      definitionLine: origin.definition.line,
    });
  }

  const diagnostics = [...diagnosticsByUse.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, diagnostic]) => diagnostic);
  return {
    validatorVersion: MARKDOWN_REFERENCE_TARGETS_VERSION,
    evidenceLevel: resolution.evidenceLevel,
    diagnostics,
  };
}
