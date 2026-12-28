/** Comparison of caller-normalized public surfaces; no source files are read. */
export const PUBLIC_EXPORT_DELTA_VERSION = '1.0.0';
export type ExportNamespace = 'type' | 'value';
export interface PublicExport {
  readonly name: string;
  readonly namespace: ExportNamespace;
}
export interface PublicEntryPoint {
  readonly packageName: string;
  readonly entryPoint: string;
  readonly exports: readonly PublicExport[];
  readonly unresolvedStar: boolean;
}
type Identity = { readonly packageName: string; readonly entryPoint: string };
type ExportIdentity = Identity & PublicExport;
type Diagnostic =
  | (ExportIdentity & {
      readonly code: 'removed-export' | 'lost-value';
      readonly evidenceLevel: 'static_tool';
    })
  | (Identity & {
      readonly code: 'unresolved-star';
      readonly side: 'before' | 'after';
      readonly evidenceLevel: 'static_tool';
    });

const invalid = (): never => {
  throw new Error('invalid normalized input');
};
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const entryKey = (entry: Identity): string => JSON.stringify([entry.packageName, entry.entryPoint]);
const exportKey = (item: PublicExport): string => JSON.stringify([item.name, item.namespace]);

function normalize(value: unknown): Map<string, PublicEntryPoint> {
  if (!Array.isArray(value) || value.length > 1000) return invalid();
  const result = new Map<string, PublicEntryPoint>();
  let count = 0;
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid();
    const { packageName, entryPoint, exports, unresolvedStar } = raw as PublicEntryPoint;
    if (
      typeof packageName !== 'string' ||
      packageName.length > 214 ||
      !/^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/.test(packageName) ||
      typeof entryPoint !== 'string' ||
      entryPoint.length > 512 ||
      !/^(?:\.|\.\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*)(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)$/.test(
        entryPoint,
      ) ||
      typeof unresolvedStar !== 'boolean' ||
      !Array.isArray(exports)
    )
      return invalid();
    count += exports.length;
    if (count > 10000) return invalid();
    const normalized: PublicExport[] = [];
    const seen = new Set<string>();
    for (const item of exports) {
      if (
        !item ||
        typeof item !== 'object' ||
        Array.isArray(item) ||
        typeof item.name !== 'string' ||
        !/^[A-Za-z_$][A-Za-z0-9_$]{0,127}$/.test(item.name) ||
        (item.namespace !== 'type' && item.namespace !== 'value')
      )
        return invalid();
      const clean = { name: item.name, namespace: item.namespace };
      const key = exportKey(clean);
      if (seen.has(key)) return invalid();
      seen.add(key);
      normalized.push(clean);
    }
    const entry = { packageName, entryPoint, exports: normalized, unresolvedStar };
    const key = entryKey(entry);
    if (result.has(key)) return invalid();
    result.set(key, entry);
  }
  return result;
}

/** Caller must authenticate and bind both complete inventories to the intended snapshots. */
export function diffPublicExports(input: {
  readonly before: readonly PublicEntryPoint[];
  readonly after: readonly PublicEntryPoint[];
}): {
  readonly validatorVersion: typeof PUBLIC_EXPORT_DELTA_VERSION;
  readonly diagnostics: readonly Diagnostic[];
  readonly additions: readonly ExportIdentity[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalid();
  const before = normalize(input.before);
  const after = normalize(input.after);
  const diagnostics: Diagnostic[] = [];
  const additions: ExportIdentity[] = [];
  for (const key of [...new Set([...before.keys(), ...after.keys()])].sort(compare)) {
    const oldEntry = before.get(key);
    const newEntry = after.get(key);
    const entry = (oldEntry ?? newEntry)!;
    const identity = { packageName: entry.packageName, entryPoint: entry.entryPoint };
    for (const side of ['after', 'before'] as const) {
      if ((side === 'before' ? oldEntry : newEntry)?.unresolvedStar)
        diagnostics.push({
          code: 'unresolved-star',
          ...identity,
          side,
          evidenceLevel: 'static_tool',
        });
    }
    const oldExports = new Map((oldEntry?.exports ?? []).map((item) => [exportKey(item), item]));
    const newExports = new Map((newEntry?.exports ?? []).map((item) => [exportKey(item), item]));
    const sortExports = (a: PublicExport, b: PublicExport) =>
      compare(a.name, b.name) || compare(a.namespace, b.namespace);
    for (const item of [...oldExports.values()].sort(sortExports)) {
      if (
        (!newEntry?.unresolvedStar || item.name === 'default') &&
        !newExports.has(exportKey(item))
      ) {
        const code =
          item.namespace === 'value' &&
          newExports.has(exportKey({ name: item.name, namespace: 'type' }))
            ? 'lost-value'
            : 'removed-export';
        diagnostics.push({ code, ...identity, ...item, evidenceLevel: 'static_tool' });
      }
    }
    for (const item of [...newExports.values()].sort(sortExports)) {
      if (
        (!oldEntry?.unresolvedStar || item.name === 'default') &&
        !oldExports.has(exportKey(item))
      )
        additions.push({ ...identity, ...item });
    }
  }
  return { validatorVersion: PUBLIC_EXPORT_DELTA_VERSION, diagnostics, additions };
}
