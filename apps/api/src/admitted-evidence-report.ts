import {
  EvidenceRuntimeError,
  type ChangedFile,
  type EvidenceRuntime,
  type JsonEvidenceOrigin,
  type TrustedToolProvenance,
} from '@ctr/evidence';
import type { EvidenceArtifactBinding } from '@ctr/db';

export type AdmittedReportFormat =
  'junit' | 'lcov' | 'cobertura-xml' | 'eslint-json' | 'vitest-json';

/** The authenticated upload identity, enriched by the accepted admission record. */
export interface AdmittedReportBinding extends EvidenceArtifactBinding {
  readonly installationId: string;
  readonly repository: string;
  readonly repositoryId: string;
  readonly expiresAt: string;
}

/** One independently resolved server record. None of these fields come from report bytes. */
export interface TrustedReportSelection {
  readonly runId: string;
  readonly repository: string;
  readonly repositoryId: string;
  readonly installationId: string;
  readonly artifactId: string;
  readonly headSha: string;
  readonly format: AdmittedReportFormat;
  readonly origin: JsonEvidenceOrigin;
  readonly provenance: TrustedToolProvenance;
  readonly changedFilesHeadSha: string;
  readonly changedFiles: readonly ChangedFile[];
  readonly repositoryRoot?: string;
}

export interface AdmittedEvidenceReportInput {
  readonly binding: AdmittedReportBinding;
  readonly report: Uint8Array;
  readonly selections: readonly TrustedReportSelection[];
}

const SHA = /^[a-f0-9]{40}$/;
const ID = /^[1-9][0-9]{0,19}$/;
const REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const JUNIT_MAX_BYTES = 8 * 1024 * 1024;
const COVERAGE_MAX_BYTES = 16 * 1024 * 1024;
const TOOL_JSON_MAX_BYTES = 4 * 1024 * 1024;
const JSON_EVIDENCE_ORIGINS: readonly JsonEvidenceOrigin[] = [
  'caller_claimed',
  'model_inferred',
  'executed',
];

function invalid(): never {
  throw new EvidenceRuntimeError('invalid');
}

/** Internal engine adapter. The HTTP route and its SARIF schema are intentionally separate. */
export function createAdmittedEvidenceReportAdapter(runtime: Pick<EvidenceRuntime, 'ingest'>) {
  return async function ingestAdmittedReport(input: AdmittedEvidenceReportInput): Promise<void> {
    const { binding, report, selections } = input;
    if (
      !binding ||
      !report ||
      !(report instanceof Uint8Array) ||
      !Array.isArray(selections) ||
      selections.length !== 1
    )
      invalid();
    const {
      tenantId,
      installationId,
      repositoryId,
      repository,
      reviewRunId,
      artifactId,
      headSha,
      expiresAt,
    } = binding;
    if (
      typeof installationId !== 'string' ||
      !ID.test(installationId) ||
      typeof repositoryId !== 'string' ||
      !ID.test(repositoryId) ||
      typeof repository !== 'string' ||
      !REPOSITORY.test(repository) ||
      typeof reviewRunId !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(reviewRunId) ||
      typeof artifactId !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(artifactId) ||
      typeof headSha !== 'string' ||
      !SHA.test(headSha)
    )
      invalid();
    const selected = selections[0];
    if (!selected) invalid();
    const {
      runId: selectedRunId,
      repository: selectedRepository,
      repositoryId: selectedRepositoryId,
      installationId: selectedInstallationId,
      artifactId: selectedArtifactId,
      headSha: selectedHeadSha,
      changedFilesHeadSha,
      format,
      origin,
      provenance,
      changedFiles,
      repositoryRoot,
    } = selected;
    if (
      selectedRunId !== reviewRunId ||
      selectedRepository !== repository ||
      selectedRepositoryId !== repositoryId ||
      selectedInstallationId !== installationId ||
      selectedArtifactId !== artifactId ||
      selectedHeadSha !== headSha ||
      changedFilesHeadSha !== headSha ||
      !JSON_EVIDENCE_ORIGINS.includes(origin) ||
      !Array.isArray(changedFiles) ||
      changedFiles.length === 0
    )
      invalid();
    const maxBytes =
      format === 'junit'
        ? JUNIT_MAX_BYTES
        : format === 'lcov' || format === 'cobertura-xml'
          ? COVERAGE_MAX_BYTES
          : format === 'eslint-json' || format === 'vitest-json'
            ? TOOL_JSON_MAX_BYTES
            : 0;
    const byteLength = report.byteLength;
    if (maxBytes === 0 || byteLength < 1 || byteLength > maxBytes) invalid();

    const common = {
      binding: {
        tenantId,
        reviewRunId,
        artifactId,
        headSha,
      },
      expiresAt,
      provenance,
    };
    const rootOption = repositoryRoot ? { repositoryRoot } : undefined;
    if (format === 'junit') {
      await runtime.ingest({
        ...common,
        report: {
          kind: 'junit',
          bytes: report,
          changedFiles,
          ...(rootOption ? { options: rootOption } : {}),
        },
      });
    } else if (format === 'lcov' || format === 'cobertura-xml') {
      await runtime.ingest({
        ...common,
        report: {
          kind: 'coverage',
          bytes: report,
          changedFiles,
          options: {
            format,
            ...rootOption,
          },
        },
      });
    } else {
      await runtime.ingest({
        ...common,
        report: {
          kind: 'tool-json',
          bytes: report,
          changedFiles,
          options: {
            format,
            origin,
            ...rootOption,
          },
        },
      });
    }
  };
}
