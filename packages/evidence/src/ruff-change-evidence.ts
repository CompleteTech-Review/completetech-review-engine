import {
  indexChangedLines,
  matchChange,
  type ChangedFile,
  type ChangeMatch,
  type LineRange,
} from './changed-lines.js';
import {
  assertProvenance,
  normalizeSarif,
  NormalizationError,
  type NormalizedSarifResult,
  type TrustedToolProvenance,
} from './sarif.js';

export interface RuffDiagnosticObservation extends NormalizedSarifResult {
  readonly changeMatch: ChangeMatch;
  readonly overlapsChangedLines: boolean;
}

export interface RuffChangeEvidence {
  readonly format: 'sarif-2.1.0';
  readonly source: 'static_tool';
  readonly evidenceLevel: 'static_tool';
  readonly tier: 0;
  readonly tool: { readonly name: 'ruff'; readonly version: string };
  readonly observations: readonly RuffDiagnosticObservation[];
  readonly counts: Readonly<{
    readonly changedLine: number;
    readonly changedFile: number;
    readonly unchangedFile: number;
    readonly unmapped: number;
  }>;
}

function overlapsRange(ranges: readonly LineRange[], start: number, end: number): boolean {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (ranges[middle]!.end < start) low = middle + 1;
    else high = middle;
  }
  return low < ranges.length && ranges[low]!.start <= end;
}

/**
 * Normalizes a Ruff SARIF 2.1.0 report under independent Tier 0 provenance and
 * classifies each diagnostic's inclusive line range against changed head lines.
 * Normalization does not prove that Ruff ran, establish a trusted tool version,
 * or imply whole-file cleanliness when no diagnostics match.
 */
export function normalizeRuffChangeEvidence(
  input: Uint8Array,
  provenance: TrustedToolProvenance,
  changedFiles: readonly ChangedFile[],
): RuffChangeEvidence {
  assertProvenance(provenance);
  if (provenance.toolName !== 'ruff' || provenance.tier !== 0) {
    throw new NormalizationError('invalid_provenance');
  }

  const normalized = normalizeSarif(input, provenance);
  const index = indexChangedLines(changedFiles);

  let changedLine = 0;
  let changedFile = 0;
  let unchangedFile = 0;
  let unmapped = 0;

  const observations: RuffDiagnosticObservation[] = [];
  for (const result of normalized.results) {
    const ranges = index.get(result.path);
    const overlapsChangedLines =
      ranges !== undefined && overlapsRange(ranges, result.startLine, result.endLine);
    const changeMatch: ChangeMatch = overlapsChangedLines
      ? 'changed_line'
      : matchChange(index, result.path, null);

    switch (changeMatch) {
      case 'changed_line':
        changedLine++;
        break;
      case 'changed_file':
        changedFile++;
        break;
      case 'unchanged_file':
        unchangedFile++;
        break;
      case 'unmapped':
        unmapped++;
        break;
    }

    observations.push(
      Object.freeze({
        ...result,
        changeMatch,
        overlapsChangedLines,
      }),
    );
  }

  return Object.freeze({
    format: normalized.format,
    source: normalized.source,
    evidenceLevel: normalized.evidenceLevel,
    tier: 0,
    tool: Object.freeze({ name: 'ruff', version: normalized.tool.version }),
    observations: Object.freeze(observations),
    counts: Object.freeze({
      changedLine,
      changedFile,
      unchangedFile,
      unmapped,
    }),
  });
}
