/** Offline comparison of retained links across caller-supplied release inventories. */
export const DOC_VERSION_LINK_LEAKAGE_VERSION = '1.0.0';
const LIMIT = 1000;
const PATH_LIMIT = 512;
const TEXT_LIMIT = 2048;

export interface VersionedDocLink {
  readonly occurrenceId: string;
  readonly sourcePath: string;
  readonly line: number;
  readonly destination: string;
}
export interface VersionedDocSnapshot {
  readonly files: readonly string[];
  readonly links: readonly VersionedDocLink[];
}
export interface DocReleaseRoot {
  readonly id: string;
  readonly path: string;
}
export interface DocVersionLinkLeakageInput {
  readonly base: VersionedDocSnapshot;
  readonly head: VersionedDocSnapshot;
  readonly releases: readonly DocReleaseRoot[];
  readonly sharedRoots?: readonly string[];
  readonly permittedCrossRelease?: readonly { readonly from: string; readonly to: string }[];
  readonly baseInventoryComplete?: boolean;
  readonly headInventoryComplete?: boolean;
}

export interface DocVersionLinkLeakageDiagnostic {
  readonly occurrenceId: string;
  readonly sourcePath: string;
  readonly line: number;
  readonly sourceReleaseId: string;
  readonly destinationPath: string;
  readonly destinationReleaseId: string;
  readonly status: 'new' | 'pre-existing' | 'inconclusive';
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
function safeText(value: unknown, max = TEXT_LIMIT): value is string {
  return (
    typeof value === 'string' &&
    value.length <= max &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}
function repoPath(value: unknown): value is string {
  return (
    safeText(value, PATH_LIMIT) &&
    value.length > 0 &&
    !value.includes('\\') &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}
function releaseAt(path: string, roots: readonly DocReleaseRoot[]): DocReleaseRoot | undefined {
  const matches = roots.filter((root) => path === root.path || path.startsWith(`${root.path}/`));
  if (!matches.length) return undefined;
  const depth = Math.max(...matches.map((root) => root.path.length));
  const mostSpecific = matches.filter((root) => root.path.length === depth);
  return mostSpecific.length === 1 ? mostSpecific[0] : undefined;
}
function sharedAt(path: string, shared: readonly string[]): boolean {
  return shared.some((root) => path === root || path.startsWith(`${root}/`));
}
function resolve(source: string, destination: string): string | undefined {
  if (/^(?:[A-Za-z][A-Za-z0-9+.-]*:|\/\/)/u.test(destination)) return undefined;
  const hash = destination.indexOf('#');
  const beforeHash = hash < 0 ? destination : destination.slice(0, hash);
  const query = beforeHash.indexOf('?');
  let raw = query < 0 ? beforeHash : beforeHash.slice(0, query);
  try {
    raw = decodeURIComponent(raw);
  } catch {
    return invalid();
  }
  if (raw.startsWith('/') || raw.includes('\\')) return invalid();
  if (!raw) return source;
  const parts = source.split('/');
  parts.pop();
  if (raw)
    for (const part of raw.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!parts.length) return invalid();
        parts.pop();
      } else parts.push(part);
    }
  const result = parts.join('/');
  return repoPath(result) ? result : invalid();
}

/** Reports only retained links whose existing destination changed release ownership. */
export function detectDocVersionLinkLeakage(input: DocVersionLinkLeakageInput): {
  readonly validatorVersion: typeof DOC_VERSION_LINK_LEAKAGE_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly DocVersionLinkLeakageDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const releases = input.releases;
  const shared = input.sharedRoots ?? [];
  const allowed = input.permittedCrossRelease ?? [];
  if (
    !Array.isArray(releases) ||
    !Array.isArray(shared) ||
    !Array.isArray(allowed) ||
    releases.length > LIMIT ||
    shared.length > LIMIT ||
    allowed.length > LIMIT
  )
    return invalid();
  const ids = new Set<string>();
  for (const root of releases) {
    if (!root || !safeText(root.id, 128) || !root.id || !repoPath(root.path) || ids.has(root.id))
      return invalid();
    ids.add(root.id);
  }
  for (const root of shared) if (!repoPath(root)) return invalid();
  for (const pair of allowed)
    if (!pair || !ids.has(pair.from) || !ids.has(pair.to)) return invalid();
  const validate = (snapshot: VersionedDocSnapshot) => {
    if (
      !snapshot ||
      !Array.isArray(snapshot.files) ||
      !Array.isArray(snapshot.links) ||
      snapshot.files.length > LIMIT ||
      snapshot.links.length > LIMIT
    )
      return invalid();
    const files = new Set<string>();
    for (const path of snapshot.files) {
      if (!repoPath(path) || files.has(path)) return invalid();
      files.add(path);
    }
    const links = new Map<
      string,
      { path: string; release: string; target: string; line: number }
    >();
    const occurrences = new Set<string>();
    for (const link of snapshot.links) {
      if (
        !link ||
        !safeText(link.occurrenceId, 256) ||
        !link.occurrenceId ||
        occurrences.has(link.occurrenceId) ||
        !repoPath(link.sourcePath) ||
        !files.has(link.sourcePath) ||
        !Number.isSafeInteger(link.line) ||
        link.line < 1 ||
        !safeText(link.destination)
      )
        return invalid();
      occurrences.add(link.occurrenceId);
      const source = releaseAt(link.sourcePath, releases);
      const target = resolve(link.sourcePath, link.destination);
      if (!source || !target || !files.has(target)) continue;
      const destination = releaseAt(target, releases);
      if (
        !destination ||
        source.id === destination.id ||
        sharedAt(target, shared) ||
        allowed.some((pair) => pair.from === source.id && pair.to === destination.id)
      )
        continue;
      links.set(link.occurrenceId, {
        path: link.sourcePath,
        release: source.id,
        target,
        line: link.line,
      });
    }
    return links;
  };
  const base = validate(input.base);
  const head = validate(input.head);
  const diagnostics: DocVersionLinkLeakageDiagnostic[] = [];
  for (const [occurrenceId, current] of head) {
    const origin = base.get(occurrenceId);
    const status =
      input.baseInventoryComplete === false || input.headInventoryComplete === false
        ? 'inconclusive'
        : origin && origin.release === current.release && origin.target === current.target
          ? 'pre-existing'
          : 'new';
    const destination = releaseAt(current.target, releases);
    if (!destination) continue;
    diagnostics.push({
      occurrenceId,
      sourcePath: current.path,
      line: current.line,
      sourceReleaseId: current.release,
      destinationPath: current.target,
      destinationReleaseId: destination.id,
      status,
    });
  }
  diagnostics.sort((a, b) => a.occurrenceId.localeCompare(b.occurrenceId));
  return {
    validatorVersion: DOC_VERSION_LINK_LEAKAGE_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
