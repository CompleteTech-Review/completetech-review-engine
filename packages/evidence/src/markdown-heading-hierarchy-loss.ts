import type {
  DocHeadingAnchor,
  DocHeadingLocation,
  DocRetargetingLink,
} from './doc-anchor-retargeting.js';

export const MARKDOWN_HEADING_HIERARCHY_LOSS_VERSION = '1.0.0';
const LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;
const ID_LIMIT = 256;

export interface MarkdownHeading extends DocHeadingAnchor {
  readonly level: number;
}

export interface MarkdownHierarchySnapshot {
  readonly files: readonly {
    readonly path: string;
    /** In increasing line order. Omit when unavailable, use [] for known empty. */
    readonly headings?: readonly MarkdownHeading[];
    /** Set to false if the supplied outline is partial. */
    readonly headingsComplete?: boolean;
  }[];
  readonly links: readonly DocRetargetingLink[];
}

interface HeadingLocation extends DocHeadingLocation {
  readonly level: number;
}

interface OutlinedHeading extends HeadingLocation {
  readonly ancestorIds: readonly string[];
}

interface LostParent {
  readonly previous: HeadingLocation;
  readonly current: HeadingLocation;
}

export type MarkdownHierarchyDiagnostic = {
  readonly occurrenceId: string;
  readonly previousSourcePath: string;
  readonly previousLine: number;
  readonly sourcePath: string;
  readonly line: number;
  readonly targetPath: string;
} & (
  | {
      readonly status: 'hierarchy-loss';
      readonly previousHeading: OutlinedHeading;
      readonly currentHeading: OutlinedHeading;
      readonly lostParents: readonly LostParent[];
    }
  | {
      readonly status: 'inconclusive';
      readonly reason: 'unknown-headings' | 'ambiguous-anchor';
    }
);

function invalid(): never {
  throw new Error('invalid normalized input');
}

