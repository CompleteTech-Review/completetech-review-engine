import { repositoryRelativePath } from './changed-lines.js';
import { CLONE_BLOCK_MAX_PAIRS, type CloneBlock } from './clone-block-evidence.js';
import type { JsonEvidenceOrigin } from './json-normalizer.js';
import {
  assertProvenance,
  NormalizationError,
  type TrustedToolProvenance,
  unsafeCharacters,
} from './sarif.js';

export const CLONE_CONCENTRATION_MAX_FAMILIES = 2000;
export const CLONE_CONCENTRATION_MAX_SPANS = CLONE_BLOCK_MAX_PAIRS * 2;

export interface CloneConcentrationFamily {
  readonly id: string;
  readonly spans: readonly CloneBlock[];
}

export interface CloneConcentrationSnapshot {
  readonly complete: boolean;
  readonly families: readonly CloneConcentrationFamily[];
  readonly provenance: TrustedToolProvenance;
  readonly origin: JsonEvidenceOrigin;
}

export interface CloneFamilyConcentrationDiagnostic {
  readonly code: 'clone-family-file-concentration';
  readonly familyId: string;
  readonly path: string;
  readonly base: {
    readonly numerator: number;
    readonly denominator: number;
    readonly spans: readonly CloneBlock[];
  };
  readonly head: {
    readonly numerator: number;
    readonly denominator: number;
    readonly spans: readonly CloneBlock[];
  };
}

export type CloneFamilyConcentrationResult =
  | {
      readonly complete: false;
      readonly reason: 'incomplete_snapshot';
      readonly evidenceCeiling: 'static_tool';
      readonly diagnostics: readonly [];
    }
  | {
      readonly complete: true;
      readonly evidenceCeiling: 'static_tool';
      readonly tool: { readonly name: 'jscpd'; readonly version: string; readonly tier: 0 };
      readonly diagnostics: readonly CloneFamilyConcentrationDiagnostic[];
    };

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new NormalizationError('invalid_input');
  return value as Record<string, unknown>;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
function compareBlock(a: CloneBlock, b: CloneBlock): number {
  return compareText(a.path, b.path) || a.start - b.start || a.end - b.end;
}

function validateBlock(value: unknown): CloneBlock {
  const row = record(value);
  const { path, start, end } = row;
  if (
    typeof path !== 'string' ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    (start as number) < 1 ||
    (end as number) < (start as number)
  )
    throw new NormalizationError('invalid_input');
  return {
    path: repositoryRelativePath(path, 'invalid_input'),
    start: start as number,
    end: end as number,
  };
}

function indexSnapshot(snapshot: CloneConcentrationSnapshot): Map<string, readonly CloneBlock[]> {
  const row = record(snapshot);
  if (row.complete !== true || !Array.isArray(row.families))
    throw new NormalizationError('invalid_input');
  const families = row.families as readonly unknown[];
  if (families.length > CLONE_CONCENTRATION_MAX_FAMILIES)
    throw new NormalizationError('size_limit');
  const result = new Map<string, readonly CloneBlock[]>();
  let spansSeen = 0;
  for (let i = 0; i < families.length; i++) {
    if (!Object.hasOwn(families, i)) throw new NormalizationError('invalid_input');
    const family = record(families[i]);
    if (
      typeof family.id !== 'string' ||
      family.id.length < 1 ||
      family.id.length > 256 ||
      unsafeCharacters(family.id) ||
      !Array.isArray(family.spans)
    )
      throw new NormalizationError('invalid_input');
    if (result.has(family.id)) throw new NormalizationError('invalid_input');
    const spans = family.spans as readonly unknown[];
    spansSeen += spans.length;
    if (spansSeen > CLONE_CONCENTRATION_MAX_SPANS) throw new NormalizationError('size_limit');
    const normalized: CloneBlock[] = [];
    for (let j = 0; j < spans.length; j++) {
      if (!Object.hasOwn(spans, j)) throw new NormalizationError('invalid_input');
      normalized.push(validateBlock(spans[j]));
    }
    result.set(family.id, normalized.sort(compareBlock));
  }
  return result;
}

