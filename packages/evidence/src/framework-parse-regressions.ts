import type { FrameworkLintEvidence } from './framework-lint-evidence.js';
import { repositoryRelativePath } from './changed-lines.js';
import { unsafeCharacters } from './sarif.js';

export const FRAMEWORK_PARSE_REGRESSIONS_VERSION = '1.0.0';
const MAX_FILES = 20_000;
const MAX_LOCATIONS_PER_FILE = 20;

export interface FrameworkParseFileCompletion {
  readonly path: string;
  readonly status: 'completed' | 'skipped' | 'not_measured';
}

export interface FrameworkParseRun {
  readonly evidence: FrameworkLintEvidence;
  /** Stable caller supplied identity for the effective lint configuration. */
  readonly configuration: string;
  /** Independently supplied metadata; report contents never establish completeness. */
  readonly completion: {
    readonly inventoryComplete: boolean;
    readonly files: readonly FrameworkParseFileCompletion[];
  };
}

export interface FrameworkParseRegressionsInput {
  readonly base: FrameworkParseRun;
  readonly head: FrameworkParseRun;
  /** Explicit old path to new path mappings for renames. */
  readonly correspondence?: readonly { readonly basePath: string; readonly headPath: string }[];
}

export interface FrameworkParseFileResult {
  readonly path: string;
  readonly classification: 'new' | 'persistent' | 'recovered' | 'indeterminate';
  readonly parseErrorCount: number;
  readonly locations: readonly { readonly line: number | null; readonly endLine: number | null }[];
  readonly locationsTruncated: boolean;
}

export interface FrameworkParseRegressionsResult {
  readonly version: typeof FRAMEWORK_PARSE_REGRESSIONS_VERSION;
  readonly comparable: boolean;
  readonly configuration: { readonly base: string; readonly head: string };
  readonly origin: {
    readonly base: FrameworkLintEvidence['origin'];
    readonly head: FrameworkLintEvidence['origin'];
  };
  readonly inventoryComplete: { readonly base: boolean; readonly head: boolean };
  readonly newFailures: readonly FrameworkParseFileResult[];
  readonly persistentFailures: readonly FrameworkParseFileResult[];
  readonly recoveredFailures: readonly FrameworkParseFileResult[];
  readonly indeterminateFailures: readonly FrameworkParseFileResult[];
  readonly skipped: { readonly base: readonly string[]; readonly head: readonly string[] };
  readonly neverMeasured: { readonly base: readonly string[]; readonly head: readonly string[] };
}

