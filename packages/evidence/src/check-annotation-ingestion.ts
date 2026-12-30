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

function captureScope(scope: AnnotationScope): AnnotationScope {
  if (!scope || typeof scope !== 'object') throw new NormalizationError('invalid_provenance');
  const captured = {
    installationId: scope.installationId,
    repositoryId: scope.repositoryId,
    headSha: scope.headSha,
  };
  validateScope(captured);
  return Object.freeze(captured);
}

function snapshotUploads(
  scope: AnnotationScope,
  uploads: readonly AnnotationUpload[],
): { readonly uploads: readonly AnnotationUpload[]; readonly totalResults: number } {
  if (!Array.isArray(uploads) || uploads.length > MAX_UPLOADS)
    throw new NormalizationError('invalid_input');
  let totalResults = 0;
  const capturedUploads: AnnotationUpload[] = [];
  for (const upload of uploads) {
    if (!upload || typeof upload !== 'object') throw new NormalizationError('invalid_provenance');
    const uploadScope = captureScope(upload);
    if (!sameScope(scope, uploadScope)) throw new NormalizationError('invalid_provenance');
    const evidence = upload.evidence;
    if (!evidence || evidence.format !== 'sarif-2.1.0' || !Array.isArray(evidence.results))
      throw new NormalizationError('invalid_provenance');
    const rawUnrelated = upload.unrelatedCheckRuns;
    let unrelatedCheckRuns:
      readonly { readonly appId: number; readonly checkRunId: number }[] | undefined;
    if (rawUnrelated !== undefined) {
      if (!Array.isArray(rawUnrelated) || rawUnrelated.length > MAX_RUNS)
        throw new NormalizationError('invalid_provenance');
      unrelatedCheckRuns = Object.freeze(
        rawUnrelated.map((run) => {
          if (
            !run ||
            typeof run !== 'object' ||
            !Number.isSafeInteger(run.appId) ||
            run.appId < 1 ||
            !Number.isSafeInteger(run.checkRunId) ||
            run.checkRunId < 1
          )
            throw new NormalizationError('invalid_provenance');
          return Object.freeze({ appId: run.appId, checkRunId: run.checkRunId });
        }),
      );
    }
    totalResults += evidence.results.length;
    if (totalResults > MAX_RESULTS) throw new NormalizationError('size_limit');
    const results = evidence.results.map((result: NormalizedSarifResult) => {
      if (
        !result ||
        typeof result !== 'object' ||
        typeof result.path !== 'string' ||
        typeof result.message !== 'string' ||
        !Number.isSafeInteger(result.startLine) ||
        !Number.isSafeInteger(result.endLine) ||
        !['high', 'medium', 'low', 'info'].includes(result.severity)
      )
        throw new NormalizationError('invalid_input');
      return Object.freeze({
        ruleId: result.ruleId,
        message: result.message,
        severity: result.severity,
        path: result.path,
        startLine: result.startLine,
        endLine: result.endLine,
      });
    });
    const tool = evidence.tool
      ? Object.freeze({ name: evidence.tool.name, version: evidence.tool.version })
      : evidence.tool;
    capturedUploads.push(
      Object.freeze({
        installationId: scope.installationId,
        repositoryId: scope.repositoryId,
        headSha: scope.headSha,
        evidence: Object.freeze({
          format: evidence.format,
          source: evidence.source,
          evidenceLevel: evidence.evidenceLevel,
          tier: evidence.tier,
          tool,
          results: Object.freeze(results),
        }),
        ...(unrelatedCheckRuns !== undefined ? { unrelatedCheckRuns } : {}),
      }),
    );
  }
  return { uploads: Object.freeze(capturedUploads), totalResults };
}

