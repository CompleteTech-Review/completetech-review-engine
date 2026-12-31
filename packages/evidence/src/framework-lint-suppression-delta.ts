import {
  checkedRepositoryRoot,
  repositoryRelativePath,
  type ChangedFile,
  type ChangeMatch,
} from './changed-lines.js';
import { projectFrameworkLintEvidence } from './framework-lint-evidence.js';
import {
  TOOL_JSON_MAX_RESULTS,
  type JsonEvidenceOrigin,
  type NormalizedJsonResult,
} from './json-normalizer.js';
import { NormalizationError, unsafeCharacters, type TrustedToolProvenance } from './sarif.js';

export const SUPPRESSION_INVENTORY_MAX_ENTRIES = TOOL_JSON_MAX_RESULTS;
const MAX_IDENTIFIER_LENGTH = 512;

/** Caller-supplied suppressed diagnostic location. Excludes justification text. */
export interface FrameworkLintSuppressionLocation {
  readonly path: string;
  readonly toolVersion: string;
  readonly ruleId: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly kind: string;
}

export interface FrameworkLintSuppressionSnapshotInput {
  readonly report?: Uint8Array | undefined;
  readonly changedFiles: readonly ChangedFile[];
  readonly provenance: TrustedToolProvenance;
  readonly origin: JsonEvidenceOrigin;
  readonly ruleIds: readonly string[];
  readonly repositoryRoot?: string;
  /** Bounded caller-supplied inventory of explicitly suppressed locations. */
  readonly suppressions?: readonly FrameworkLintSuppressionLocation[] | undefined;
}

export interface FrameworkLintSuppressionDeltaInput {
  readonly baseline: FrameworkLintSuppressionSnapshotInput;
  readonly head: FrameworkLintSuppressionSnapshotInput;
}

export interface FrameworkLintSuppressedDiagnostic {
  readonly path: string;
  readonly toolVersion: string;
  readonly ruleId: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly severity: 'high' | 'medium' | 'info';
  readonly kind: string;
  readonly change: ChangeMatch;
}

export interface FrameworkLintResolvedDiagnostic {
  readonly path: string;
  readonly toolVersion: string;
  readonly ruleId: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly severity: 'high' | 'medium' | 'info';
  readonly change: ChangeMatch;
}

export interface FrameworkLintUnchangedSuppression {
  readonly path: string;
  readonly toolVersion: string;
  readonly ruleId: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly kind: string;
}

export type AmbiguousSuppressionReason =
  | 'missing_location'
  | 'multiple_active_diagnostics'
  | 'duplicate_suppression_rows'
  | 'baseline_suppression_without_head_row';

export interface FrameworkLintAmbiguousMatch {
  readonly path: string;
  readonly toolVersion: string;
  readonly ruleId: string;
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly reason: AmbiguousSuppressionReason;
  readonly baselineActiveCount: number;
  readonly headActiveCount: number;
  readonly baselineSuppressionCount: number;
  readonly headSuppressionCount: number;
}

export type FrameworkLintSuppressionDelta =
  | {
      readonly status: 'missing_evidence';
      readonly reason:
        | 'baseline_report_missing'
        | 'head_report_missing'
        | 'baseline_suppressions_missing'
        | 'head_suppressions_missing';
    }
  | {
      readonly status: 'tool_version_mismatch';
      readonly baselineToolVersion: string;
      readonly headToolVersion: string;
    }
  | {
      readonly status: 'rule_selection_changed';
      readonly baselineRuleIds: readonly string[];
      readonly headRuleIds: readonly string[];
    }
  | {
      readonly status: 'parse_errors';
      readonly toolVersion: string;
      readonly ruleIds: readonly string[];
      readonly baselineParseErrors: readonly NormalizedJsonResult[];
      readonly headParseErrors: readonly NormalizedJsonResult[];
    }
  | {
      readonly status: 'compared';
      readonly toolVersion: string;
      readonly ruleIds: readonly string[];
      readonly source: 'model' | 'static_tool' | 'test';
      readonly evidenceLevel: 'model_inferred' | 'static_tool' | 'test_reproduced';
      readonly newlySuppressed: readonly FrameworkLintSuppressedDiagnostic[];
      readonly resolvedWithoutSuppression: readonly FrameworkLintResolvedDiagnostic[];
      readonly unchangedSuppressions: readonly FrameworkLintUnchangedSuppression[];
      readonly ambiguous: readonly FrameworkLintAmbiguousMatch[];
    };

