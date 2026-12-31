import {
  checkedRepositoryRoot,
  repositoryRelativePath,
  type ChangedFile,
} from './changed-lines.js';
import {
  mapStylelintChangeEvidence,
  type StylelintExecution,
  type StylelintFileInventory,
} from './stylelint-change-evidence.js';

const MAX_FILES = 1000;
const MAX_WARNINGS = 20_000;

export interface StylelintJsonAdmissionInput {
  readonly execution: StylelintExecution;
  readonly inventory: StylelintFileInventory;
  readonly changedFiles: readonly ChangedFile[];
  /** Decoded top-level array from Stylelint's JSON formatter. */
  readonly results: unknown;
  /** Trusted absolute POSIX checkout root, used only to admit absolute source paths. */
  readonly checkoutRoot: string;
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function locationPath(value: unknown, root: string): string {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('invalid Stylelint JSON');
  try {
    return repositoryRelativePath(value, 'invalid_input', root);
  } catch {
    throw new Error('invalid Stylelint JSON');
  }
}

/** Admits a bounded decoded Stylelint JSON report into the existing evidence mapper. */
export function admitStylelintJson(input: StylelintJsonAdmissionInput) {
  if (
    !input ||
    !Array.isArray(input.results) ||
    input.results.length > MAX_FILES ||
    !input.inventory ||
    typeof input.inventory.complete !== 'boolean' ||
    !Array.isArray(input.inventory.files) ||
    input.inventory.files.length > MAX_FILES
  )
    throw new Error('invalid Stylelint JSON');
  let root: string | undefined;
  try {
    root = checkedRepositoryRoot(input.checkoutRoot, 'invalid_input');
  } catch {
    throw new Error('invalid Stylelint JSON');
  }
  if (!root) throw new Error('invalid Stylelint JSON');

  const inventoryPaths = new Set<string>();
  for (const raw of input.inventory.files) {
    if (typeof raw !== 'string') throw new Error('invalid Stylelint JSON');
    let path: string;
    try {
      path = repositoryRelativePath(raw, 'invalid_input');
    } catch {
      throw new Error('invalid Stylelint JSON');
    }
    if (inventoryPaths.has(path)) throw new Error('invalid Stylelint JSON');
    inventoryPaths.add(path);
  }

  const seen = new Set<string>();
  const warnings: {
    rule: string;
    location: { path: string; line: number; column?: number; endLine?: number; endColumn?: number };
  }[] = [];
  let parseFailure = false;
  let ignored = false;
  for (const result of input.results) {
    if (!record(result)) throw new Error('invalid Stylelint JSON');
    const path = locationPath(result.source, root);
    if (!inventoryPaths.has(path) || seen.has(path)) throw new Error('invalid Stylelint JSON');
    seen.add(path);
    if (result.ignored !== undefined && typeof result.ignored !== 'boolean')
      throw new Error('invalid Stylelint JSON');
    if (result.ignored === true) ignored = true;
    if (!Array.isArray(result.parseErrors)) throw new Error('invalid Stylelint JSON');
    if (result.parseErrors.length > 0) parseFailure = true;
    if (!Array.isArray(result.warnings)) throw new Error('invalid Stylelint JSON');
    if (result.warnings.length > MAX_WARNINGS - warnings.length)
      throw new Error('invalid Stylelint JSON');
    for (const warning of result.warnings) {
      if (!record(warning)) throw new Error('invalid Stylelint JSON');
      warnings.push({
        rule: warning.rule as string,
        location: {
          path,
          line: warning.line as number,
          ...(warning.column === undefined ? {} : { column: warning.column as number }),
          ...(warning.endLine === undefined ? {} : { endLine: warning.endLine as number }),
          ...(warning.endColumn === undefined ? {} : { endColumn: warning.endColumn as number }),
        },
      });
    }
  }

  const completeInventory = input.inventory.complete && seen.size === inventoryPaths.size;
  const status = parseFailure
    ? 'parse_failure'
    : ignored || !completeInventory
      ? 'incomplete'
      : 'complete';
  return mapStylelintChangeEvidence(input.execution, input.inventory, input.changedFiles, {
    status,
    warnings,
  });
}
