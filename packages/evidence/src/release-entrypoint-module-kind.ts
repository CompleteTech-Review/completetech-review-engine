/** Offline comparison of effective module kinds for packed release entry points. */
export const RELEASE_ENTRYPOINT_MODULE_KIND_VERSION = '1.0.0';

export interface ReleaseModuleKindTarget {
  readonly subpath: string;
  readonly condition: string;
  readonly targetPath: string | null;
  readonly unresolvedPattern?: boolean;
}
export interface ReleaseEffectiveType {
  readonly filePath: string;
  readonly packageType: 'module' | 'commonjs';
}
export interface ReleaseModuleKindInventory {
  readonly packageName: string;
  readonly inventoryComplete: boolean;
  readonly targets: readonly ReleaseModuleKindTarget[];
  readonly packedFiles: readonly string[];
  /** Effective nearest package scope type supplied by the caller for each .js file. */
  readonly effectiveTypes?: readonly ReleaseEffectiveType[];
  readonly unresolvedPatterns?: boolean;
}
export interface CompareReleaseEntryPointModuleKindInput {
  readonly base: ReleaseModuleKindInventory;
  readonly head: ReleaseModuleKindInventory;
}
interface Identity {
  readonly packageName: string;
  readonly subpath: string;
  readonly condition: string;
}
export type ReleaseModuleKindDiagnostic =
  | (Identity & {
      readonly code: 'kind-change';
      readonly basePath: string;
      readonly headPath: string;
      readonly baseKind: 'module' | 'commonjs';
      readonly headKind: 'module' | 'commonjs';
      readonly evidenceLevel: 'static_tool';
    })
  | (Identity & {
      readonly code: 'absent-target';
      readonly side: 'base' | 'head';
      readonly targetPath: string;
      readonly evidenceLevel: 'static_tool';
    })
  | (Identity & {
      readonly code: 'declaration-target';
      readonly side: 'base' | 'head';
      readonly targetPath: string;
      readonly evidenceLevel: 'static_tool';
    })
  | {
      readonly code: 'incomplete-inventory';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unknown-scope';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly subpath: string;
      readonly condition: string;
      readonly targetPath: string;
      readonly evidenceLevel: 'static_tool';
    }
  | {
      readonly code: 'unresolved-pattern';
      readonly packageName: string;
      readonly side: 'base' | 'head';
      readonly subpath?: string;
      readonly condition?: string;
      readonly evidenceLevel: 'static_tool';
    };
export interface ReleaseModuleKindResult {
  readonly validatorVersion: typeof RELEASE_ENTRYPOINT_MODULE_KIND_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly diagnostics: readonly ReleaseModuleKindDiagnostic[];
}

const fail = (): never => {
  throw new Error('invalid normalized input');
};
const pkgRe = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const subpathRe =
  /^(?:\.|\.\/(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*)(?:\/[A-Za-z0-9_-][A-Za-z0-9_.-]*)*)$/;
