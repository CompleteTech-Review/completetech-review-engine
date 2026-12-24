import { normalizeCheckAnnotations, type CheckRunProvenance } from './check-annotations.js';
import {
  NormalizationError,
  type NormalizedSarif,
  type NormalizedSarifResult,
  type TrustedToolProvenance,
} from './sarif.js';

/** The authorization and source adapters must establish these values, not report contents. */
export interface AnnotationScope {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}

export interface CheckAnnotationRun extends AnnotationScope {
  readonly provenance: CheckRunProvenance;
  readonly annotations: unknown;
}

export interface AnnotationUpload extends AnnotationScope {
  readonly evidence: NormalizedSarif;
  /** Verified by the trusted upload source; absence means overlap is unknown. */
  readonly unrelatedCheckRuns?: readonly { readonly appId: number; readonly checkRunId: number }[];
}

/**
 * A complete, consistent view used for one evidence evaluation. The caller must obtain
 * both lists from trusted, authorized sources for the same scope, and rebuild the view
 * when uploads or annotations change. Partial or stale views cannot establish absence.
 */
export interface CheckAnnotationSnapshot {
  readonly scope: AnnotationScope;
  readonly complete: boolean;
  readonly runs: readonly CheckAnnotationRun[];
  readonly uploads: readonly AnnotationUpload[];
}

export interface ReconciledCheckAnnotations {
  readonly checkRun: { readonly appId: number; readonly checkRunId: number };
  readonly evidence: NormalizedSarif;
  /** Indexes into evidence.results. Only these can be counted in this snapshot. */
  readonly countable: readonly number[];
  /** Overlap or rule identity is not sufficiently established to count or discard. */
  readonly unresolved: readonly number[];
}

const MAX_RUNS = 100;
const MAX_UPLOADS = 100;
const MAX_RESULTS = 2000;
const SHA = /^[a-f0-9]{40}$/;

function validateScope(scope: AnnotationScope): void {
  if (
    !scope ||
    !Number.isSafeInteger(scope.installationId) ||
    scope.installationId < 1 ||
    !Number.isSafeInteger(scope.repositoryId) ||
    scope.repositoryId < 1 ||
    typeof scope.headSha !== 'string' ||
    !SHA.test(scope.headSha)
  )
    throw new NormalizationError('invalid_provenance');
}

function sameScope(a: AnnotationScope, b: AnnotationScope): boolean {
  return (
    a.installationId === b.installationId &&
    a.repositoryId === b.repositoryId &&
    a.headSha === b.headSha
  );
}

function key(result: NormalizedSarifResult): string {
  return JSON.stringify([
    result.path,
    result.startLine,
    result.endLine,
    result.message,
    result.severity,
  ]);
}

/**
 * Reconcile at evaluation time, not during independent uploads. Unknown overlap
 * and indistinguishable annotation identities are held unresolved. An upload source
 * may attest that a particular run is unrelated to that upload.
 */
export function reconcileCheckAnnotations(
  snapshot: CheckAnnotationSnapshot,
): readonly ReconciledCheckAnnotations[] {
  if (
    !snapshot ||
    snapshot.complete !== true ||
    !Array.isArray(snapshot.runs) ||
    !Array.isArray(snapshot.uploads) ||
    snapshot.runs.length > MAX_RUNS ||
    snapshot.uploads.length > MAX_UPLOADS
  )
    throw new NormalizationError('invalid_input');
  validateScope(snapshot.scope);
  let total = 0;
  for (const upload of snapshot.uploads) {
    validateScope(upload);
    if (
      !sameScope(snapshot.scope, upload) ||
      !upload.evidence ||
      upload.evidence.format !== 'sarif-2.1.0' ||
      !Array.isArray(upload.evidence.results)
    )
      throw new NormalizationError('invalid_provenance');
    if (
      upload.unrelatedCheckRuns !== undefined &&
      (!Array.isArray(upload.unrelatedCheckRuns) ||
        upload.unrelatedCheckRuns.length > MAX_RUNS ||
        upload.unrelatedCheckRuns.some(
          (run: { readonly appId: number; readonly checkRunId: number }) =>
            !run ||
            !Number.isSafeInteger(run.appId) ||
            run.appId < 1 ||
            !Number.isSafeInteger(run.checkRunId) ||
            run.checkRunId < 1,
        ))
    )
      throw new NormalizationError('invalid_provenance');
    total += upload.evidence.results.length;
    if (total > MAX_RESULTS) throw new NormalizationError('size_limit');
    for (const result of upload.evidence.results) {
      if (
        !result ||
        typeof result.path !== 'string' ||
        typeof result.message !== 'string' ||
        !Number.isSafeInteger(result.startLine) ||
        !Number.isSafeInteger(result.endLine) ||
        !['high', 'medium', 'low', 'info'].includes(result.severity)
      )
        throw new NormalizationError('invalid_input');
    }
  }
  const runIds = new Set<string>();
  const entries = snapshot.runs.map((run) => {
    validateScope(run);
    if (!sameScope(snapshot.scope, run)) throw new NormalizationError('invalid_provenance');
    const normalized = normalizeCheckAnnotations(run.annotations, run.provenance);
    const runId = `${normalized.checkRun.appId}:${normalized.checkRun.checkRunId}`;
    if (runIds.has(runId)) throw new NormalizationError('invalid_input');
    runIds.add(runId);
    total += normalized.evidence.results.length;
    if (total > MAX_RESULTS) throw new NormalizationError('size_limit');
    const ambiguousUpload = snapshot.uploads.some(
      (upload) =>
        !upload.unrelatedCheckRuns?.some(
          (candidate) =>
            candidate.appId === normalized.checkRun.appId &&
            candidate.checkRunId === normalized.checkRun.checkRunId,
        ),
    );
    return { normalized, ambiguousUpload };
  });
  // Compare eligible annotations only. An upload-ambiguous occurrence cannot
  // prevent an independently eligible occurrence from being counted. Identical
  // eligible annotations may represent distinct rules: hold them rather than
  // discard any or select a representative without verified identity.
  const eligibleCounts = new Map<string, number>();
  for (const entry of entries) {
    if (!entry.ambiguousUpload)
      for (const result of entry.normalized.evidence.results) {
        const identity = key(result);
        eligibleCounts.set(identity, (eligibleCounts.get(identity) ?? 0) + 1);
      }
  }
  return Object.freeze(
    entries.map(({ normalized, ambiguousUpload }) => {
      const countable: number[] = [];
      const unresolved: number[] = [];
      normalized.evidence.results.forEach((result, index) => {
        if (ambiguousUpload || eligibleCounts.get(key(result)) !== 1) unresolved.push(index);
        else countable.push(index);
      });
      return Object.freeze({
        checkRun: normalized.checkRun,
        evidence: normalized.evidence,
        countable: Object.freeze(countable),
        unresolved: Object.freeze(unresolved),
      });
    }),
  );
}