interface NormalizedSuppressionEntry {
  readonly path: string;
  readonly toolVersion: string;
  readonly ruleId: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly kind: string;
}

function identifier(value: unknown, max = MAX_IDENTIFIER_LENGTH): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value !== value.trim() ||
    value.length > max ||
    unsafeCharacters(value)
  )
    throw new NormalizationError('invalid_input');
  return value;
}

function lineInteger(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1)
    throw new NormalizationError('invalid_input');
  return value as number;
}

function sameRuleSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const set = new Set(a);
  return b.every((id) => set.has(id));
}

function locationKey(
  path: string,
  toolVersion: string,
  ruleId: string,
  startLine: number,
  endLine: number,
): string {
  return `${path}\0${toolVersion}\0${ruleId}\0${startLine}\0${endLine}`;
}

/** Validate the entire caller-supplied inventory before filtering to scope. */
function normalizeSuppressionInventory(
  entries: readonly FrameworkLintSuppressionLocation[],
  repositoryRoot: string | undefined,
  toolVersion: string,
  selectedRuleIds: ReadonlySet<string>,
): Map<string, NormalizedSuppressionEntry[]> {
  if (!Array.isArray(entries)) throw new NormalizationError('invalid_input');
  const count = entries.length;
  if (count > SUPPRESSION_INVENTORY_MAX_ENTRIES) throw new NormalizationError('size_limit');
  const root = checkedRepositoryRoot(repositoryRoot, 'invalid_input');
  const byKey = new Map<string, NormalizedSuppressionEntry[]>();

  for (let i = 0; i < count; i++) {
    if (!Object.hasOwn(entries, i)) throw new NormalizationError('invalid_input');
    const raw = entries[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new NormalizationError('invalid_input');
    // Explicitly copy only location fields so any extra justification text is excluded.
    const path = repositoryRelativePath(
      typeof raw.path === 'string' ? raw.path : '',
      'invalid_input',
      root,
    );
    const entryToolVersion = identifier(raw.toolVersion);
    const ruleId = identifier(raw.ruleId);
    const startLine = lineInteger(raw.startLine);
    const endLine = lineInteger(raw.endLine);
    if (endLine < startLine) throw new NormalizationError('invalid_input');
    const kind = identifier(raw.kind);

    if (entryToolVersion !== toolVersion || !selectedRuleIds.has(ruleId)) continue;
    const key = locationKey(path, entryToolVersion, ruleId, startLine, endLine);
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = [];
      byKey.set(key, bucket);
    }
    bucket.push(
      Object.freeze({
        path,
        toolVersion: entryToolVersion,
        ruleId,
        startLine,
        endLine,
        kind,
      }),
    );
  }
  return byKey;
}

function indexActiveDiagnostics(
  diagnostics: readonly NormalizedJsonResult[],
  toolVersion: string,
): {
  readonly byKey: Map<string, NormalizedJsonResult[]>;
  readonly unlocated: NormalizedJsonResult[];
} {
  const byKey = new Map<string, NormalizedJsonResult[]>();
  const unlocated: NormalizedJsonResult[] = [];
  for (const diagnostic of diagnostics) {
    if (
      typeof diagnostic.ruleId !== 'string' ||
      diagnostic.startLine === null ||
      diagnostic.endLine === null
    ) {
      unlocated.push(diagnostic);
      continue;
    }
    const key = locationKey(
      diagnostic.path,
      toolVersion,
      diagnostic.ruleId,
      diagnostic.startLine,
      diagnostic.endLine,
    );
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = [];
      byKey.set(key, bucket);
    }
    bucket.push(diagnostic);
  }
  return { byKey, unlocated };
}

function combineEvidenceLevel(
  a: 'model_inferred' | 'static_tool' | 'test_reproduced',
  b: 'model_inferred' | 'static_tool' | 'test_reproduced',
): 'model_inferred' | 'static_tool' | 'test_reproduced' {
  if (a === 'model_inferred' || b === 'model_inferred') return 'model_inferred';
  return a;
}

