import {
  validateInternalDocLinks,
  type DocFile,
  type DocLink,
  type DocLinkDiagnosticCode,
} from './internal-doc-links.js';

/** Offline check distinguishing ASCII case-only path mismatches from absent files. */
export const DOC_LINK_CASE_MISMATCHES_VERSION = '1.0.0';

export type DocLinkCaseDiagnosticCode =
  'case-mismatch' | 'ambiguous-case-match' | DocLinkDiagnosticCode;

export type DocLinkFragmentStatus = 'valid' | 'missing-anchor' | 'unknown-anchors';

export interface DocLinkCaseDiagnostic {
  readonly code: DocLinkCaseDiagnosticCode;
  readonly linkIndex: number;
  readonly sourcePath: string;
  readonly line: number;
  readonly resolvedPath?: string;
  readonly suggestedPath?: string;
  readonly fragment?: string;
  readonly fragmentStatus?: DocLinkFragmentStatus;
}

function foldAscii(value: string): string {
  return value.replace(/[A-Z]/g, (character) => String.fromCharCode(character.charCodeAt(0) + 32));
}

function resolveMissingTarget(
  sourcePath: string,
  destination: string,
): { resolvedPath: string; fragment: string } {
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  const rawFragment = hash < 0 ? '' : destination.slice(hash + 1);
  const path = decodeURIComponent(rawPath);
  const fragment = decodeURIComponent(rawFragment);
  const parts = sourcePath.split('/');
  if (path) {
    const pathParts = path.split('/');
    parts.pop();
    for (const part of pathParts) {
      if (part === '..') parts.pop();
      else if (part !== '' && part !== '.') parts.push(part);
    }
  }
  return { resolvedPath: parts.join('/'), fragment };
}

/**
 * Reuses `validateInternalDocLinks` and inspects only `missing-file` results
 * against the complete caller-supplied inventory. Provenance and authorization
 * must be established separately by the caller.
 */
export function findDocLinkCaseMismatches(input: {
  readonly files: readonly DocFile[];
  readonly links: readonly DocLink[];
}): {
  readonly validatorVersion: typeof DOC_LINK_CASE_MISMATCHES_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DocLinkCaseDiagnostic[];
} {
  const base = validateInternalDocLinks(input);
  const anchorsByPath = new Map<string, Set<string> | undefined>();
  const pathsByFolded = new Map<string, string[]>();
  for (const file of input.files) {
    anchorsByPath.set(file.path, file.anchors === undefined ? undefined : new Set(file.anchors));
    const folded = foldAscii(file.path);
    const bucket = pathsByFolded.get(folded);
    if (bucket) bucket.push(file.path);
    else pathsByFolded.set(folded, [file.path]);
  }

  const diagnostics: DocLinkCaseDiagnostic[] = [];
  for (const diagnostic of base.diagnostics) {
    const link = input.links[diagnostic.linkIndex];
    if (!link) throw new Error('invalid normalized input');
    if (diagnostic.code !== 'missing-file') {
      diagnostics.push({
        code: diagnostic.code,
        linkIndex: diagnostic.linkIndex,
        sourcePath: link.sourcePath,
        line: link.line,
      });
      continue;
    }

    const { resolvedPath, fragment } = resolveMissingTarget(link.sourcePath, link.destination);
    const candidates = pathsByFolded.get(foldAscii(resolvedPath)) ?? [];
    if (candidates.length === 0) {
      diagnostics.push({
        code: 'missing-file',
        linkIndex: diagnostic.linkIndex,
        sourcePath: link.sourcePath,
        line: link.line,
        resolvedPath,
        ...(fragment ? { fragment } : {}),
      });
      continue;
    }
    if (candidates.length > 1) {
      diagnostics.push({
        code: 'ambiguous-case-match',
        linkIndex: diagnostic.linkIndex,
        sourcePath: link.sourcePath,
        line: link.line,
        resolvedPath,
        ...(fragment ? { fragment } : {}),
      });
      continue;
    }

    const suggestedPath = candidates[0]!;
    let fragmentDetails: { fragment: string; fragmentStatus: DocLinkFragmentStatus } | undefined;
    if (fragment) {
      const anchors = anchorsByPath.get(suggestedPath);
      const fragmentStatus: DocLinkFragmentStatus = !anchors
        ? 'unknown-anchors'
        : anchors.has(fragment)
          ? 'valid'
          : 'missing-anchor';
      fragmentDetails = { fragment, fragmentStatus };
    }
    diagnostics.push({
      code: 'case-mismatch',
      linkIndex: diagnostic.linkIndex,
      sourcePath: link.sourcePath,
      line: link.line,
      resolvedPath,
      suggestedPath,
      ...fragmentDetails,
    });
  }

  return {
    validatorVersion: DOC_LINK_CASE_MISMATCHES_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