/** Structural interface implemented by @ctr/github-app's repository-scoped client. */
export interface CheckAnnotationReader {
  readAnnotations(
    id: number,
    headSha: string,
    signal?: AbortSignal,
  ): Promise<
    AnnotationScope & {
      readonly appId: number;
      readonly checkRunId: number;
      readonly annotations: readonly unknown[];
    }
  >;
}

/**
 * Reads known runs and reconciles them with a caller-provided upload snapshot.
 * The caller authorizes scope and IDs, resolves trusted tool provenance, and must
 * ensure that the complete snapshot covers all relevant sources and stays current.
 * This function does not discover runs, persist evidence or establish consistency.
 */
export async function ingestCheckAnnotations(
  input: {
    readonly scope: AnnotationScope;
    readonly reader: CheckAnnotationReader;
    readonly checkRunIds: readonly number[];
    readonly uploads: readonly AnnotationUpload[];
    readonly complete: boolean;
    readonly toolProvenance: (appId: number, checkRunId: number) => TrustedToolProvenance;
  },
  signal?: AbortSignal,
): Promise<readonly ReconciledCheckAnnotations[]> {
  if (!input) throw new NormalizationError('invalid_input');
  validateScope(input.scope);
  if (
    input.complete !== true ||
    !Array.isArray(input.checkRunIds) ||
    input.checkRunIds.length > MAX_RUNS ||
    new Set(input.checkRunIds).size !== input.checkRunIds.length ||
    input.checkRunIds.some((id) => !Number.isSafeInteger(id) || id < 1) ||
    !input.reader ||
    typeof input.reader.readAnnotations !== 'function' ||
    typeof input.toolProvenance !== 'function'
  )
    throw new NormalizationError('invalid_input');
  const runs: CheckAnnotationRun[] = [];
  let totalAnnotations = 0;
  let totalBytes = 0;
  for (const id of input.checkRunIds) {
    const read = await input.reader.readAnnotations(id, input.scope.headSha, signal);
    if (
      !read ||
      !sameScope(input.scope, read) ||
      read.checkRunId !== id ||
      !Number.isSafeInteger(read.appId) ||
      read.appId < 1
    )
      throw new NormalizationError('invalid_provenance');
    if (!Array.isArray(read.annotations)) throw new NormalizationError('invalid_input');
    totalAnnotations += read.annotations.length;
    if (totalAnnotations > MAX_RESULTS) throw new NormalizationError('size_limit');
    try {
      totalBytes += Buffer.byteLength(JSON.stringify(read.annotations));
    } catch {
      throw new NormalizationError('invalid_input');
    }
    if (totalBytes > 2 * 1024 * 1024) throw new NormalizationError('size_limit');
    runs.push({
      ...input.scope,
      annotations: read.annotations,
      provenance: { ...input.toolProvenance(read.appId, id), appId: read.appId, checkRunId: id },
    });
  }
  return reconcileCheckAnnotations({
    scope: input.scope,
    complete: input.complete,
    runs,
    uploads: input.uploads,
  });
}
