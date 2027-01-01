import { validateInternalDocLinks, type DocFile, type DocLink } from './internal-doc-links.js';

export const DOC_FRAGMENT_TRANSCLUSION_VERSION = '1.0.0';
const LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;

export interface DocFragmentLink {
  readonly line: number;
  readonly destination: string;
}
export interface DocFragment {
  readonly path: string;
  readonly links: readonly DocFragmentLink[];
}
export interface DocFragmentInclusion {
  readonly hostPath: string;
  readonly fragmentPath: string;
  /** Caller-stable identity for this occurrence in the rendered host. */
  readonly siteId: string;
}
export type DocFragmentDiagnosticCode =
  'missing-file' | 'missing-anchor' | 'unknown-anchors' | 'invalid-destination';

function text(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= TEXT_LIMIT &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}
function filePath(value: unknown): value is string {
  return (
    text(value) &&
    value.length > 0 &&
    value.length <= PATH_LIMIT &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

/** Checks explicitly supplied fragment occurrences in their rendered host contexts. */
export function validateDocFragmentTransclusion(input: {
  readonly files: readonly DocFile[];
  readonly hosts: readonly { readonly path: string }[];
  readonly inclusions: readonly DocFragmentInclusion[];
  readonly fragments: readonly DocFragment[];
  readonly hostsComplete: boolean;
}): {
  readonly validatorVersion: typeof DOC_FRAGMENT_TRANSCLUSION_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly coverage: 'complete' | 'incomplete';
  readonly expandedLinkCount: number;
  readonly diagnostics: readonly {
    readonly code: DocFragmentDiagnosticCode;
    readonly linkIndex: number;
    readonly fragmentPath: string;
    readonly line: number;
    readonly hostPath: string;
    readonly siteId: string;
  }[];
} {
  const invalid = () => {
    throw new Error('invalid normalized input');
  };
  if (
    !input ||
    !Array.isArray(input.files) ||
    !Array.isArray(input.hosts) ||
    !Array.isArray(input.inclusions) ||
    !Array.isArray(input.fragments) ||
    typeof input.hostsComplete !== 'boolean' ||
    input.hosts.length > LIMIT ||
    input.inclusions.length > LIMIT ||
    input.fragments.length > LIMIT
  )
    invalid();

  const hosts = new Set<string>();
  for (const host of input.hosts) {
    if (!host || typeof host !== 'object' || !filePath(host.path) || hosts.has(host.path))
      invalid();
    hosts.add(host.path);
  }
  const fragments = new Map<string, DocFragment>();
  let sourceLinkCount = 0;
  for (const fragment of input.fragments) {
    if (
      !fragment ||
      typeof fragment !== 'object' ||
      !filePath(fragment.path) ||
      fragments.has(fragment.path) ||
      !Array.isArray(fragment.links)
    )
      invalid();
    sourceLinkCount += fragment.links.length;
    if (sourceLinkCount > LIMIT) invalid();
    for (const link of fragment.links) {
      if (
        !link ||
        typeof link !== 'object' ||
        !Number.isSafeInteger(link.line) ||
        link.line < 1 ||
        !text(link.destination)
      )
        invalid();
    }
    fragments.set(fragment.path, fragment);
  }

  const siteIds = new Set<string>();
  let expandedLinkCount = 0;
  for (const inclusion of input.inclusions) {
    if (
      !inclusion ||
      typeof inclusion !== 'object' ||
      !hosts.has(inclusion.hostPath) ||
      !filePath(inclusion.hostPath) ||
      !filePath(inclusion.fragmentPath) ||
      !text(inclusion.siteId) ||
      inclusion.siteId.length === 0 ||
      siteIds.has(inclusion.siteId) ||
      !fragments.has(inclusion.fragmentPath)
    )
      invalid();
    siteIds.add(inclusion.siteId);
    expandedLinkCount += fragments.get(inclusion.fragmentPath)!.links.length;
    if (expandedLinkCount > LIMIT) invalid();
  }

  // Validate each occurrence from the rendered host path. This lets the shared resolver
  // own URI decoding, relative directory handling and final anchor inventory semantics.
  const expanded: {
    readonly link: DocLink;
    readonly fragmentPath: string;
    readonly hostPath: string;
    readonly siteId: string;
  }[] = [];
  for (const inclusion of input.inclusions) {
    const fragment = fragments.get(inclusion.fragmentPath)!;
    for (const link of fragment.links) {
      expanded.push({
        link: { sourcePath: inclusion.hostPath, line: link.line, destination: link.destination },
        fragmentPath: fragment.path,
        hostPath: inclusion.hostPath,
        siteId: inclusion.siteId,
      });
    }
  }

  const result = validateInternalDocLinks({
    files: input.files,
    links: expanded.map(({ link }) => link),
  });
  const diagnostics = result.diagnostics.map(({ code, linkIndex }) => {
    const occurrence = expanded[linkIndex]!;
    return {
      code,
      linkIndex,
      fragmentPath: occurrence.fragmentPath,
      line: occurrence.link.line,
      hostPath: occurrence.hostPath,
      siteId: occurrence.siteId,
    };
  });

  return {
    validatorVersion: DOC_FRAGMENT_TRANSCLUSION_VERSION,
    evidenceLevel: 'static_tool',
    coverage: input.hostsComplete ? 'complete' : 'incomplete',
    expandedLinkCount,
    diagnostics,
  };
}
