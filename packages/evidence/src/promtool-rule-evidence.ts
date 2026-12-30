import { repositoryRelativePath } from './changed-lines.js';

/** Offline projection of caller-normalized promtool rule-check observations. */
export const PROMTOOL_RULE_EVIDENCE_VERSION = '1.0.0';

const FILE_LIMIT = 10_000;
const DIAGNOSTIC_LIMIT = 1_000;
const SHA = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;

export interface PromtoolRuleLocation {
  readonly line: number;
  readonly column?: number;
}

export interface PromtoolRuleDiagnostic {
  readonly rule: string;
  readonly message: string;
  readonly location?: PromtoolRuleLocation;
}

export interface PromtoolRuleFileResult {
  readonly path: string;
  readonly diagnostics: readonly PromtoolRuleDiagnostic[];
}

export interface PromtoolRuleEvidenceInput {
  readonly headSha: string;
  readonly inventory: {
    readonly headSha: string;
    readonly complete: boolean;
    readonly paths: readonly string[];
  };
  readonly invocation: {
    readonly headSha: string;
    readonly status: 'executed' | 'skipped' | 'failed';
    readonly toolVersion?: string;
    readonly files: readonly PromtoolRuleFileResult[];
  };
}

export interface PromtoolRuleEvidenceFile {
  readonly path: string;
  readonly status: 'checked' | 'missing-output' | 'conflict' | 'not-run';
  readonly diagnostics: readonly PromtoolRuleDiagnostic[];
  readonly evidenceLevel: 'static_tool' | 'model_inferred';
}

export interface PromtoolRuleEvidence {
  readonly validatorVersion: typeof PROMTOOL_RULE_EVIDENCE_VERSION;
  readonly headSha: string;
  readonly toolVersion?: string;
  readonly status: 'complete' | 'incomplete' | 'skipped' | 'failed' | 'missing-output';
  readonly inventoryComplete: boolean;
  readonly files: readonly PromtoolRuleEvidenceFile[];
}

function fail(): never {
  throw new Error('invalid normalized input');
}

function validPath(path: unknown): path is string {
  if (typeof path !== 'string' || path.length > 512) return false;
  try {
    return repositoryRelativePath(path, 'invalid_input') === path;
  } catch {
    return false;
  }
}

function validVersion(version: unknown): version is string {
  return typeof version === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:+-]{0,127}$/.test(version);
}

function validDiagnostic(value: unknown): value is PromtoolRuleDiagnostic {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const diagnostic = value as PromtoolRuleDiagnostic;
  return (
    typeof diagnostic.rule === 'string' &&
    /^[A-Za-z0-9_][A-Za-z0-9_./:-]{0,127}$/.test(diagnostic.rule) &&
    typeof diagnostic.message === 'string' &&
    diagnostic.message.length > 0 &&
    diagnostic.message.length <= 2048 &&
    !Array.from(diagnostic.message).some((character) => {
      const code = character.codePointAt(0)!;
      return code < 32 || code === 127;
    }) &&
    (diagnostic.location === undefined ||
      (!!diagnostic.location &&
        Number.isSafeInteger(diagnostic.location.line) &&
        diagnostic.location.line > 0 &&
        (diagnostic.location.column === undefined ||
          (Number.isSafeInteger(diagnostic.location.column) && diagnostic.location.column > 0))))
  );
}

/**
 * Correlates authorized, normalized results to a separately supplied changed-rule
 * inventory. The caller authenticates execution, version, head and normalization.
 */
export function projectPromtoolRuleEvidence(
  input: PromtoolRuleEvidenceInput,
): PromtoolRuleEvidence {
  if (
    !input ||
    !SHA.test(input.headSha) ||
    !input.inventory ||
    input.inventory.headSha !== input.headSha ||
    typeof input.inventory.complete !== 'boolean' ||
    !Array.isArray(input.inventory.paths) ||
    input.inventory.paths.length > FILE_LIMIT ||
    !input.invocation ||
    input.invocation.headSha !== input.headSha ||
    !['executed', 'skipped', 'failed'].includes(input.invocation.status) ||
    !Array.isArray(input.invocation.files) ||
    input.invocation.files.length > FILE_LIMIT
  )
    fail();

  const inventory = new Set<string>();
  for (const path of input.inventory.paths) {
    if (!validPath(path) || inventory.has(path)) fail();
    inventory.add(path);
  }
  const version = input.invocation.toolVersion;
  if (input.invocation.status === 'executed' ? !validVersion(version) : version !== undefined)
    fail();
  if (input.invocation.status !== 'executed' && input.invocation.files.length !== 0) fail();

  let diagnosticCount = 0;
  const grouped = new Map<string, PromtoolRuleDiagnostic[][]>();
  for (const result of input.invocation.files) {
    if (
      !result ||
      !validPath(result.path) ||
      !inventory.has(result.path) ||
      !Array.isArray(result.diagnostics)
    )
      fail();
    diagnosticCount += result.diagnostics.length;
    if (diagnosticCount > DIAGNOSTIC_LIMIT) fail();
    for (const diagnostic of result.diagnostics) if (!validDiagnostic(diagnostic)) fail();
    const copies = grouped.get(result.path) ?? [];
    copies.push(
      result.diagnostics.map((item: PromtoolRuleDiagnostic) => ({
        rule: item.rule,
        message: item.message,
        ...(item.location === undefined
          ? {}
          : {
              location: {
                line: item.location.line,
                ...(item.location.column === undefined ? {} : { column: item.location.column }),
              },
            }),
      })),
    );
    grouped.set(result.path, copies);
  }

  const files: PromtoolRuleEvidenceFile[] = [...inventory].sort().map((path) => {
    if (input.invocation.status !== 'executed')
      return { path, status: 'not-run', diagnostics: [], evidenceLevel: 'model_inferred' };
    const copies = grouped.get(path);
    if (!copies?.length)
      return { path, status: 'missing-output', diagnostics: [], evidenceLevel: 'model_inferred' };
    const distinct = new Map(
      copies.map((diagnostics) => [JSON.stringify(diagnostics), diagnostics]),
    );
    if (distinct.size > 1)
      return { path, status: 'conflict', diagnostics: [], evidenceLevel: 'model_inferred' };
    return {
      path,
      status: 'checked',
      diagnostics: [...(distinct.values().next().value ?? [])],
      evidenceLevel: 'static_tool',
    };
  });

  const hasOutput = grouped.size > 0;
  const status =
    input.invocation.status === 'skipped'
      ? 'skipped'
      : input.invocation.status === 'failed'
        ? 'failed'
        : !hasOutput
          ? 'missing-output'
          : input.inventory.complete && files.every((file) => file.status === 'checked')
            ? 'complete'
            : 'incomplete';
  return {
    validatorVersion: PROMTOOL_RULE_EVIDENCE_VERSION,
    headSha: input.headSha,
    ...(version === undefined ? {} : { toolVersion: version }),
    status,
    inventoryComplete: input.inventory.complete,
    files,
  };
}
