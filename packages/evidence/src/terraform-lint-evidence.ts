import { indexChangedLines, type LineRange } from './changed-lines.js';
import { normalizeSarif, type TrustedToolProvenance } from './sarif.js';

export const TERRAFORM_LINT_EVIDENCE_VERSION = '1.0.0';
const MAX_FILES = 5000;
const MAX_RANGES = 200_000;
const MAX_SARIF_BYTES = 4 * 1024 * 1024;

export interface TerraformInventoryFile {
  readonly path: string;
  readonly changedRanges: readonly LineRange[];
}

const compare = (left: string, right: string) => (left < right ? -1 : left > right ? 1 : 0);
const terraformPath = (path: string) => path.endsWith('.tf') || path.endsWith('.tf.json');

/**
 * Projects TFLint SARIF onto a caller-bound Terraform inventory and changed ranges.
 * The provenance must come from the trusted execution boundary and the inventory,
 * report, and ranges must describe the same reviewed snapshot.
 */
export function projectTerraformLintEvidence(input: {
  readonly sarif: Uint8Array;
  readonly provenance: TrustedToolProvenance;
  readonly inventory: readonly TerraformInventoryFile[];
}) {
  if (
    !input ||
    !(input.sarif instanceof Uint8Array) ||
    input.sarif.byteLength > MAX_SARIF_BYTES ||
    !Array.isArray(input.inventory) ||
    input.inventory.length > MAX_FILES
  )
    throw new Error('invalid Terraform lint evidence input');
  if (!input.provenance || input.provenance.toolName !== 'TFLint' || input.provenance.tier !== 0)
    throw new Error('invalid Terraform lint tool provenance');

  const changedFiles: { path: string; lines: readonly LineRange[] }[] = [];
  const paths = new Set<string>();
  let rangeCount = 0;
  for (let index = 0; index < input.inventory.length; index++) {
    if (!Object.hasOwn(input.inventory, index)) throw new Error('invalid Terraform inventory');
    const file = input.inventory[index];
    if (
      !file ||
      typeof file.path !== 'string' ||
      !terraformPath(file.path) ||
      paths.has(file.path) ||
      !Array.isArray(file.changedRanges)
    )
      throw new Error('invalid Terraform inventory');
    paths.add(file.path);
    rangeCount += file.changedRanges.length;
    if (rangeCount > MAX_RANGES) throw new Error('invalid Terraform inventory');
    changedFiles.push({ path: file.path, lines: file.changedRanges });
  }
  const changed = indexChangedLines(changedFiles);
  const normalized = normalizeSarif(input.sarif, input.provenance);
  const observations = normalized.results.map((result) => {
    const ranges = changed.get(result.path);
    let correlation: 'changed' | 'unchanged' | 'uncorrelated' = 'uncorrelated';
    if (ranges !== undefined) {
      correlation = ranges.some(
        (range) => range.start <= result.endLine && range.end >= result.startLine,
      )
        ? 'changed'
        : 'unchanged';
    }
    return {
      ruleId: result.ruleId,
      severity: result.severity,
      path: result.path,
      startLine: result.startLine,
      endLine: result.endLine,
      correlation,
      evidenceLevel: 'static_tool' as const,
    };
  });
  observations.sort(
    (left, right) =>
      compare(left.path, right.path) ||
      left.startLine - right.startLine ||
      left.endLine - right.endLine ||
      compare(left.ruleId, right.ruleId) ||
      compare(left.severity, right.severity),
  );
  return {
    validatorVersion: TERRAFORM_LINT_EVIDENCE_VERSION,
    tool: { name: normalized.tool.name, version: normalized.tool.version },
    evidenceLevel: 'static_tool' as const,
    observations,
  };
}