function text(value: unknown, limit = TEXT_LIMIT): value is string {
  return (
    typeof value === 'string' &&
    value.length <= limit &&
    ![...value].some((c) => {
      const code = c.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

function filePath(value: unknown): value is string {
  return (
    text(value, PATH_LIMIT) &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function addId(ids: Set<string>, id: string): void {
  if (!text(id, ID_LIMIT) || !id || ids.has(id)) invalid();
  ids.add(id);
}

interface Outline {
  readonly byId: Map<string, HeadingLocation>;
  /** A null entry records an exact anchor collision. */
  readonly byAnchor: Map<string, OutlinedHeading | null>;
}

function buildOutline(
  path: string,
  headings: readonly MarkdownHeading[],
  ids: Set<string>,
): Outline {
  const byId = new Map<string, HeadingLocation>();
  const byAnchor = new Map<string, OutlinedHeading | null>();
  const stack: HeadingLocation[] = [];
  let lastLine = 0;
  for (const heading of headings) {
    if (!heading || typeof heading !== 'object' || Array.isArray(heading)) invalid();
    const { headingId, anchorId, level, line } = heading;
    addId(ids, headingId);
    if (
      !text(anchorId) ||
      !anchorId ||
      !Number.isSafeInteger(line) ||
      line <= lastLine ||
      !Number.isInteger(level) ||
      level < 1 ||
      level > 6
    )
      invalid();
    lastLine = line;

    // Equal levels start siblings. Skipped levels never introduce synthetic parents.
    while (stack.length && stack[stack.length - 1]!.level >= level) stack.pop();
    const location = { headingId, path, line, level };
    byId.set(headingId, location);
    byAnchor.set(
      anchorId,
      byAnchor.has(anchorId)
        ? null
        : {
            ...location,
            ancestorIds: stack.map((parent) => parent.headingId),
          },
    );
    stack.push(location);
  }
  return { byId, byAnchor };
}

function normalize(snapshot: MarkdownHierarchySnapshot) {
  if (
    !snapshot ||
    typeof snapshot !== 'object' ||
    Array.isArray(snapshot) ||
    !Array.isArray(snapshot.files) ||
    snapshot.files.length > LIMIT ||
    !Array.isArray(snapshot.links) ||
    snapshot.links.length > LIMIT
  )
    invalid();

  const files = new Map<string, Outline | undefined>();
  const ids = new Set<string>();
  for (const file of snapshot.files) {
    if (
      !file ||
      typeof file !== 'object' ||
      Array.isArray(file) ||
      !filePath(file.path) ||
      files.has(file.path) ||
      (file.headingsComplete !== undefined && typeof file.headingsComplete !== 'boolean')
    )
      invalid();
    let outline: Outline | undefined;
    if (file.headings !== undefined) {
      if (!Array.isArray(file.headings) || ids.size + file.headings.length > LIMIT) invalid();
      outline = buildOutline(file.path, file.headings, ids);
    }
    files.set(file.path, file.headingsComplete === false ? undefined : outline);
  }

  const links = new Map<string, DocRetargetingLink>();
  for (const link of snapshot.links) {
    if (
      !link ||
      typeof link !== 'object' ||
      Array.isArray(link) ||
      !text(link.occurrenceId, ID_LIMIT) ||
      !link.occurrenceId ||
      links.has(link.occurrenceId) ||
      !filePath(link.sourcePath) ||
      !files.has(link.sourcePath) ||
      !Number.isSafeInteger(link.line) ||
      link.line < 1 ||
      !text(link.destination)
    )
      invalid();
    links.set(link.occurrenceId, link);
  }
  return { files, links };
}

/** Match the path and fragment conventions of doc-anchor-retargeting in each revision. */
function resolveTarget({ sourcePath, destination }: DocRetargetingLink) {
  const hash = destination.indexOf('#');
  if (hash < 0 || /^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/.test(destination)) return undefined;
  let path: string;
  let fragment: string;
  try {
    path = decodeURIComponent(destination.slice(0, hash).split('?')[0] ?? '');
    fragment = decodeURIComponent(destination.slice(hash + 1));
  } catch {
    return undefined;
  }
  if (!text(fragment) || !fragment || !text(path) || path.startsWith('/') || path.includes('\\'))
    return undefined;
  if (!path) return { targetPath: sourcePath, fragment };

  const parts = sourcePath.split('/').slice(0, -1);
  const segments = path.split('/');
  if (['', '.', '..'].includes(segments.at(-1) ?? '')) return undefined;
  for (const segment of segments) {
    if (segment === '..') {
      if (!parts.length) return undefined;
      parts.pop();
    } else if (segment && segment !== '.') parts.push(segment);
  }
  const targetPath = parts.join('/');
  return targetPath.length <= PATH_LIMIT ? { targetPath, fragment } : undefined;
}

/** Compare retained references using caller-established parent, section and link identities. */
export function detectMarkdownHeadingHierarchyLoss(input: {
  readonly base: MarkdownHierarchySnapshot;
  readonly head: MarkdownHierarchySnapshot;
  readonly declaredParentIds: readonly string[];
}): {
  readonly validatorVersion: typeof MARKDOWN_HEADING_HIERARCHY_LOSS_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly MarkdownHierarchyDiagnostic[];
} {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    !Array.isArray(input.declaredParentIds) ||
    input.declaredParentIds.length > LIMIT
  )
    invalid();
  const parents = new Set<string>();
  for (const id of input.declaredParentIds) addId(parents, id);
  const base = normalize(input.base);
  const head = normalize(input.head);
  const diagnostics: MarkdownHierarchyDiagnostic[] = [];
  const result = {
    validatorVersion: MARKDOWN_HEADING_HIERARCHY_LOSS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  } as const;
  if (!parents.size) return result;

  for (const [occurrenceId, link] of head.links) {
    const previousLink = base.links.get(occurrenceId);
    if (!previousLink) continue;
    const before = resolveTarget(previousLink);
    const after = resolveTarget(link);
    if (!before || !after || before.targetPath !== after.targetPath) continue;
    const { targetPath } = after;
    if (!base.files.has(targetPath) || !head.files.has(targetPath)) continue;

    const oldOutline = base.files.get(targetPath);
    const newOutline = head.files.get(targetPath);
    const previousHeading = oldOutline?.byAnchor.get(before.fragment);
    const currentHeading = newOutline?.byAnchor.get(after.fragment);
    if (
      (oldOutline && previousHeading === undefined) ||
      (newOutline && currentHeading === undefined)
    )
      continue;

    const reference = {
      occurrenceId,
      previousSourcePath: previousLink.sourcePath,
      previousLine: previousLink.line,
      sourcePath: link.sourcePath,
      line: link.line,
      targetPath,
    };
    if (!oldOutline || !newOutline) {
      diagnostics.push({ ...reference, status: 'inconclusive', reason: 'unknown-headings' });
      continue;
    }
    if (!previousHeading || !currentHeading) {
      diagnostics.push({ ...reference, status: 'inconclusive', reason: 'ambiguous-anchor' });
      continue;
    }
    if (previousHeading.headingId !== currentHeading.headingId) continue;

    const lostParents: LostParent[] = [];
    for (const id of previousHeading.ancestorIds) {
      if (!parents.has(id) || currentHeading.ancestorIds.includes(id)) continue;
      const previous = oldOutline.byId.get(id);
      const current = newOutline.byId.get(id);
      if (previous && current) lostParents.push({ previous, current });
    }
    if (lostParents.length) {
      diagnostics.push({
        ...reference,
        status: 'hierarchy-loss',
        previousHeading,
        currentHeading,
        lostParents,
      });
    }
  }

  diagnostics.sort((a, b) =>
    a.occurrenceId < b.occurrenceId ? -1 : a.occurrenceId > b.occurrenceId ? 1 : 0,
  );
  return result;
}
