/** Offline comparison of retained view outputs whose declared source paths converge. */
import type { ColumnIdentity, MigrationSource } from './migration-column-delta.js';
import type { ViewOutputIdentity } from './migration-view-type-lineage.js';

export type SourceRef =
  | {
      readonly kind: 'table';
      readonly schema: string;
      readonly table: string;
      readonly column: string;
    }
  | {
      readonly kind: 'view';
      readonly schema: string;
      readonly view: string;
      readonly column: string;
    };
export interface DirectProjection {
  readonly from: SourceRef;
  readonly to: ViewOutputIdentity;
  readonly kind: 'direct' | 'computed' | 'unresolved';
  readonly ordinal: number;
  readonly type: string;
}
export interface SourceProjectionInventory {
  readonly complete: boolean;
  readonly edges: readonly DirectProjection[];
}
export interface MigrationViewSourceConvergenceInput {
  readonly before: SourceProjectionInventory;
  readonly after: SourceProjectionInventory;
  readonly sources: readonly MigrationSource[];
  readonly limits?: {
    readonly maxDepth?: number;
    readonly maxVisits?: number;
    readonly maxDiagnostics?: number;
  };
}
export interface ConvergencePathStep {
  readonly from: SourceRef;
  readonly to: ViewOutputIdentity;
}
export interface ConvergenceWitness {
  readonly output: ViewOutputIdentity;
  readonly previousOrigin: ColumnIdentity;
  readonly nextOrigin: ColumnIdentity;
  readonly previousPath: readonly ConvergencePathStep[];
  readonly nextPath: readonly ConvergencePathStep[];
}
export interface ViewSourceConvergenceDiagnostic {
  readonly code: 'view-source-convergence';
  readonly finalOrigin: ColumnIdentity;
  readonly outputs: readonly ViewOutputIdentity[];
  readonly witnesses: readonly [ConvergenceWitness, ConvergenceWitness];
  readonly sources: readonly MigrationSource[];
}
export type SourceConvergenceUncertainty =
  | { readonly code: 'incomplete-inventory'; readonly side: 'before' | 'after' }
  | {
      readonly code: 'non-direct-projection';
      readonly side: 'before' | 'after';
      readonly output: ViewOutputIdentity;
    }
  | {
      readonly code: 'cycle';
      readonly side: 'before' | 'after';
      readonly output: ViewOutputIdentity;
    }
  | {
      readonly code: 'depth-limit-exceeded';
      readonly side: 'before' | 'after';
      readonly output: ViewOutputIdentity;
    }
  | { readonly code: 'visit-limit-exceeded'; readonly side: 'before' | 'after' }
  | { readonly code: 'diagnostic-limit-exceeded'; readonly maxDiagnostics: number };
export interface MigrationViewSourceConvergenceResult {
  readonly status: 'complete' | 'uncertain';
  readonly provenance: {
    readonly validatorVersion: typeof VERSION;
    readonly maxEvidenceLevel?: 'static_tool';
  };
  readonly diagnostics: readonly ViewSourceConvergenceDiagnostic[];
  readonly uncertainties: readonly SourceConvergenceUncertainty[];
}
const VERSION = '1.0.0';
const MAX_EDGES = 10000,
  MAX_SOURCES = 100,
  MAX_TEXT = 256,
  MAX_DEPTH = 64,
  MAX_VISITS = 10000,
  MAX_DIAGNOSTICS = 1000;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const outKey = (o: ViewOutputIdentity): string => JSON.stringify([o.schema, o.view, o.column]);
