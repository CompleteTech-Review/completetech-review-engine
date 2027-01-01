/** Compares normalized repeated query and slice bounds; it does not inspect or execute queries. */
export const LOOP_QUERY_OVERFETCH_WINDOW_VERSION = '1.0.0';

export type ReturnedRowBound =
  | { readonly kind: 'exact'; readonly rows: number }
  | { readonly kind: 'upper-bound'; readonly rows: number }
  | { readonly kind: 'unknown' };

export interface LoopQueryOverfetchWindowSite {
  readonly functionIdentity: string;
  readonly operationIdentity: string;
  readonly functionName: string;
  readonly file: string;
  readonly line: number;
  readonly returnedRows: ReturnedRowBound;
  readonly sliceStart: number;
  readonly sliceCount: number;
  readonly repetitions: number;
}

export interface LoopQueryOverfetchWindowSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopQueryOverfetchWindowSite[];
}

export interface LoopQueryOverfetchWindowInput {
  readonly before: LoopQueryOverfetchWindowSnapshot;
  readonly after: LoopQueryOverfetchWindowSnapshot;
}

interface DiscardedRows {
  readonly prefixPerCall: number | null;
  readonly suffixPerCall: number | null;
  readonly prefixTotal: number | null;
  readonly suffixTotal: number | null;
  readonly totalKind: 'exact' | 'upper-bound' | 'unknown';
}

export type LoopQueryOverfetchWindowDiagnostic =
  | {
      readonly code: 'overfetch-window-changed';
      readonly functionIdentity: string;
      readonly operationIdentity: string;
      readonly functionName: string;
      readonly before: LoopQueryOverfetchWindowSite & DiscardedRows;
      readonly after: LoopQueryOverfetchWindowSite & DiscardedRows;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive' };

const SITE_LIMIT = 10_000;

function validText(value: unknown, limit: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= limit &&
    value.trim() === value &&
    ![...value].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
  );
}

function validFile(value: unknown): value is string {
  return (
    validText(value, 1024) &&
    /^[A-Za-z0-9_@./-]+$/.test(value) &&
    value.split('/').every((part) => part !== '' && part !== '.' && part !== '..')
  );
}

function key(functionIdentity: string, operationIdentity: string): string {
  return `${functionIdentity.length}:${functionIdentity}${operationIdentity}`;
}

function safeCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function normalizeBound(value: unknown): ReturnedRowBound {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid returned row bound');
  const candidate = value as { readonly kind?: unknown; readonly rows?: unknown };
  if (candidate.kind === 'unknown' && candidate.rows === undefined) return { kind: 'unknown' };
  if ((candidate.kind === 'exact' || candidate.kind === 'upper-bound') && safeCount(candidate.rows))
    return { kind: candidate.kind, rows: candidate.rows };
  throw new Error('invalid returned row bound');
}

function normalizeSnapshot(
  value: LoopQueryOverfetchWindowSnapshot,
): Map<string, LoopQueryOverfetchWindowSite> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.sites)
  )
    throw new Error('invalid loop query overfetch inventory');
  if (value.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized loop query overfetch inventory');
  const sites = new Map<string, LoopQueryOverfetchWindowSite>();
  const names = new Map<string, string>();
  for (const site of value.sites) {
    if (
      !site ||
      typeof site !== 'object' ||
      Array.isArray(site) ||
      !validText(site.functionIdentity, 512) ||
      !validText(site.operationIdentity, 512) ||
      !validText(site.functionName, 512) ||
      !validFile(site.file) ||
      !Number.isSafeInteger(site.line) ||
      site.line < 1 ||
      !safeCount(site.sliceStart) ||
      !safeCount(site.sliceCount) ||
      !safeCount(site.repetitions)
    )
      throw new Error('invalid loop query overfetch site');
    const returnedRows = normalizeBound(site.returnedRows);
    const id = key(site.functionIdentity, site.operationIdentity);
    if (sites.has(id)) throw new Error('duplicate loop query overfetch site');
    const priorName = names.get(site.functionIdentity);
    if (priorName !== undefined && priorName !== site.functionName)
      throw new Error('contradictory loop query overfetch function identity');
    names.set(site.functionIdentity, site.functionName);
    sites.set(id, { ...site, returnedRows });
  }
  return sites;
}

function discarded(site: LoopQueryOverfetchWindowSite): DiscardedRows {
  if (site.returnedRows.kind === 'unknown')
    return {
      prefixPerCall: null,
      suffixPerCall: null,
      prefixTotal: null,
      suffixTotal: null,
      totalKind: 'unknown',
    };
  const rows = site.returnedRows.rows;
  const prefix = Math.min(rows, site.sliceStart);
  const availableAfterStart = Math.max(0, rows - site.sliceStart);
  const consumed = Math.min(availableAfterStart, site.sliceCount);
  const suffix = availableAfterStart - consumed;
  const prefixProduct = prefix * site.repetitions;
  const suffixProduct = suffix * site.repetitions;
  const productsSafe = Number.isSafeInteger(prefixProduct) && Number.isSafeInteger(suffixProduct);
  return {
    prefixPerCall: prefix,
    suffixPerCall: suffix,
    prefixTotal: productsSafe ? prefixProduct : null,
    suffixTotal: productsSafe ? suffixProduct : null,
    totalKind: productsSafe ? site.returnedRows.kind : 'unknown',
  };
}

function clone(site: LoopQueryOverfetchWindowSite): LoopQueryOverfetchWindowSite {
  return { ...site, returnedRows: { ...site.returnedRows } };
}

/** Stable identities and completeness are caller supplied; evidence remains model inferred. */
export function compareLoopQueryOverfetchWindow(input: LoopQueryOverfetchWindowInput): {
  readonly validatorVersion: typeof LOOP_QUERY_OVERFETCH_WINDOW_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopQueryOverfetchWindowDiagnostic[];
} {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('invalid loop query overfetch input');
  const before = normalizeSnapshot(input.before);
  const after = normalizeSnapshot(input.after);
  if (!input.before.complete || !input.after.complete)
    return {
      validatorVersion: LOOP_QUERY_OVERFETCH_WINDOW_VERSION,
      status: 'inconclusive',
      evidenceLevel: 'model_inferred',
      diagnostics: [{ code: 'inconclusive' }],
    };
  const diagnostics: LoopQueryOverfetchWindowDiagnostic[] = [];
  for (const id of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const previous = before.get(id);
    const current = after.get(id);
    if (!previous || !current) continue;
    const previousDiscard = discarded(previous);
    const currentDiscard = discarded(current);
    if (
      previous.file === current.file &&
      previous.line === current.line &&
      previous.sliceStart === current.sliceStart &&
      previous.sliceCount === current.sliceCount &&
      previous.repetitions === current.repetitions &&
      JSON.stringify(previous.returnedRows) === JSON.stringify(current.returnedRows)
    )
      continue;
    diagnostics.push({
      code: 'overfetch-window-changed',
      functionIdentity: current.functionIdentity,
      operationIdentity: current.operationIdentity,
      functionName: current.functionName,
      before: { ...clone(previous), ...previousDiscard },
      after: { ...clone(current), ...currentDiscard },
      evidenceLevel: 'model_inferred',
    });
  }
  return {
    validatorVersion: LOOP_QUERY_OVERFETCH_WINDOW_VERSION,
    status: 'complete',
    evidenceLevel: 'model_inferred',
    diagnostics,
  };
}
