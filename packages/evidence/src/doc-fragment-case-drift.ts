import {
  validateInternalDocLinks,
  type DocFile,
  type DocLink,
  type DocLinkDiagnosticCode,
} from './internal-doc-links.js';

/** Compares caller-extracted renderer inventories without generating or rewriting IDs. */
export const DOC_FRAGMENT_CASE_DRIFT_VERSION = '1.0.0';
const OCCURRENCE_ID_LIMIT = 256;

export interface DocFragmentCaseDriftLink extends DocLink {
  readonly occurrenceId: string;
}

export interface DocFragmentCaseDriftSnapshot {
  readonly files: readonly DocFile[];
  readonly links: readonly DocFragmentCaseDriftLink[];
}

interface ResolvedLink {
  readonly targetPath: string;
  readonly fragment: string;
}

type DriftDiagnostic =
  | {
      readonly status: 'suggested-match';
      readonly occurrenceId: string;
      readonly sourcePath: string;
      readonly line: number;
      readonly targetPath: string;
      readonly requestedFragment: string;
      readonly candidateId: string;
    }
  | {
      readonly status: 'ambiguous';
      readonly occurrenceId: string;
      readonly sourcePath: string;
      readonly line: number;
      readonly targetPath: string;
      readonly requestedFragment: string;
      readonly candidateIds: readonly string[];
    }
  | {
      readonly status: 'inconclusive';
      readonly occurrenceId: string;
      readonly sourcePath: string;
      readonly line: number;
      readonly targetPath: string;
      readonly requestedFragment: string;
    };

function validOccurrenceId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= OCCURRENCE_ID_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function asciiFold(value: string): string {
  return value.replace(/[A-Z]/g, (character) => character.toLowerCase());
}

function resolveInternalLink(link: DocLink): ResolvedLink | undefined {
  const destination = link.destination;
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  if (hash < 0) return undefined;
  const beforeHash = destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  const rawPath = query < 0 ? beforeHash : beforeHash.slice(0, query);
  let path: string;
  let fragment: string;
  try {
    path = decodeURIComponent(rawPath);
    fragment = decodeURIComponent(destination.slice(hash + 1));
  } catch {
    return undefined;
  }
  if (path.startsWith('/') || path.includes('\\')) return undefined;
  const parts = link.sourcePath.split('/');
  if (path) {
    const pathParts = path.split('/');
    if (
      pathParts[pathParts.length - 1] === '' ||
      pathParts[pathParts.length - 1] === '.' ||
      pathParts[pathParts.length - 1] === '..'
    )
      return undefined;
    parts.pop();
    for (const part of pathParts) {
      if (part === '..') {
        if (!parts.length) return undefined;
        parts.pop();
      } else if (part !== '' && part !== '.') parts.push(part);
    }
  }
  const targetPath = parts.join('/');
  if (!targetPath || targetPath.length > 512) return undefined;
  return { targetPath, fragment };
}

function inspectSnapshot(snapshot: DocFragmentCaseDriftSnapshot): {
  readonly diagnostics: Map<string, DocLinkDiagnosticCode>;
  readonly resolved: Map<string, ResolvedLink>;
  readonly files: Map<string, DocFile>;
} {
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
    throw new Error('invalid normalized input');
  if (!Array.isArray(snapshot.links)) throw new Error('invalid normalized input');
  const seen = new Set<string>();
  const links: DocLink[] = [];
  const ids: string[] = [];
  const resolved = new Map<string, ResolvedLink>();
  for (const link of snapshot.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      Array.isArray(link) ||
      !validOccurrenceId(link.occurrenceId) ||
      seen.has(link.occurrenceId)
    )
      throw new Error('invalid normalized input');
    seen.add(link.occurrenceId);
    const { occurrenceId, ...docLink } = link;
    links.push(docLink);
    ids.push(occurrenceId);
    const target = resolveInternalLink(docLink);
    if (target) resolved.set(occurrenceId, target);
  }
  const validation = validateInternalDocLinks({ files: snapshot.files, links });
  const diagnostics = new Map<string, DocLinkDiagnosticCode>();
  for (const diagnostic of validation.diagnostics) {
    const occurrenceId = ids[diagnostic.linkIndex];
    if (occurrenceId === undefined) throw new Error('invalid normalized input');
    diagnostics.set(occurrenceId, diagnostic.code);
  }
  return {
    diagnostics,
    resolved,
    files: new Map(snapshot.files.map((file) => [file.path, file])),
  };
}

/**
 * Finds case-only changes for links that were valid in base and are broken in
 * head. Inputs are complete caller-extracted renderer anchor inventories; this
 * helper does not fetch documents, infer slugs, or modify link destinations.
 */
export function compareDocFragmentCaseDrift(input: {
  readonly base: DocFragmentCaseDriftSnapshot;
  readonly head: DocFragmentCaseDriftSnapshot;
}): {
  readonly analyzerVersion: typeof DOC_FRAGMENT_CASE_DRIFT_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DriftDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid normalized input');
  const base = inspectSnapshot(input.base);
  const head = inspectSnapshot(input.head);
  const diagnostics: DriftDiagnostic[] = [];
  for (const [occurrenceId, headCode] of head.diagnostics) {
    if (headCode !== 'missing-anchor' && headCode !== 'unknown-anchors') continue;
    const baseLink = input.base.links.find((link) => link.occurrenceId === occurrenceId);
    const headLink = input.head.links.find((link) => link.occurrenceId === occurrenceId);
    const baseTarget = base.resolved.get(occurrenceId);
    const headTarget = head.resolved.get(occurrenceId);
    if (
      !baseLink ||
      !headLink ||
      !baseTarget ||
      !headTarget ||
      base.diagnostics.has(occurrenceId) ||
      baseTarget.targetPath !== headTarget.targetPath ||
      baseTarget.fragment !== headTarget.fragment
    )
      continue;
    const baseFile = base.files.get(baseTarget.targetPath);
    if (!baseFile?.anchors?.includes(baseTarget.fragment)) continue;
    const common = {
      occurrenceId,
      sourcePath: headLink.sourcePath,
      line: headLink.line,
      targetPath: headTarget.targetPath,
      requestedFragment: headTarget.fragment,
    };
    if (headCode === 'unknown-anchors') {
      diagnostics.push({ status: 'inconclusive', ...common });
      continue;
    }
    const headFile = head.files.get(headTarget.targetPath);
    if (!headFile?.anchors) {
      diagnostics.push({ status: 'inconclusive', ...common });
      continue;
    }
    const folded = asciiFold(headTarget.fragment);
    const candidates = [...new Set(headFile.anchors)].filter(
      (anchor) => anchor !== headTarget.fragment && asciiFold(anchor) === folded,
    );
    candidates.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
    if (candidates.length === 1)
      diagnostics.push({ status: 'suggested-match', ...common, candidateId: candidates[0]! });
    else if (candidates.length > 1)
      diagnostics.push({ status: 'ambiguous', ...common, candidateIds: candidates });
  }
  diagnostics.sort((left, right) =>
    left.occurrenceId < right.occurrenceId ? -1 : left.occurrenceId > right.occurrenceId ? 1 : 0,
  );
  return {
    analyzerVersion: DOC_FRAGMENT_CASE_DRIFT_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