function validateHeader(snapshot: CloneConcentrationSnapshot): TrustedToolProvenance {
  const row = record(snapshot);
  if (!['executed', 'caller_claimed', 'model_inferred'].includes(row.origin as string))
    throw new NormalizationError('invalid_input');
  if (row.origin !== 'executed') throw new NormalizationError('invalid_provenance');
  const provenance = row.provenance as TrustedToolProvenance;
  assertProvenance(provenance);
  if (provenance.toolName !== 'jscpd' || provenance.tier !== 0)
    throw new NormalizationError('invalid_provenance');
  return provenance;
}

function union(spans: readonly CloneBlock[]): Map<string, { lines: number; ranges: CloneBlock[] }> {
  const byPath = new Map<string, CloneBlock[]>();
  for (const span of spans) {
    const entries = byPath.get(span.path) ?? [];
    entries.push(span);
    byPath.set(span.path, entries);
  }
  const result = new Map<string, { lines: number; ranges: CloneBlock[] }>();
  for (const [path, entries] of byPath) {
    entries.sort((a, b) => a.start - b.start || a.end - b.end);
    const ranges: CloneBlock[] = [];
    for (const span of entries) {
      const last = ranges.at(-1);
      if (last && span.start <= last.end)
        ranges[ranges.length - 1] = { path, start: last.start, end: Math.max(last.end, span.end) };
      else ranges.push(span);
    }
    result.set(path, {
      lines: ranges.reduce((sum, range) => sum + range.end - range.start + 1, 0),
      ranges,
    });
  }
  return result;
}

function coverage(
  spans: readonly CloneBlock[],
  path: string,
): { numerator: number; denominator: number; spans: readonly CloneBlock[] } {
  const merged = union(spans);
  const denominator = [...merged.values()].reduce((sum, file) => sum + file.lines, 0);
  const selected = merged.get(path);
  return { numerator: selected?.lines ?? 0, denominator, spans: selected?.ranges ?? [] };
}

/** Reports retained caller-matched families that newly concentrate over half their distinct lines in one file. */
export function detectCloneFamilyFileConcentration(
  base: CloneConcentrationSnapshot,
  head: CloneConcentrationSnapshot,
): CloneFamilyConcentrationResult {
  if (!base || !head || base.complete !== true || head.complete !== true)
    return {
      complete: false,
      reason: 'incomplete_snapshot',
      evidenceCeiling: 'static_tool',
      diagnostics: [],
    };
  const baseProvenance = validateHeader(base);
  const headProvenance = validateHeader(head);
  if (baseProvenance.toolVersion !== headProvenance.toolVersion)
    throw new NormalizationError('invalid_provenance');
  const baseFamilies = indexSnapshot(base);
  const headFamilies = indexSnapshot(head);
  const diagnostics: CloneFamilyConcentrationDiagnostic[] = [];
  for (const [familyId, headSpans] of headFamilies) {
    const baseSpans = baseFamilies.get(familyId);
    if (!baseSpans?.length || !headSpans.length) continue;
    const baseByPath = union(baseSpans);
    const headByPath = union(headSpans);
    const candidates = [...headByPath.keys()].sort(compareText).filter((path) => {
      const h = headByPath.get(path)!.lines;
      const hd = [...headByPath.values()].reduce((sum, value) => sum + value.lines, 0);
      const b = baseByPath.get(path)?.lines ?? 0;
      const bd = [...baseByPath.values()].reduce((sum, value) => sum + value.lines, 0);
      return 2 * h > hd && (bd === 0 || 2 * b <= bd);
    });
    for (const path of candidates) {
      diagnostics.push({
        code: 'clone-family-file-concentration',
        familyId,
        path,
        base: coverage(baseSpans, path),
        head: coverage(headSpans, path),
      });
    }
  }
  diagnostics.sort((a, b) => compareText(a.familyId, b.familyId) || compareText(a.path, b.path));
  return {
    complete: true,
    evidenceCeiling: 'static_tool',
    tool: { name: 'jscpd', version: headProvenance.toolVersion, tier: 0 },
    diagnostics,
  };
}