function detachAnnotations(annotations: readonly unknown[]): {
  readonly annotations: readonly unknown[];
  readonly bytes: number;
} {
  let serialized: string;
  try {
    serialized = JSON.stringify(annotations);
  } catch {
    throw new NormalizationError('invalid_input');
  }
  if (typeof serialized !== 'string') throw new NormalizationError('invalid_input');
  const bytes = Buffer.byteLength(serialized);
  if (bytes > 2 * 1024 * 1024) throw new NormalizationError('size_limit');
  return { annotations: Object.freeze(JSON.parse(serialized) as unknown[]), bytes };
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
    snapshot.runs.length > MAX_RUNS
  )
    throw new NormalizationError('invalid_input');
  const scope = captureScope(snapshot.scope);
  const { uploads, totalResults } = snapshotUploads(scope, snapshot.uploads);
  let total = totalResults;
  const runIds = new Set<string>();
  const entries = snapshot.runs.map((run) => {
    validateScope(run);
    if (!sameScope(scope, run)) throw new NormalizationError('invalid_provenance');
    const normalized = normalizeCheckAnnotations(run.annotations, run.provenance);
    const runId = `${normalized.checkRun.appId}:${normalized.checkRun.checkRunId}`;
    if (runIds.has(runId)) throw new NormalizationError('invalid_input');
    runIds.add(runId);
    total += normalized.evidence.results.length;
    if (total > MAX_RESULTS) throw new NormalizationError('size_limit');
    const ambiguousUpload = uploads.some(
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

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError');
  }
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
  throwIfAborted(signal);
  if (!input) throw new NormalizationError('invalid_input');
  const scope = captureScope(input.scope);
  if (
    input.complete !== true ||
    !Array.isArray(input.checkRunIds) ||
    input.checkRunIds.length > MAX_RUNS ||
    !input.reader ||
    typeof input.reader.readAnnotations !== 'function' ||
    typeof input.toolProvenance !== 'function'
  )
    throw new NormalizationError('invalid_input');
  const checkRunIds = Object.freeze([...input.checkRunIds]);
  if (
    new Set(checkRunIds).size !== checkRunIds.length ||
    checkRunIds.some((id) => !Number.isSafeInteger(id) || id < 1)
  )
    throw new NormalizationError('invalid_input');
  const reader = input.reader;
  const readAnnotations = reader.readAnnotations;
  const toolProvenance = input.toolProvenance;
  const { uploads } = snapshotUploads(scope, input.uploads);
  const runs: CheckAnnotationRun[] = [];
  let totalAnnotations = 0;
  let totalBytes = 0;
  for (const id of checkRunIds) {
    throwIfAborted(signal);
    const read = await readAnnotations.call(reader, id, scope.headSha, signal);
    throwIfAborted(signal);
    if (!read || typeof read !== 'object') throw new NormalizationError('invalid_provenance');
    const readScope = captureScope(read);
    const readAppId = read.appId;
    const readCheckRunId = read.checkRunId;
    if (
      !sameScope(scope, readScope) ||
      readCheckRunId !== id ||
      !Number.isSafeInteger(readAppId) ||
      readAppId < 1
    )
      throw new NormalizationError('invalid_provenance');
    const rawAnnotations = read.annotations;
    if (!Array.isArray(rawAnnotations)) throw new NormalizationError('invalid_input');
    totalAnnotations += rawAnnotations.length;
    if (totalAnnotations > MAX_RESULTS) throw new NormalizationError('size_limit');
    const detached = detachAnnotations(rawAnnotations);
    totalBytes += detached.bytes;
    if (totalBytes > 2 * 1024 * 1024) throw new NormalizationError('size_limit');
    const rawProvenance = toolProvenance(readAppId, id);
    throwIfAborted(signal);
    const provenance: CheckRunProvenance = Object.freeze({
      toolName: rawProvenance.toolName,
      toolVersion: rawProvenance.toolVersion,
      tier: rawProvenance.tier,
      appId: readAppId,
      checkRunId: id,
    });
    runs.push(
      Object.freeze({
        installationId: scope.installationId,
        repositoryId: scope.repositoryId,
        headSha: scope.headSha,
        annotations: detached.annotations,
        provenance,
      }),
    );
  }
  throwIfAborted(signal);
  const reconciled = reconcileCheckAnnotations({
    scope,
    complete: true,
    runs,
    uploads,
  });
  throwIfAborted(signal);
  return reconciled;
}
