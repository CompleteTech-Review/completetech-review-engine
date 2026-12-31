import {
  compareLoopQueryJoinExpansion,
  type LoopQueryJoinExpansionSite,
} from './loop-query-join-expansion.js';

export const LOOP_JOIN_PARENT_PAYLOAD_VERSION = '1.0.0';

export interface LoopJoinParentPayloadSite extends LoopQueryJoinExpansionSite {
  /** Logical bytes of the parent projection only, in the same order as every join. */
  readonly parentProjectionBytes: readonly number[] | null;
}

export interface LoopJoinParentPayloadSnapshot {
  readonly complete: boolean;
  readonly sites: readonly LoopJoinParentPayloadSite[];
}

export interface LoopJoinParentPayloadInput {
  readonly before: LoopJoinParentPayloadSnapshot;
  readonly after: LoopJoinParentPayloadSnapshot;
  readonly parentCount: number | null;
}

interface ParentPayloadEstimate {
  readonly file: string;
  readonly line: number;
  readonly joinedRows: number;
  readonly duplicatedParentBytes: number;
}

export type LoopJoinParentPayloadDiagnostic =
  | {
      readonly code: 'duplicated-parent-bytes-increased';
      readonly functionIdentity: string;
      readonly siteIdentity: string;
      readonly functionName: string;
      readonly before: ParentPayloadEstimate;
      readonly after: ParentPayloadEstimate;
      readonly additionalDuplicatedParentBytes: number;
      readonly evidenceLevel: 'model_inferred';
    }
  | { readonly code: 'inconclusive'; readonly evidenceLevel: 'model_inferred' };

const PARENT_LIMIT = 100_000;
const JOIN_LIMIT = 100;
const SITE_LIMIT = 10_000;
// Bound the copies made by join expansion to one full-size site per snapshot in aggregate.
const SAMPLE_LIMIT = PARENT_LIMIT * (JOIN_LIMIT + 1);

function validatePayload(snapshot: LoopJoinParentPayloadSnapshot): void {
  if (!Array.isArray(snapshot?.sites) || snapshot.sites.length > SITE_LIMIT)
    throw new Error('invalid or oversized parent payload inventory');

  let samples = 0;
  for (const site of snapshot.sites) {
    if (!Array.isArray(site?.joins) || site.joins.length > JOIN_LIMIT)
      throw new Error('invalid or oversized parent payload joins');
    for (const join of site.joins) {
      if (!Array.isArray(join?.cardinalities))
        throw new Error('invalid parent payload cardinalities');
      samples += join.cardinalities.length;
    }
    const widths = site.parentProjectionBytes;
    if (widths !== null && widths !== undefined) {
      if (!Array.isArray(widths) || widths.length > PARENT_LIMIT)
        throw new Error('invalid or oversized parent projection widths');
      samples += widths.length;
      for (const width of widths) {
        if (!Number.isSafeInteger(width) || width < 0)
          throw new Error('invalid parent projection width');
      }
    }
    if (samples > SAMPLE_LIMIT) throw new Error('oversized parent payload inventory');
  }
}

function siteKey(site: LoopJoinParentPayloadSite): string {
  return JSON.stringify([
    site.functionIdentity,
    site.siteIdentity,
    site.joins.map((join) => join.joinIdentity).sort(),
  ]);
}

// Join expansion has already checked the products and row totals for every retained site.
function estimate(
  site: LoopJoinParentPayloadSite,
  parentCount: number,
): ParentPayloadEstimate | null {
  const widths = site.parentProjectionBytes;
  if (widths?.length !== parentCount) return null;

  let joinedRows = 0;
  let duplicatedParentBytes = 0;
  for (const [parent, width] of widths.entries()) {
    let rows = 1;
    for (const join of site.joins) rows *= Math.max(1, join.cardinalities[parent]!);
    joinedRows += rows;
    const repeatedBytes = (rows - 1) * width;
    if (!Number.isSafeInteger(repeatedBytes)) throw new Error('unsafe duplicated parent bytes');
    duplicatedParentBytes += repeatedBytes;
    if (!Number.isSafeInteger(duplicatedParentBytes))
      throw new Error('unsafe duplicated parent bytes total');
  }
  return { file: site.file, line: site.line, joinedRows, duplicatedParentBytes };
}

export function compareLoopJoinParentPayload(input: LoopJoinParentPayloadInput): {
  readonly validatorVersion: typeof LOOP_JOIN_PARENT_PAYLOAD_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly diagnostics: readonly LoopJoinParentPayloadDiagnostic[];
} {
  validatePayload(input?.before);
  validatePayload(input?.after);
  const metadata = {
    validatorVersion: LOOP_JOIN_PARENT_PAYLOAD_VERSION,
    evidenceLevel: 'model_inferred',
  } as const;
  const inconclusive = {
    ...metadata,
    status: 'inconclusive',
    diagnostics: [{ code: 'inconclusive', evidenceLevel: 'model_inferred' }],
  } as const;

  // Reuse the validity and comparability checks, but a byte increase need not increase rows.
  const expansion = compareLoopQueryJoinExpansion(input);
  if (expansion.status === 'inconclusive' || input.parentCount === null) return inconclusive;

  const before = new Map(input.before.sites.map((site) => [siteKey(site), site]));
  const after = new Map(input.after.sites.map((site) => [siteKey(site), site]));
  const diagnostics: LoopJoinParentPayloadDiagnostic[] = [];
  for (const key of [...after.keys()].sort()) {
    const previous = before.get(key);
    if (!previous) continue;
    const current = after.get(key)!;
    const prior = estimate(previous, input.parentCount);
    const next = estimate(current, input.parentCount);
    if (!prior || !next) return inconclusive;
    if (next.duplicatedParentBytes <= prior.duplicatedParentBytes) continue;
    diagnostics.push({
      code: 'duplicated-parent-bytes-increased',
      functionIdentity: current.functionIdentity,
      siteIdentity: current.siteIdentity,
      functionName: current.functionName,
      before: prior,
      after: next,
      additionalDuplicatedParentBytes: next.duplicatedParentBytes - prior.duplicatedParentBytes,
      evidenceLevel: 'model_inferred',
    });
  }
  return { ...metadata, status: 'complete', diagnostics };
}