const validText = (v: unknown): string => {
  if (
    typeof v !== 'string' ||
    !v.trim() ||
    v.length > MAX_TEXT ||
    [...v].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
  )
    throw new Error('invalid identity');
  return v;
};
const plain = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
function validateRef(v: unknown): SourceRef {
  if (!plain(v) || (v.kind !== 'table' && v.kind !== 'view'))
    throw new Error('invalid source reference');
  const schema = validText(v.schema),
    column = validText(v.column);
  return v.kind === 'table'
    ? { kind: 'table', schema, table: validText(v.table), column }
    : { kind: 'view', schema, view: validText(v.view), column };
}
function validateOutput(v: unknown): ViewOutputIdentity {
  if (!plain(v)) throw new Error('invalid output');
  return { schema: validText(v.schema), view: validText(v.view), column: validText(v.column) };
}
function validateSide(v: unknown, side: 'before' | 'after') {
  if (
    !plain(v) ||
    typeof v.complete !== 'boolean' ||
    !Array.isArray(v.edges) ||
    v.edges.length > MAX_EDGES
  )
    throw new Error('invalid projection inventory');
  const byOutput = new Map<string, DirectProjection>();
  for (const raw of v.edges) {
    if (!plain(raw) || !['direct', 'computed', 'unresolved'].includes(String(raw.kind)))
      throw new Error('invalid projection');
    const to = validateOutput(raw.to),
      from = validateRef(raw.from);
    if (!Number.isSafeInteger(raw.ordinal) || (raw.ordinal as number) < 1)
      throw new Error('invalid ordinal');
    const type = validText(raw.type),
      key = outKey(to);
    if (byOutput.has(key)) throw new Error('duplicate output projection');
    byOutput.set(key, {
      from,
      to,
      kind: raw.kind as DirectProjection['kind'],
      ordinal: raw.ordinal as number,
      type,
    });
  }
  return { complete: v.complete, side, byOutput };
}
function validateSources(value: unknown): readonly MigrationSource[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_SOURCES)
    throw new Error('invalid sources');
  const result = value
    .map((v) => {
      if (
        !plain(v) ||
        typeof v.path !== 'string' ||
        !/^[A-Za-z0-9_./-]+$/.test(v.path) ||
        v.path.split('/').some((p) => !p || p === '.' || p === '..') ||
        !Number.isSafeInteger(v.line) ||
        (v.line as number) < 1
      )
        throw new Error('invalid source');
      return { path: v.path, line: v.line as number };
    })
    .sort((a, b) => cmp(a.path, b.path) || a.line - b.line);
  if (new Set(result.map((s) => `${s.path}:${s.line}`)).size !== result.length)
    throw new Error('duplicate source');
  return result;
}
/** Finds retained outputs whose distinct prior origins resolve to one new table column. */
export function compareMigrationViewSourceConvergence(
  input: MigrationViewSourceConvergenceInput,
): MigrationViewSourceConvergenceResult {
  if (!plain(input)) throw new Error('invalid input');
  const before = validateSide(input.before, 'before'),
    after = validateSide(input.after, 'after'),
    sources = validateSources(input.sources);
  const rawLimits = input.limits ?? {};
  const limit = (
    key: 'maxDepth' | 'maxVisits' | 'maxDiagnostics',
    fallback: number,
    max: number,
  ) => {
    const n = rawLimits[key] ?? fallback;
    if (!Number.isSafeInteger(n) || (n as number) < 1 || (n as number) > max)
      throw new Error('invalid traversal limit');
    return n as number;
  };
  const maxDepth = limit('maxDepth', 32, MAX_DEPTH),
    maxVisits = limit('maxVisits', 1000, MAX_VISITS),
    maxDiagnostics = limit('maxDiagnostics', 500, MAX_DIAGNOSTICS);
  const uncertainties: SourceConvergenceUncertainty[] = [];
  for (const side of [before, after])
    if (!side.complete) uncertainties.push({ code: 'incomplete-inventory', side: side.side });
  type Resolved = { origin: ColumnIdentity; path: ConvergencePathStep[] } | undefined;
  let visits = 0;
  const resolve = (
    side: typeof before,
    output: ViewOutputIdentity,
    trail = new Set<string>(),
    depth = 0,
  ): Resolved => {
    const key = outKey(output),
      edge = side.byOutput.get(key);
    if (!edge) return undefined;
    if (edge.kind !== 'direct') {
      uncertainties.push({ code: 'non-direct-projection', side: side.side, output });
      return undefined;
    }
    if (depth >= maxDepth) {
      uncertainties.push({ code: 'depth-limit-exceeded', side: side.side, output });
      return undefined;
    }
    if (trail.has(key)) {
      uncertainties.push({ code: 'cycle', side: side.side, output });
      return undefined;
    }
    if (++visits > maxVisits) {
      uncertainties.push({ code: 'visit-limit-exceeded', side: side.side });
      return undefined;
    }
    const pathStep = { from: edge.from, to: edge.to };
    if (edge.from.kind === 'table')
      return {
        origin: { schema: edge.from.schema, table: edge.from.table, column: edge.from.column },
        path: [pathStep],
      };
    const nextTrail = new Set(trail);
    nextTrail.add(key);
    const resolved = resolve(
      side,
      { schema: edge.from.schema, view: edge.from.view, column: edge.from.column },
      nextTrail,
      depth + 1,
    );
    return resolved ? { ...resolved, path: [...resolved.path, pathStep] } : undefined;
  };
  type FinalResolution = NonNullable<Resolved>;
  const retained: {
    output: ViewOutputIdentity;
    previous: FinalResolution;
    next: FinalResolution;
  }[] = [];
  for (const key of [...before.byOutput.keys()].sort(cmp)) {
    const oldEdge = before.byOutput.get(key)!;
    const newEdge = after.byOutput.get(key);
    if (!newEdge || oldEdge.ordinal !== newEdge.ordinal || oldEdge.type !== newEdge.type) continue;
    const output = oldEdge.to,
      previous = resolve(before, output),
      next = resolve(after, output);
    if (previous !== undefined && next !== undefined) retained.push({ output, previous, next });
  }
  const groups = new Map<string, typeof retained>();
  for (const item of retained) {
    const k = JSON.stringify(item.next.origin);
    const group = groups.get(k) ?? [];
    group.push(item);
    groups.set(k, group);
  }
  const diagnostics: ViewSourceConvergenceDiagnostic[] = [];
  for (const [originKey, group] of groups) {
    group.sort((a, b) => cmp(outKey(a.output), outKey(b.output)));
    let pair: [(typeof group)[number], (typeof group)[number]] | undefined;
    for (let i = 0; i < group.length && !pair; i++)
      for (let j = i + 1; j < group.length; j++)
        if (
          JSON.stringify(group[i]!.previous.origin) !== JSON.stringify(group[j]!.previous.origin)
        ) {
          pair = [group[i]!, group[j]!];
          break;
        }
    if (!pair) continue;
    if (diagnostics.length >= maxDiagnostics) {
      uncertainties.push({ code: 'diagnostic-limit-exceeded', maxDiagnostics });
      break;
    }
    diagnostics.push({
      code: 'view-source-convergence',
      finalOrigin: JSON.parse(originKey) as ColumnIdentity,
      outputs: group.map((x) => x.output),
      witnesses: pair.map((x) => ({
        output: x.output,
        previousOrigin: x.previous.origin,
        nextOrigin: x.next.origin,
        previousPath: x.previous.path,
        nextPath: x.next.path,
      })) as unknown as [ConvergenceWitness, ConvergenceWitness],
      sources,
    });
  }
  diagnostics.sort((a, b) => cmp(JSON.stringify(a.finalOrigin), JSON.stringify(b.finalOrigin)));
  const unique = new Map(uncertainties.map((u) => [JSON.stringify(u), u]));
  const ordered = [...unique.values()].sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
  return {
    status: ordered.length ? 'uncertain' : 'complete',
    provenance: {
      validatorVersion: VERSION,
      ...(before.complete && after.complete && !ordered.length
        ? { maxEvidenceLevel: 'static_tool' as const }
        : {}),
    },
    diagnostics,
    uncertainties: ordered,
  };
}
