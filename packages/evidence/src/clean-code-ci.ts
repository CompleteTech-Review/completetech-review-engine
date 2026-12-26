import type { AnnotationScope } from './check-annotation-ingestion.js';
import {
  normalizeSarif,
  NormalizationError,
  type NormalizedSarif,
  type TrustedToolProvenance,
} from './sarif.js';

export interface CleanCodeCiReport extends AnnotationScope {
  readonly provenance: TrustedToolProvenance;
  readonly content: Uint8Array;
}

/** The caller must authenticate the source and establish all scope and tool identities. */
export function importCleanCodeCi(input: {
  readonly scope: AnnotationScope;
  readonly reports: readonly CleanCodeCiReport[];
}): { readonly status: 'available' | 'unavailable'; readonly reports: readonly NormalizedSarif[] } {
  const validScope = (scope: AnnotationScope) =>
    scope &&
    Number.isSafeInteger(scope.installationId) &&
    scope.installationId > 0 &&
    Number.isSafeInteger(scope.repositoryId) &&
    scope.repositoryId > 0 &&
    typeof scope.headSha === 'string' &&
    /^[a-f0-9]{40}$/.test(scope.headSha);
  if (!input || !validScope(input.scope) || !Array.isArray(input.reports))
    throw new NormalizationError('invalid_input');
  if (input.reports.length > 100) throw new NormalizationError('size_limit');
  let bytes = 0;
  const reports: NormalizedSarif[] = [];
  for (const report of input.reports) {
    if (
      !validScope(report) ||
      report.installationId !== input.scope.installationId ||
      report.repositoryId !== input.scope.repositoryId ||
      report.headSha !== input.scope.headSha ||
      !report.provenance ||
      !['clippy', 'golangci-lint', 'sonarqube-import', 'sonarcloud-import'].includes(
        report.provenance.toolName,
      ) ||
      report.provenance.tier !== 1
    )
      throw new NormalizationError('invalid_provenance');
    if (!(report.content instanceof Uint8Array)) throw new NormalizationError('invalid_input');
    bytes += report.content.byteLength;
    if (bytes > 4 * 1024 * 1024) throw new NormalizationError('size_limit');
    reports.push(normalizeSarif(report.content, report.provenance));
  }
  return Object.freeze({
    status: reports.length ? 'available' : 'unavailable',
    reports: Object.freeze(reports),
  });
}
