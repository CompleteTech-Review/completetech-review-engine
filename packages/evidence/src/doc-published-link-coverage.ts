import {
  validateInternalDocLinks,
  type DocFile,
  type DocLink,
  type DocLinkDiagnosticCode,
} from './internal-doc-links.js';

/** Static comparison of complete source and publication documentation inventories. */
export const DOC_PUBLISHED_LINK_COVERAGE_VERSION = '1.0.0';
const LIMIT = 1000;

export interface DocPublishedPathMapping {
  readonly sourcePath: string;
  readonly publishedPath: string;
}

export interface DocPublishedLinkCoverageDiagnostic {
  readonly code:
    | 'excluded-file'
    | 'missing-published-anchor'
    | 'unknown-anchor-coverage'
    | 'already-broken-source-link'
    | 'remapped-path';
  readonly sourcePath: string;
  readonly line: number;
}

function invalid(): never {
  throw new Error('invalid normalized input');
}

function normalizeScope(paths: readonly string[]): Set<string> {
  if (!Array.isArray(paths) || paths.length > LIMIT) invalid();
  const normalized = new Set<string>();
  for (const path of paths) {
    if (typeof path !== 'string' || normalized.has(path)) invalid();
    normalized.add(path);
  }
  return normalized;
}

function targetPath(link: DocLink): string | undefined {
  const hash = link.destination.indexOf('#');
  const beforeHash = hash < 0 ? link.destination : link.destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  try {
    const path = decodeURIComponent(rawPath);
    const parts = link.sourcePath.split('/');
    if (path) {
      parts.pop();
      for (const part of path.split('/')) {
        if (part === '..') parts.pop();
        else if (part && part !== '.') parts.push(part);
      }
    }
    return parts.join('/');
  } catch {
    return undefined;
  }
}

/**
 * Compares complete caller-supplied source and published inventories. The
 * publication scope names retained source pages whose paths are unchanged.
 */
export function validatePublishedInternalDocLinks(input: {
  readonly sourceFiles: readonly DocFile[];
  readonly links: readonly DocLink[];
  readonly publication: {
    readonly complete: true;
    readonly files: readonly DocFile[];
    readonly retainedPages: readonly string[];
    readonly remappedPaths?: readonly DocPublishedPathMapping[];
  };
}): {
  readonly validatorVersion: typeof DOC_PUBLISHED_LINK_COVERAGE_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DocPublishedLinkCoverageDiagnostic[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    !input.publication ||
    input.publication.complete !== true
  )
    invalid();
  const retained = normalizeScope(input.publication.retainedPages);
  const remapped = new Map<string, string>();
  const mappings = input.publication.remappedPaths ?? [];
  const remappedTargets = new Set<string>();
  if (!Array.isArray(mappings) || mappings.length > LIMIT) invalid();
  for (const mapping of mappings) {
    if (
      !mapping ||
      typeof mapping !== 'object' ||
      typeof mapping.sourcePath !== 'string' ||
      typeof mapping.publishedPath !== 'string' ||
      mapping.sourcePath === mapping.publishedPath ||
      remapped.has(mapping.sourcePath) ||
      remappedTargets.has(mapping.publishedPath)
    )
      invalid();
    remapped.set(mapping.sourcePath, mapping.publishedPath);
    remappedTargets.add(mapping.publishedPath);
  }
  const source = validateInternalDocLinks({ files: input.sourceFiles, links: input.links });
  validateInternalDocLinks({ files: input.publication.files, links: [] });
  const sourcePaths = new Set(input.sourceFiles.map((file) => file.path));
  const publishedPaths = new Set(input.publication.files.map((file) => file.path));
  for (const path of retained) {
    if (!sourcePaths.has(path) || !publishedPaths.has(path)) invalid();
  }
  for (const [sourcePath, publishedPath] of remapped) {
    if (
      !sourcePaths.has(sourcePath) ||
      !publishedPaths.has(publishedPath) ||
      retained.has(sourcePath)
    )
      invalid();
  }
  const sourceCodes = new Map(
    source.diagnostics.map((diagnostic) => [diagnostic.linkIndex, diagnostic.code]),
  );
  const diagnostics: DocPublishedLinkCoverageDiagnostic[] = [];
  const remappedPublished = new Set(remapped.values());
  for (const [linkIndex, link] of input.links.entries()) {
    if (!retained.has(link.sourcePath)) continue;
    const sourceCode = sourceCodes.get(linkIndex);
    if (sourceCode) {
      diagnostics.push({
        code:
          sourceCode === 'unknown-anchors'
            ? 'unknown-anchor-coverage'
            : 'already-broken-source-link',
        sourcePath: link.sourcePath,
        line: link.line,
      });
      continue;
    }
    const target = targetPath(link);
    if (target && remapped.has(target)) {
      diagnostics.push({ code: 'remapped-path', sourcePath: link.sourcePath, line: link.line });
      continue;
    }
    const published = validateInternalDocLinks({
      files: input.publication.files,
      links: [link],
    }).diagnostics[0]?.code as DocLinkDiagnosticCode | undefined;
    if (published === 'missing-file') {
      diagnostics.push({
        code: target && remappedPublished.has(target) ? 'remapped-path' : 'excluded-file',
        sourcePath: link.sourcePath,
        line: link.line,
      });
    } else if (published === 'missing-anchor') {
      diagnostics.push({
        code: 'missing-published-anchor',
        sourcePath: link.sourcePath,
        line: link.line,
      });
    } else if (published === 'unknown-anchors') {
      diagnostics.push({
        code: 'unknown-anchor-coverage',
        sourcePath: link.sourcePath,
        line: link.line,
      });
    }
  }
  return {
    validatorVersion: DOC_PUBLISHED_LINK_COVERAGE_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics: diagnostics.slice(0, LIMIT),
  };
}
