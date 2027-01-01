import {
  resolveMarkdownReferences,
  type MarkdownReferenceDefinition,
  type MarkdownReferenceUse,
} from './markdown-reference-resolution.js';
import {
  resolveMarkdownRedirectChains,
  type MarkdownRedirect,
  type MarkdownRouteTarget,
  type MarkdownRedirectDiagnosticCode,
} from './markdown-redirect-chains.js';
import type { DocFile } from './internal-doc-links.js';

/** Validates reference destinations from their published document routes. */
export const MARKDOWN_REFERENCE_ROUTE_VALIDATION_VERSION = '1.0.0';

export interface MarkdownReferenceRouteDefinition extends MarkdownReferenceDefinition {
  /** Destination after Markdown syntax and entity decoding; percent escapes remain encoded. */
  readonly destination: string;
}

type ReferenceDiagnostic = {
  readonly code: 'missing-definition' | 'ambiguous-definition' | 'incomplete-inventory';
  readonly documentPath: string;
  readonly line: number;
};
type TargetDiagnostic = {
  readonly code: MarkdownRedirectDiagnosticCode;
  readonly documentPath: string;
  readonly line: number;
  readonly definitionDocumentPath: string;
  readonly definitionLine: number;
};

export function resolveMarkdownReferenceRouteValidation(input: {
  readonly complete: boolean;
  readonly uses: readonly MarkdownReferenceUse[];
  readonly definitions: readonly MarkdownReferenceRouteDefinition[];
  readonly files: readonly DocFile[];
  readonly routes: readonly MarkdownRouteTarget[];
  readonly redirects: readonly MarkdownRedirect[];
}): {
  readonly validatorVersion: typeof MARKDOWN_REFERENCE_ROUTE_VALIDATION_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly (ReferenceDiagnostic | TargetDiagnostic)[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (!input || !Array.isArray(input.definitions) || !Array.isArray(input.routes)) invalid();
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
  resolveMarkdownRedirectChains({
    complete: input.complete,
    files: input.files,
    routes: input.routes,
    redirects: input.redirects,
    links: [],
  });
  const routesByFile = new Map<string, string[]>();
  for (const route of input.routes) {
    if (!route || typeof route !== 'object' || typeof route.filePath !== 'string') invalid();
    const found = routesByFile.get(route.filePath) ?? [];
    found.push(route.route);
    routesByFile.set(route.filePath, found);
  }

  const definitionCounts = new Map<string, number>();
  const definitionByKey = new Map<string, MarkdownReferenceRouteDefinition>();
  for (const definition of input.definitions) {
    const key = `${definition.documentPath}\0${definition.label}`;
    definitionCounts.set(key, (definitionCounts.get(key) ?? 0) + 1);
    definitionByKey.set(key, definition);
  }

  const referenceDiagnostics = new Map<number, ReferenceDiagnostic>();
  const links: {
    sourcePath: string;
    sourceRoute: string;
    line: number;
    destination: string;
  }[] = [];
  const origins: { useIndex: number; definition: MarkdownReferenceRouteDefinition }[] = [];
  for (const [useIndex, use] of input.uses.entries()) {
    const key = `${use.documentPath}\0${use.label}`;
    const count = definitionCounts.get(key) ?? 0;
    if (count > 1) {
      referenceDiagnostics.set(useIndex, {
        code: 'ambiguous-definition',
        documentPath: use.documentPath,
        line: use.line,
      });
      continue;
    }
    if (count === 0) {
      referenceDiagnostics.set(useIndex, {
        code: input.complete ? 'missing-definition' : 'incomplete-inventory',
        documentPath: use.documentPath,
        line: use.line,
      });
      continue;
    }
    const definition = definitionByKey.get(key)!;
    const sourceRoutes = routesByFile.get(definition.documentPath) ?? [];
    if (sourceRoutes.length !== 1) invalid();
    links.push({
      sourcePath: use.documentPath,
      sourceRoute: sourceRoutes[0]!,
      line: use.line,
      destination: definition.destination,
    });
    origins.push({ useIndex, definition });
  }

  const targetDiagnostics: (TargetDiagnostic & { readonly useIndex: number })[] = [];
  for (const [linkIndex, link] of links.entries()) {
    const result = resolveMarkdownRedirectChains({
      complete: input.complete,
      files: input.files,
      routes: input.routes,
      redirects: input.redirects,
      links: [link],
    });
    const origin = origins[linkIndex]!;
    for (const diagnostic of result.diagnostics) {
      targetDiagnostics.push({
        code: diagnostic.code,
        documentPath: diagnostic.sourcePath,
        line: diagnostic.line,
        definitionDocumentPath: origin.definition.documentPath,
        definitionLine: origin.definition.line,
        useIndex: origin.useIndex,
      });
    }
  }

  const diagnostics = [
    ...Array.from(referenceDiagnostics, ([index, diagnostic]) => ({ index, diagnostic })),
    ...targetDiagnostics.map(({ useIndex, ...diagnostic }) => ({ index: useIndex, diagnostic })),
  ]
    .sort((left, right) => left.index - right.index)
    .map(({ diagnostic }) => diagnostic);
  return {
    validatorVersion: MARKDOWN_REFERENCE_ROUTE_VALIDATION_VERSION,
    evidenceLevel: resolution.evidenceLevel,
    diagnostics,
  };
}