function combineSource(
  a: 'model' | 'static_tool' | 'test',
  b: 'model' | 'static_tool' | 'test',
): 'model' | 'static_tool' | 'test' {
  if (a === 'model' || b === 'model') return 'model';
  return a;
}

/**
 * Compare baseline and head Tier 0 framework lint diagnostics against caller-supplied
 * suppression location inventories. Keeps missing evidence, tool version mismatches,
 * changed rule selections, parse errors, and ambiguous matches separate.
 *
 * This helper is pure and internal: it never runs ESLint, executes configuration,
 * authenticates report origins, or stores suppression justification text.
 */
export function compareFrameworkLintSuppressions(
  input: FrameworkLintSuppressionDeltaInput,
): FrameworkLintSuppressionDelta {
  if (!input || !input.baseline || !input.head) throw new NormalizationError('invalid_input');
  const { baseline, head } = input;

  if (baseline.report === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'baseline_report_missing' });
  if (head.report === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'head_report_missing' });
  if (baseline.suppressions === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'baseline_suppressions_missing' });
  if (head.suppressions === undefined)
    return Object.freeze({ status: 'missing_evidence', reason: 'head_suppressions_missing' });

  const baselineEvidence = projectFrameworkLintEvidence(
    baseline.report,
    baseline.provenance,
    baseline.changedFiles,
    {
      origin: baseline.origin,
      ruleIds: baseline.ruleIds,
      ...(baseline.repositoryRoot === undefined ? {} : { repositoryRoot: baseline.repositoryRoot }),
    },
  );
  const headEvidence = projectFrameworkLintEvidence(
    head.report,
    head.provenance,
    head.changedFiles,
    {
      origin: head.origin,
      ruleIds: head.ruleIds,
      ...(head.repositoryRoot === undefined ? {} : { repositoryRoot: head.repositoryRoot }),
    },
  );

  if (baselineEvidence.tool.version !== headEvidence.tool.version) {
    return Object.freeze({
      status: 'tool_version_mismatch',
      baselineToolVersion: baselineEvidence.tool.version,
      headToolVersion: headEvidence.tool.version,
    });
  }

  if (!sameRuleSet(baseline.ruleIds, head.ruleIds)) {
    return Object.freeze({
      status: 'rule_selection_changed',
      baselineRuleIds: Object.freeze([...baseline.ruleIds]),
      headRuleIds: Object.freeze([...head.ruleIds]),
    });
  }

  const toolVersion = headEvidence.tool.version;
  const ruleIds = Object.freeze([...head.ruleIds]);
  const selectedRuleIds = new Set(ruleIds);

  if (baselineEvidence.parseErrors.length > 0 || headEvidence.parseErrors.length > 0) {
    return Object.freeze({
      status: 'parse_errors',
      toolVersion,
      ruleIds,
      baselineParseErrors: baselineEvidence.parseErrors,
      headParseErrors: headEvidence.parseErrors,
    });
  }

  const baselineSuppressions = normalizeSuppressionInventory(
    baseline.suppressions,
    baseline.repositoryRoot,
    toolVersion,
    selectedRuleIds,
  );
  const headSuppressions = normalizeSuppressionInventory(
    head.suppressions,
    head.repositoryRoot,
    toolVersion,
    selectedRuleIds,
  );

  const baselineActive = indexActiveDiagnostics(baselineEvidence.diagnostics, toolVersion);
  const headActive = indexActiveDiagnostics(headEvidence.diagnostics, toolVersion);

  const newlySuppressed: FrameworkLintSuppressedDiagnostic[] = [];
  const resolvedWithoutSuppression: FrameworkLintResolvedDiagnostic[] = [];
  const unchangedSuppressions: FrameworkLintUnchangedSuppression[] = [];
  const ambiguous: FrameworkLintAmbiguousMatch[] = [];

  const recordAmbiguous = (
    path: string,
    ruleId: string,
    startLine: number | null,
    endLine: number | null,
    reason: AmbiguousSuppressionReason,
    baselineActiveCount: number,
    headActiveCount: number,
    baselineSuppressionCount: number,
    headSuppressionCount: number,
  ) => {
    ambiguous.push(
      Object.freeze({
        path,
        toolVersion,
        ruleId,
        startLine,
        endLine,
        reason,
        baselineActiveCount,
        headActiveCount,
        baselineSuppressionCount,
        headSuppressionCount,
      }),
    );
  };

  for (const diag of baselineActive.unlocated) {
    recordAmbiguous(
      diag.path,
      typeof diag.ruleId === 'string' ? diag.ruleId : 'eslint',
      diag.startLine,
      diag.endLine,
      'missing_location',
      1,
      0,
      0,
      0,
    );
  }

  const keys = new Set<string>([
    ...baselineActive.byKey.keys(),
    ...baselineSuppressions.keys(),
    ...headSuppressions.keys(),
  ]);

  for (const key of keys) {
    const baseAct = baselineActive.byKey.get(key) ?? [];
    const headAct = headActive.byKey.get(key) ?? [];
    const baseSup = baselineSuppressions.get(key) ?? [];
    const headSup = headSuppressions.get(key) ?? [];

    const sample = baseAct[0] ?? baseSup[0] ?? headSup[0]!;
    const path = sample.path;
    const ruleId = typeof sample.ruleId === 'string' ? sample.ruleId : 'eslint';
    const startLine = sample.startLine!;
    const endLine = sample.endLine!;

    if (baseAct.length > 0 && headAct.length === 0) {
      if (baseAct.length > 1) {
        recordAmbiguous(
          path,
          ruleId,
          startLine,
          endLine,
          'multiple_active_diagnostics',
          baseAct.length,
          headAct.length,
          baseSup.length,
          headSup.length,
        );
      } else if (headSup.length > 1 || baseSup.length > 1) {
        recordAmbiguous(
          path,
          ruleId,
          startLine,
          endLine,
          'duplicate_suppression_rows',
          baseAct.length,
          headAct.length,
          baseSup.length,
          headSup.length,
        );
      } else if (headSup.length === 1 && baseSup.length === 0) {
        const active = baseAct[0]!;
        const suppression = headSup[0]!;
        newlySuppressed.push(
          Object.freeze({
            path,
            toolVersion,
            ruleId,
            startLine,
            endLine,
            severity: active.severity,
            kind: suppression.kind,
            change: active.change,
          }),
        );
      } else if (headSup.length === 0 && baseSup.length === 0) {
        const active = baseAct[0]!;
        resolvedWithoutSuppression.push(
          Object.freeze({
            path,
            toolVersion,
            ruleId,
            startLine,
            endLine,
            severity: active.severity,
            change: active.change,
          }),
        );
      } else if (baseSup.length === 1 && headSup.length === 0) {
        recordAmbiguous(
          path,
          ruleId,
          startLine,
          endLine,
          'baseline_suppression_without_head_row',
          baseAct.length,
          headAct.length,
          baseSup.length,
          headSup.length,
        );
      } else {
        unchangedSuppressions.push(
          Object.freeze({
            path,
            toolVersion,
            ruleId,
            startLine,
            endLine,
            kind: headSup[0]!.kind,
          }),
        );
      }
      continue;
    }

    if (
      baseAct.length === 0 &&
      headAct.length === 0 &&
      (baseSup.length > 0 || headSup.length > 0)
    ) {
      if (baseSup.length > 1 || headSup.length > 1) {
        recordAmbiguous(
          path,
          ruleId,
          startLine,
          endLine,
          'duplicate_suppression_rows',
          0,
          0,
          baseSup.length,
          headSup.length,
        );
      } else if (baseSup.length === 1 && headSup.length === 1) {
        unchangedSuppressions.push(
          Object.freeze({
            path,
            toolVersion,
            ruleId,
            startLine,
            endLine,
            kind: headSup[0]!.kind,
          }),
        );
      }
    }
  }

  return Object.freeze({
    status: 'compared',
    toolVersion,
    ruleIds,
    source: combineSource(baselineEvidence.source, headEvidence.source),
    evidenceLevel: combineEvidenceLevel(baselineEvidence.evidenceLevel, headEvidence.evidenceLevel),
    newlySuppressed: Object.freeze(newlySuppressed),
    resolvedWithoutSuppression: Object.freeze(resolvedWithoutSuppression),
    unchangedSuppressions: Object.freeze(unchangedSuppressions),
    ambiguous: Object.freeze(ambiguous),
  });
}