function invalid(): never {
  throw new Error('invalid framework parse regression input');
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function path(value: unknown): string {
  if (typeof value !== 'string') return invalid();
  try {
    if (repositoryRelativePath(value, 'invalid_input') !== value) return invalid();
  } catch {
    return invalid();
  }
  return value;
}

function checkedRun(value: unknown) {
  if (!record(value) || !record(value.evidence) || !record(value.completion)) return invalid();
  if (
    typeof value.configuration !== 'string' ||
    !value.configuration.trim() ||
    value.configuration.length > 512 ||
    unsafeCharacters(value.configuration)
  )
    return invalid();
  const evidence = value.evidence as unknown as FrameworkLintEvidence;
  if (
    evidence.format !== 'eslint-json' ||
    !Array.isArray(evidence.parseErrors) ||
    !Array.isArray(evidence.diagnostics) ||
    typeof value.completion.inventoryComplete !== 'boolean' ||
    !Array.isArray(value.completion.files) ||
    value.completion.files.length > MAX_FILES
  )
    return invalid();
  const files = new Map<string, FrameworkParseFileCompletion['status']>();
  for (let i = 0; i < value.completion.files.length; i++) {
    if (!Object.hasOwn(value.completion.files, i)) return invalid();
    const item = value.completion.files[i];
    if (!record(item) || !['completed', 'skipped', 'not_measured'].includes(String(item.status)))
      return invalid();
    const filePath = path(item.path);
    if (files.has(filePath)) return invalid();
    files.set(filePath, item.status as FrameworkParseFileCompletion['status']);
  }
  const errors = new Map<string, Array<{ line: number | null; endLine: number | null }>>();
  for (const error of evidence.parseErrors) {
    if (!record(error) || typeof error.path !== 'string') return invalid();
    const line = error.startLine;
    const endLine = error.endLine;
    if (
      (line !== null && (!Number.isSafeInteger(line) || (line as number) < 1)) ||
      (endLine !== null && (!Number.isSafeInteger(endLine) || (endLine as number) < 1))
    )
      return invalid();
    const filePath = path(error.path);
    const locations = errors.get(filePath) ?? [];
    locations.push({ line: line as number | null, endLine: endLine as number | null });
    errors.set(filePath, locations);
  }
  for (const [filePath] of errors) if (files.get(filePath) !== 'completed') return invalid();
  return {
    evidence,
    configuration: value.configuration,
    inventoryComplete: value.completion.inventoryComplete,
    files,
    errors,
  };
}

/** Compare parser failures only when the caller's pinned tool/configuration identity agrees. */
export function findFrameworkParseRegressions(
  input: FrameworkParseRegressionsInput,
): FrameworkParseRegressionsResult {
  if (!record(input)) return invalid();
  const base = checkedRun(input.base);
  const head = checkedRun(input.head);
  const correspondence = new Map<string, string>();
  const reverse = new Set<string>();
  const mappings = input.correspondence ?? [];
  if (!Array.isArray(mappings) || mappings.length > MAX_FILES) return invalid();
  for (let i = 0; i < mappings.length; i++) {
    if (!Object.hasOwn(mappings, i) || !record(mappings[i])) return invalid();
    const from = path(mappings[i]!.basePath);
    const to = path(mappings[i]!.headPath);
    if (correspondence.has(from) || reverse.has(to) || !base.files.has(from) || !head.files.has(to))
      return invalid();
    correspondence.set(from, to);
    reverse.add(to);
  }
  const comparable =
    base.configuration === head.configuration &&
    base.evidence.tool.name === head.evidence.tool.name &&
    base.evidence.tool.version === head.evidence.tool.version;
  const baseForHead = new Map<string, string>();
  for (const path of head.files.keys()) {
    if (!correspondence.has(path)) baseForHead.set(path, path);
  }
  for (const [from, to] of correspondence) baseForHead.set(to, from);

  const newFailures: FrameworkParseFileResult[] = [];
  const persistentFailures: FrameworkParseFileResult[] = [];
  const recoveredFailures: FrameworkParseFileResult[] = [];
  const indeterminateFailures: FrameworkParseFileResult[] = [];
  const skipped: { base: string[]; head: string[] } = { base: [], head: [] };
  const neverMeasured: { base: string[]; head: string[] } = { base: [], head: [] };
  const result = (
    filePath: string,
    classification: FrameworkParseFileResult['classification'],
    errors: readonly { line: number | null; endLine: number | null }[],
  ): FrameworkParseFileResult => ({
    path: filePath,
    classification,
    parseErrorCount: errors.length,
    locations: Object.freeze(errors.slice(0, MAX_LOCATIONS_PER_FILE)),
    locationsTruncated: errors.length > MAX_LOCATIONS_PER_FILE,
  });

  const allHeadPaths = new Set([...head.files.keys(), ...head.errors.keys()]);
  for (const headPath of allHeadPaths) {
    const headStatus = head.files.get(headPath);
    const headErrors = head.errors.get(headPath) ?? [];
    if (headStatus === 'skipped') {
      skipped.head.push(headPath);
      continue;
    }
    if (headStatus === 'not_measured' || headStatus === undefined) {
      neverMeasured.head.push(headPath);
      continue;
    }
    if (!headErrors.length) continue;
    const basePath = baseForHead.get(headPath);
    const baseStatus = basePath === undefined ? undefined : base.files.get(basePath);
    const baseErrors = basePath === undefined ? [] : (base.errors.get(basePath) ?? []);
    const baseWasMeasuredClean =
      baseStatus === 'completed' || (baseStatus === undefined && base.inventoryComplete);
    const classification =
      !comparable || !baseWasMeasuredClean
        ? 'indeterminate'
        : baseErrors.length
          ? 'persistent'
          : 'new';
    const entry = result(headPath, classification, headErrors);
    if (classification === 'persistent') persistentFailures.push(entry);
    else if (classification === 'new') newFailures.push(entry);
    else indeterminateFailures.push(entry);
  }
  for (const [basePath, status] of base.files) {
    if (status === 'skipped') skipped.base.push(basePath);
    else if (status === 'not_measured') neverMeasured.base.push(basePath);
  }
  for (const [basePath, baseErrors] of base.errors) {
    if (!baseErrors.length) continue;
    const headPath = correspondence.get(basePath) ?? (reverse.has(basePath) ? undefined : basePath);
    if (headPath === undefined) continue;
    const headStatus = head.files.get(headPath);
    if (headStatus !== 'completed') continue;
    if (!comparable) continue;
    if ((head.errors.get(headPath)?.length ?? 0) === 0)
      recoveredFailures.push(result(headPath, 'recovered', []));
  }
  const sort = (values: string[]) => values.sort();
  return Object.freeze({
    version: FRAMEWORK_PARSE_REGRESSIONS_VERSION,
    comparable,
    configuration: { base: base.configuration, head: head.configuration },
    origin: { base: base.evidence.origin, head: head.evidence.origin },
    inventoryComplete: { base: base.inventoryComplete, head: head.inventoryComplete },
    newFailures: Object.freeze(newFailures),
    persistentFailures: Object.freeze(persistentFailures),
    recoveredFailures: Object.freeze(recoveredFailures),
    indeterminateFailures: Object.freeze(indeterminateFailures),
    skipped: Object.freeze({
      base: Object.freeze(sort(skipped.base)),
      head: Object.freeze(sort(skipped.head)),
    }),
    neverMeasured: Object.freeze({
      base: Object.freeze(sort(neverMeasured.base)),
      head: Object.freeze(sort(neverMeasured.head)),
    }),
  });
}
