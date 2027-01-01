/** Offline comparison of export keys for one caller-selected condition. */
export const RELEASE_EXPORT_PATTERN_PRECEDENCE_VERSION = '1.0.0';

const MAX_MAPPINGS = 1_000;
const MAX_REQUESTS = 1_000;
const MAX_PATH_LENGTH = 512;
const PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const CONDITION_RE = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;

export interface ReleaseExportPatternPrecedenceInventory {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly mappings: readonly {
    readonly subpath: string;
    readonly condition: string;
    /** Arrays signal unsupported fallback semantics and are never evaluated. */
    readonly targetPath: string | null | readonly unknown[];
  }[];
}

export interface CompareReleaseExportPatternPrecedenceInput {
  readonly base: ReleaseExportPatternPrecedenceInventory;
  readonly head: ReleaseExportPatternPrecedenceInventory;
  readonly condition: string;
  readonly requestedSubpaths: readonly string[];
}

interface Change {
  readonly subpath: string;
  readonly baseKey: string;
  readonly headKey: string;
  readonly baseTargetPath: string;
}

export type ReleaseExportPatternPrecedenceDiagnostic = {
  readonly packageName: string;
  readonly condition: string;
  readonly evidenceLevel: 'static_tool';
} & (
  | (Change & { readonly code: 'retargeted'; readonly headTargetPath: string })
  | (Change & { readonly code: 'excluded'; readonly headTargetPath: null })
  | {
      readonly code: 'incomplete-inventory' | 'unsupported-fallback';
      readonly side: 'base' | 'head';
    }
);

export interface ReleaseExportPatternPrecedenceResult {
  readonly validatorVersion: typeof RELEASE_EXPORT_PATTERN_PRECEDENCE_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseExportPatternPrecedenceDiagnostic[];
}

interface Pattern {
  key: string;
  prefix: string;
  suffix: string;
  template: string | null;
}

interface Snapshot {
  targets: Map<string, string | null>;
  patterns: Pattern[];
  unsupportedFallback: boolean;
}

const invalid = (): never => {
  throw new Error('invalid normalized input');
};

function relativePath(value: unknown, allowStar: boolean): string {
  if (typeof value !== 'string' || value.length > MAX_PATH_LENGTH) return invalid();
  const path = value.startsWith('./') ? value.slice(2) : value;
  if (!allowStar && path.includes('*')) return invalid();
  for (const part of path.split('/')) {
    if (
      part === '.' ||
      part === '..' ||
      part.toLowerCase() === 'node_modules' ||
      !/^[A-Za-z0-9._*$&-]+$/.test(part)
    )
      return invalid();
  }
  return path;
}

function validateSubpath(key: string, allowStar: boolean): void {
  if (key === '.') return;
  if (typeof key !== 'string' || !key.startsWith('./')) return invalid();
  relativePath(key, allowStar);
  if (key.indexOf('*') !== key.lastIndexOf('*')) return invalid();
}

function normalize(
  inventory: ReleaseExportPatternPrecedenceInventory,
  condition: string,
): Snapshot {
  if (
    !inventory ||
    typeof inventory !== 'object' ||
    Array.isArray(inventory) ||
    typeof inventory.packageName !== 'string' ||
    inventory.packageName.length > 214 ||
    !PACKAGE_RE.test(inventory.packageName) ||
    typeof inventory.inventoryComplete !== 'boolean' ||
    !Array.isArray(inventory.mappings) ||
    inventory.mappings.length > MAX_MAPPINGS
  )
    return invalid();

  const identities = new Set<string>();
  const targets = new Map<string, string | null>();
  const patterns: Pattern[] = [];
  let unsupportedFallback = false;
  for (const mapping of inventory.mappings) {
    if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) return invalid();
    const { subpath: key, condition: name, targetPath } = mapping;
    validateSubpath(key, true);
    if (typeof name !== 'string' || !CONDITION_RE.test(name)) return invalid();
    const identity = name + ':' + key;
    if (identities.has(identity)) return invalid();
    identities.add(identity);
    if (Array.isArray(targetPath)) {
      if (name === condition) unsupportedFallback = true;
      continue;
    }
    const star = key.indexOf('*');
    const target = targetPath === null ? null : relativePath(targetPath, star >= 0);
    if (name !== condition) continue;
    targets.set(key, target);
    if (star >= 0)
      patterns.push({
        key,
        template: target,
        prefix: key.slice(0, star),
        suffix: key.slice(star + 1),
      });
  }
  // With equal prefixes, the longer matching suffix wins. Duplicate keys were rejected.
  patterns.sort((a, b) => b.prefix.length - a.prefix.length || b.suffix.length - a.suffix.length);
  return { targets, patterns, unsupportedFallback };
}

function select(snapshot: Snapshot, request: string) {
  const exact = snapshot.targets.get(request);
  if (exact !== undefined) return { key: request, target: exact };
  for (const { key, template, prefix, suffix } of snapshot.patterns) {
    // A single star must capture at least one character.
    if (request.length < key.length || !request.startsWith(prefix) || !request.endsWith(suffix))
      continue;
    if (template === null) return { key, target: null };
    const capture = request.slice(prefix.length, request.length - suffix.length);
    const target = template.replaceAll('*', () => capture);
    return { key, target: relativePath(target, false) };
  }
}

/** Only attribute a switch to a new key when the previous mapping survives unchanged. */
export function compareReleaseExportPatternPrecedence(
  input: CompareReleaseExportPatternPrecedenceInput,
): ReleaseExportPatternPrecedenceResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const { condition, requestedSubpaths } = input;
  if (
    typeof condition !== 'string' ||
    !CONDITION_RE.test(condition) ||
    !Array.isArray(requestedSubpaths) ||
    requestedSubpaths.length > MAX_REQUESTS
  )
    return invalid();
  const requests = new Set<string>();
  for (const request of requestedSubpaths) {
    validateSubpath(request, false);
    if (requests.has(request)) return invalid();
    requests.add(request);
  }

  const base = normalize(input.base, condition);
  const head = normalize(input.head, condition);
  const { packageName } = input.base;
  if (packageName !== input.head.packageName) return invalid();

  const diagnostics: ReleaseExportPatternPrecedenceDiagnostic[] = [];
  const context = { packageName, condition, evidenceLevel: 'static_tool' } as const;
  const validatorVersion = RELEASE_EXPORT_PATTERN_PRECEDENCE_VERSION;
  for (const [side, snapshot] of [
    ['base', base],
    ['head', head],
  ] as const) {
    if (!input[side].inventoryComplete)
      diagnostics.push({ ...context, code: 'incomplete-inventory', side });
    if (snapshot.unsupportedFallback)
      diagnostics.push({ ...context, code: 'unsupported-fallback', side });
  }
  if (diagnostics.length) return { validatorVersion, status: 'inconclusive', diagnostics };

  for (const subpath of [...requests].sort()) {
    const before = select(base, subpath);
    if (
      !before ||
      before.target === null ||
      head.targets.get(before.key) !== base.targets.get(before.key)
    )
      continue;
    const after = select(head, subpath);
    if (!after || base.targets.has(after.key) || before.target === after.target) continue;
    const change = {
      ...context,
      subpath,
      baseKey: before.key,
      headKey: after.key,
      baseTargetPath: before.target,
    };
    if (after.target === null)
      diagnostics.push({ ...change, code: 'excluded', headTargetPath: null });
    else diagnostics.push({ ...change, code: 'retargeted', headTargetPath: after.target });
  }
  return { validatorVersion, status: 'complete', diagnostics };
}