const conditionRe = /^[A-Za-z][A-Za-z0-9._-]{0,63}$/;
const pathRe = /^[A-Za-z0-9._-]+$/;
const declarationRe = /\.d\.(?:[cm]?ts)$/;
const key = (s: string, c: string) => JSON.stringify([s, c]);
const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const isRecord = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
function path(v: unknown): string {
  if (typeof v !== 'string' || !v || v.length > 512) return fail();
  const p = v.startsWith('./') ? v.slice(2) : v;
  if (
    !p ||
    p.startsWith('/') ||
    p.endsWith('/') ||
    p.split('/').some((s) => !pathRe.test(s) || s === '.' || s === '..')
  )
    return fail();
  return p;
}
function snapshot(raw: unknown) {
  if (
    !isRecord(raw) ||
    typeof raw.packageName !== 'string' ||
    !pkgRe.test(raw.packageName) ||
    typeof raw.inventoryComplete !== 'boolean' ||
    !Array.isArray(raw.targets) ||
    raw.targets.length > 1000 ||
    !Array.isArray(raw.packedFiles) ||
    raw.packedFiles.length > 10000 ||
    (raw.unresolvedPatterns !== undefined && typeof raw.unresolvedPatterns !== 'boolean') ||
    (raw.effectiveTypes !== undefined && !Array.isArray(raw.effectiveTypes))
  )
    return fail();
  const files = new Set<string>();
  for (const f of raw.packedFiles) {
    const p = path(f);
    if (files.has(p)) return fail();
    files.add(p);
  }
  const targets = new Map<
    string,
    { subpath: string; condition: string; targetPath: string | null; unresolved: boolean }
  >();
  for (const t of raw.targets) {
    if (
      !isRecord(t) ||
      typeof t.subpath !== 'string' ||
      !subpathRe.test(t.subpath) ||
      typeof t.condition !== 'string' ||
      !conditionRe.test(t.condition) ||
      (t.unresolvedPattern !== undefined && typeof t.unresolvedPattern !== 'boolean')
    )
      return fail();
    const unresolved = t.unresolvedPattern === true;
    if (t.targetPath === null && !unresolved) return fail();
    const targetPath = t.targetPath === null ? null : path(t.targetPath);
    const k = key(t.subpath, t.condition);
    if (targets.has(k)) return fail();
    targets.set(k, { subpath: t.subpath, condition: t.condition, targetPath, unresolved });
  }
  const types = new Map<string, 'module' | 'commonjs'>();
  for (const item of raw.effectiveTypes ?? []) {
    if (!isRecord(item) || (item.packageType !== 'module' && item.packageType !== 'commonjs'))
      return fail();
    const p = path(item.filePath);
    if (types.has(p)) return fail();
    types.set(p, item.packageType);
  }
  return {
    packageName: raw.packageName,
    complete: raw.inventoryComplete,
    files,
    targets,
    types,
    unresolvedPatterns: raw.unresolvedPatterns === true,
  };
}
function kind(
  file: string,
  types: Map<string, 'module' | 'commonjs'>,
): 'module' | 'commonjs' | undefined {
  if (file.endsWith('.mjs')) return 'module';
  if (file.endsWith('.cjs')) return 'commonjs';
  if (file.endsWith('.js')) return types.get(file);
  return undefined;
}
export function compareReleaseEntryPointModuleKind(
  input: CompareReleaseEntryPointModuleKindInput,
): ReleaseModuleKindResult {
  if (!isRecord(input)) return fail();
  const base = snapshot(input.base);
  const head = snapshot(input.head);
  if (base.packageName !== head.packageName) return fail();
  const packageName = head.packageName;
  const diagnostics: ReleaseModuleKindDiagnostic[] = [];
  let inconclusive = false;
  for (const [side, s] of [
    ['base', base],
    ['head', head],
  ] as const) {
    if (!s.complete) {
      inconclusive = true;
      diagnostics.push({
        code: 'incomplete-inventory',
        packageName,
        side,
        evidenceLevel: 'static_tool',
      });
    }
    if (s.unresolvedPatterns) {
      inconclusive = true;
      diagnostics.push({
        code: 'unresolved-pattern',
        packageName,
        side,
        evidenceLevel: 'static_tool',
      });
    }
    for (const t of s.targets.values()) {
      if (t.unresolved) {
        inconclusive = true;
        diagnostics.push({
          code: 'unresolved-pattern',
          packageName,
          side,
          subpath: t.subpath,
          condition: t.condition,
          evidenceLevel: 'static_tool',
        });
        continue;
      }
      if (t.targetPath === null) continue;
      const identity = { packageName, subpath: t.subpath, condition: t.condition };
      if (!s.files.has(t.targetPath)) {
        inconclusive = true;
        diagnostics.push({
          code: 'absent-target',
          ...identity,
          side,
          targetPath: t.targetPath,
          evidenceLevel: 'static_tool',
        });
      }
      if (declarationRe.test(t.targetPath))
        diagnostics.push({
          code: 'declaration-target',
          ...identity,
          side,
          targetPath: t.targetPath,
          evidenceLevel: 'static_tool',
        });
    }
  }
  if (base.complete && head.complete) {
    for (const [k, a] of base.targets) {
      const b = head.targets.get(k);
      if (
        !b ||
        a.unresolved ||
        b.unresolved ||
        a.targetPath === null ||
        b.targetPath === null ||
        declarationRe.test(a.targetPath) ||
        declarationRe.test(b.targetPath) ||
        !base.files.has(a.targetPath) ||
        !head.files.has(b.targetPath)
      )
        continue;
      const ak = kind(a.targetPath, base.types);
      const bk = kind(b.targetPath, head.types);
      if (!ak || !bk) {
        // Unknown scope is only relevant where .js needs caller supplied package type.
        for (const [side, target, resolved] of [
          ['base', a, ak],
          ['head', b, bk],
        ] as const) {
          if (target.targetPath?.endsWith('.js') && !resolved) {
            inconclusive = true;
            diagnostics.push({
              code: 'unknown-scope',
              packageName,
              side,
              subpath: target.subpath,
              condition: target.condition,
              targetPath: target.targetPath,
              evidenceLevel: 'static_tool',
            });
          }
        }
      } else if (ak !== bk)
        diagnostics.push({
          code: 'kind-change',
          packageName,
          subpath: a.subpath,
          condition: a.condition,
          basePath: a.targetPath,
          headPath: b.targetPath,
          baseKind: ak,
          headKind: bk,
          evidenceLevel: 'static_tool',
        });
    }
  }
  diagnostics.sort(
    (a, b) =>
      compareText(a.code, b.code) ||
      compareText('subpath' in a ? a.subpath : '', 'subpath' in b ? b.subpath : '') ||
      compareText('condition' in a ? a.condition : '', 'condition' in b ? b.condition : '') ||
      compareText('side' in a ? a.side : '', 'side' in b ? b.side : ''),
  );
  return {
    validatorVersion: RELEASE_ENTRYPOINT_MODULE_KIND_VERSION,
    status: inconclusive ? 'inconclusive' : 'complete',
    diagnostics,
  };
}
