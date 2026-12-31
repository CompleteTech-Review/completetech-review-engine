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
      selections.length !== 1 ||
      typeof binding.installationId !== 'string' ||
      !ID.test(binding.installationId) ||
      typeof binding.repositoryId !== 'string' ||
      !ID.test(binding.repositoryId) ||
      typeof binding.repository !== 'string' ||
      !REPOSITORY.test(binding.repository) ||
      typeof binding.reviewRunId !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(binding.reviewRunId) ||
      typeof binding.artifactId !== 'string' ||
      !/^[0-9a-f-]{36}$/.test(binding.artifactId) ||
      typeof binding.headSha !== 'string' ||
      !SHA.test(binding.headSha)
    )
      invalid();
    const selected = selections[0];
    if (
      !selected ||
      selected.runId !== binding.reviewRunId ||
      selected.repository !== binding.repository ||
      selected.repositoryId !== binding.repositoryId ||
      selected.installationId !== binding.installationId ||
      selected.artifactId !== binding.artifactId ||
      selected.headSha !== binding.headSha ||
      selected.changedFilesHeadSha !== binding.headSha ||
      !JSON_EVIDENCE_ORIGINS.includes(selected.origin) ||
      !Array.isArray(selected.changedFiles) ||
      selected.changedFiles.length === 0
    )
      invalid();
    const maxBytes =
      selected.format === 'junit'
        ? JUNIT_MAX_BYTES
        : selected.format === 'lcov' || selected.format === 'cobertura-xml'
          ? COVERAGE_MAX_BYTES
          : selected.format === 'eslint-json' || selected.format === 'vitest-json'
            ? TOOL_JSON_MAX_BYTES
            : 0;
    if (maxBytes === 0 || report.byteLength < 1 || report.byteLength > maxBytes) invalid();

    const common = {
      binding: {
        tenantId: binding.tenantId,
        reviewRunId: binding.reviewRunId,
        artifactId: binding.artifactId,
        headSha: binding.headSha,
      },
      expiresAt: binding.expiresAt,
      provenance: selected.provenance,
    };
    if (selected.format === 'junit') {
      await runtime.ingest({
        ...common,
        report: {
          kind: 'junit',
          bytes: report,
          changedFiles: selected.changedFiles,
          ...(selected.repositoryRoot
            ? { options: { repositoryRoot: selected.repositoryRoot } }
            : {}),
        },
      });
    } else if (selected.format === 'lcov' || selected.format === 'cobertura-xml') {
      await runtime.ingest({
        ...common,
        report: {
          kind: 'coverage',
          bytes: report,
          changedFiles: selected.changedFiles,
          options: {
            format: selected.format,
            ...(selected.repositoryRoot ? { repositoryRoot: selected.repositoryRoot } : {}),
          },
        },
      });
    } else {
      await runtime.ingest({
        ...common,
        report: {
          kind: 'tool-json',
          bytes: report,
          changedFiles: selected.changedFiles,
          options: {
            format: selected.format,
            origin: selected.origin,
            ...(selected.repositoryRoot ? { repositoryRoot: selected.repositoryRoot } : {}),
          },
        },
      });
    }
  };
}
