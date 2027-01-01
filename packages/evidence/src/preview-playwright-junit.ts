import { normalizeJunit, type NormalizedTestCase } from './junit.js';
import type { ChangedFile } from './changed-lines.js';
import { NormalizationError, type TrustedToolProvenance } from './sarif.js';

export interface PreviewPlaywrightScope {
  readonly installationId: number;
  readonly repositoryId: number;
  readonly headSha: string;
}

/** Identity independently confirmed by the caller at the customer preview boundary. */
export interface ConfirmedCustomerPreview extends PreviewPlaywrightScope {
  readonly confirmed: true;
  readonly previewId: string;
}

export interface PreviewPlaywrightJunitInput {
  readonly reportBytes: Uint8Array;
  readonly target: ConfirmedCustomerPreview | null | undefined;
  /** Review scope is supplied independently from both target identity and report bytes. */
  readonly reviewedScope: PreviewPlaywrightScope;
  /** Trusted execution provenance is resolved independently from report content. */
  readonly provenance: TrustedToolProvenance;
  readonly changedFiles: readonly ChangedFile[];
  readonly execution: 'completed' | 'interrupted';
}

export interface PreviewPlaywrightCase {
  readonly name: string;
  /** Preserves JUnit classname, which commonly carries Playwright project identity. */
  readonly classname: string | null;
  readonly status: NormalizedTestCase['status'];
  readonly path: string | null;
  readonly line: number | null;
}

export interface PreviewPlaywrightJunitProjection {
  readonly format: 'playwright-junit';
  readonly tier: 2;
  readonly tool: { readonly name: string; readonly version: string };
  readonly execution: 'completed' | 'interrupted';
  readonly status: 'passed' | 'failed' | 'incomplete';
  readonly summary: Readonly<{
    tests: number;
    passed: number;
    failed: number;
    error: number;
    skipped: number;
  }>;
  readonly cases: readonly PreviewPlaywrightCase[];
}

function validScope(scope: unknown): scope is PreviewPlaywrightScope {
  if (!scope || typeof scope !== 'object') return false;
  const candidate = scope as Partial<PreviewPlaywrightScope>;
  return (
    Number.isSafeInteger(candidate.installationId) &&
    (candidate.installationId as number) > 0 &&
    Number.isSafeInteger(candidate.repositoryId) &&
    (candidate.repositoryId as number) > 0 &&
    typeof candidate.headSha === 'string' &&
    /^[a-f0-9]{40}$/u.test(candidate.headSha)
  );
}

/**
 * Normalizes synthetic Playwright JUnit against independently supplied target,
 * reviewed scope and Tier 2 provenance. This adapter performs no execution,
 * target authorization, upload or evidence promotion.
 */
export function normalizePreviewPlaywrightJunit(
  input: PreviewPlaywrightJunitInput,
): PreviewPlaywrightJunitProjection {
  if (!input || typeof input !== 'object') throw new NormalizationError('invalid_input');

  // Bind target evidence before touching reportBytes, so stale or absent targets
  // cannot cause report parsing or be mistaken for usable evidence.
  const { target, reviewedScope } = input;
  if (
    !target ||
    target.confirmed !== true ||
    typeof target.previewId !== 'string' ||
    target.previewId.length === 0 ||
    target.previewId.length > 512 ||
    target.previewId.trim() !== target.previewId ||
    !validScope(target) ||
    !validScope(reviewedScope) ||
    target.installationId !== reviewedScope.installationId ||
    target.repositoryId !== reviewedScope.repositoryId ||
    target.headSha !== reviewedScope.headSha
  ) {
    throw new NormalizationError('invalid_input');
  }
  if (input.execution !== 'completed' && input.execution !== 'interrupted')
    throw new NormalizationError('invalid_input');
  if (!input.provenance || input.provenance.tier !== 2)
    throw new NormalizationError('invalid_provenance');

  const normalized = normalizeJunit(input.reportBytes, input.provenance, input.changedFiles);
  const summary = Object.freeze({
    tests: normalized.summary.tests,
    passed: normalized.summary.passed,
    failed: normalized.summary.failed,
    error: normalized.summary.error,
    skipped: normalized.summary.skipped,
  });
  const status =
    input.execution === 'interrupted'
      ? 'incomplete'
      : summary.failed > 0 || summary.error > 0
        ? 'failed'
        : 'passed';
  const cases = Object.freeze(
    normalized.testCases.map((test) =>
      Object.freeze({
        name: test.name,
        classname: test.classname,
        status: test.status,
        path: test.path,
        line: test.line,
      }),
    ),
  );
  return Object.freeze({
    format: 'playwright-junit',
    tier: 2,
    tool: Object.freeze({ name: normalized.tool.name, version: normalized.tool.version }),
    execution: input.execution,
    status,
    summary,
    cases,
  });
}
