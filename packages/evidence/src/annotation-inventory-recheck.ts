import {
  ingestCheckAnnotations,
  type AnnotationScope,
  type AnnotationUpload,
  type CheckAnnotationReader,
  type ReconciledCheckAnnotations,
} from './check-annotation-ingestion.js';
import { NormalizationError, type TrustedToolProvenance } from './sarif.js';

/**
 * A complete, revision-identified binding snapshot supplied by a trusted caller source.
 *
 * Caller revision guarantee: `revision` must change whenever scope, check-run IDs,
 * trusted provenance, uploads, unrelated-run attestations, or completeness change
 * for this inventory. This wrapper does not discover runs, make permission decisions,
 * or publish results.
 */
export interface AnnotationInventoryBinding {
  readonly revision: string;
  readonly scope: AnnotationScope;
  readonly complete: boolean;
  readonly checkRunIds: readonly number[];
  readonly uploads: readonly AnnotationUpload[];
  readonly toolProvenance: (appId: number, checkRunId: number) => TrustedToolProvenance;
}

/** Injected source of complete, revision-identified inventory snapshots. */
export interface AnnotationInventorySource {
  readBinding(signal?: AbortSignal): Promise<AnnotationInventoryBinding>;
}

export type AnnotationInventoryRecheckReason =
  | 'incomplete_snapshot'
  | 'invalid_binding'
  | 'source_unavailable'
  | 'revision_changed'
  | 'scope_changed';

export type AnnotationInventoryRecheckResult =
  | {
      readonly status: 'reconciled';
      readonly revision: string;
      readonly scope: AnnotationScope;
      readonly results: readonly ReconciledCheckAnnotations[];
    }
  | {
      readonly status: 'uncertain';
      readonly reason: AnnotationInventoryRecheckReason;
    };

const SHA = /^[a-f0-9]{40}$/;

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw signal.reason ?? new DOMException('The operation was aborted', 'AbortError');
  }
}

function captureScope(scope: AnnotationScope): AnnotationScope | null {
  if (
    !scope ||
    typeof scope !== 'object' ||
    !Number.isSafeInteger(scope.installationId) ||
    scope.installationId < 1 ||
    !Number.isSafeInteger(scope.repositoryId) ||
    scope.repositoryId < 1 ||
    typeof scope.headSha !== 'string' ||
    !SHA.test(scope.headSha)
  ) {
    return null;
  }
  return Object.freeze({
    installationId: scope.installationId,
    repositoryId: scope.repositoryId,
    headSha: scope.headSha,
  });
}

function sameScope(a: AnnotationScope, b: AnnotationScope): boolean {
  return (
    a.installationId === b.installationId &&
    a.repositoryId === b.repositoryId &&
    a.headSha === b.headSha
  );
}

function sameCheckRunIds(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

interface CapturedBinding {
  readonly revision: string;
  readonly scope: AnnotationScope;
  readonly checkRunIds: readonly number[];
  readonly uploads: readonly AnnotationUpload[];
  readonly toolProvenance: (appId: number, checkRunId: number) => TrustedToolProvenance;
}

type ReadBindingOutcome =
  | { readonly ok: true; readonly binding: CapturedBinding }
  | { readonly ok: false; readonly reason: AnnotationInventoryRecheckReason };

async function readCapturedBinding(
  source: AnnotationInventorySource,
  signal?: AbortSignal,
): Promise<ReadBindingOutcome> {
  throwIfAborted(signal);
  let raw: AnnotationInventoryBinding;
  try {
    raw = await source.readBinding(signal);
  } catch {
    throwIfAborted(signal);
    return { ok: false, reason: 'source_unavailable' };
  }
  throwIfAborted(signal);

  if (!raw || typeof raw !== 'object') {
    return { ok: false, reason: 'invalid_binding' };
  }
  if (typeof raw.revision !== 'string' || raw.revision.trim().length === 0) {
    return { ok: false, reason: 'invalid_binding' };
  }
  if (raw.complete !== true) {
    return { ok: false, reason: 'incomplete_snapshot' };
  }
  const scope = captureScope(raw.scope);
  if (!scope) {
    return { ok: false, reason: 'invalid_binding' };
  }
  if (!Array.isArray(raw.checkRunIds)) {
    return { ok: false, reason: 'invalid_binding' };
  }
  const checkRunIds = Object.freeze([...raw.checkRunIds]);
  if (
    new Set(checkRunIds).size !== checkRunIds.length ||
    checkRunIds.some((id) => !Number.isSafeInteger(id) || id < 1)
  ) {
    return { ok: false, reason: 'invalid_binding' };
  }
  if (!Array.isArray(raw.uploads) || typeof raw.toolProvenance !== 'function') {
    return { ok: false, reason: 'invalid_binding' };
  }

  return {
    ok: true,
    binding: Object.freeze({
      revision: raw.revision,
      scope,
      checkRunIds,
      uploads: raw.uploads,
      toolProvenance: raw.toolProvenance,
    }),
  };
}

/**
 * Guards the interval while `ingestCheckAnnotations` awaits sequential check-run reads.
 * Reads the caller's revision-identified binding before and after ingestion and returns
 * a usable reconciliation only when both observations are complete and describe the same
 * scope, revision, and check-run ID list.
 */
export async function ingestCheckAnnotationsWithInventoryRecheck(
  input: {
    readonly source: AnnotationInventorySource;
    readonly reader: CheckAnnotationReader;
  },
  signal?: AbortSignal,
): Promise<AnnotationInventoryRecheckResult> {
  throwIfAborted(signal);
  if (
    !input ||
    !input.source ||
    typeof input.source.readBinding !== 'function' ||
    !input.reader ||
    typeof input.reader.readAnnotations !== 'function'
  ) {
    throw new NormalizationError('invalid_input');
  }

  const initial = await readCapturedBinding(input.source, signal);
  if (!initial.ok) {
    return Object.freeze({ status: 'uncertain' as const, reason: initial.reason });
  }

  const results = await ingestCheckAnnotations(
    {
      scope: initial.binding.scope,
      reader: input.reader,
      checkRunIds: initial.binding.checkRunIds,
      uploads: initial.binding.uploads,
      complete: true,
      toolProvenance: initial.binding.toolProvenance,
    },
    signal,
  );

  const final = await readCapturedBinding(input.source, signal);
  if (!final.ok) {
    return Object.freeze({ status: 'uncertain' as const, reason: final.reason });
  }

  if (!sameScope(initial.binding.scope, final.binding.scope)) {
    return Object.freeze({ status: 'uncertain' as const, reason: 'scope_changed' as const });
  }
  if (
    initial.binding.revision !== final.binding.revision ||
    !sameCheckRunIds(initial.binding.checkRunIds, final.binding.checkRunIds)
  ) {
    return Object.freeze({ status: 'uncertain' as const, reason: 'revision_changed' as const });
  }

  return Object.freeze({
    status: 'reconciled' as const,
    revision: initial.binding.revision,
    scope: initial.binding.scope,
    results,
  });
}
