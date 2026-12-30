/** Composes offline schema and producer checks into a staged rollout report. */
import {
  compareStructuredLogContracts,
  type StructuredLogContractInventory,
  type StructuredLogSchemaDeltaDiagnostic,
} from './structured-log-schema-delta.js';
import {
  compareLogProducerCompatibility,
  type LogProducerCompatibilityDiagnostic,
} from './log-producer-compatibility.js';

export const STRUCTURED_LOG_ROLLOUT_VERSION = '1.0.0';

export interface StructuredLogRolloutInput {
  readonly before: StructuredLogContractInventory;
  readonly after: StructuredLogContractInventory;
}

type ReaderDiagnostic = Exclude<StructuredLogSchemaDeltaDiagnostic, { code: 'inconclusive' }> & {
  readonly direction: 'earlier-reader-against-later-emissions';
  readonly beforeVersion: string;
  readonly afterVersion: string;
};
type ProducerDiagnostic = Exclude<LogProducerCompatibilityDiagnostic, { code: 'inconclusive' }> & {
  readonly direction: 'earlier-producer-against-later-contract';
  readonly beforeVersion: string;
  readonly afterVersion: string;
};

export interface StructuredLogRolloutResult {
  readonly validatorVersion: typeof STRUCTURED_LOG_ROLLOUT_VERSION;
  readonly beforeVersion: string;
  readonly afterVersion: string;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceCeiling: 'static_tool';
  readonly readerCompatibility: {
    readonly direction: 'earlier-reader-against-later-emissions';
    readonly inventoryCoverage: 'complete' | 'incomplete';
    readonly diagnostics: readonly (
      | ReaderDiagnostic
      | {
          readonly code: 'inconclusive';
          readonly direction: 'earlier-reader-against-later-emissions';
          readonly beforeVersion: string;
          readonly afterVersion: string;
        }
    )[];
  };
  readonly producerCompatibility: {
    readonly direction: 'earlier-producer-against-later-contract';
    readonly inventoryCoverage: 'complete' | 'incomplete';
    readonly diagnostics: readonly (
      | ProducerDiagnostic
      | {
          readonly code: 'inconclusive';
          readonly direction: 'earlier-producer-against-later-contract';
          readonly beforeVersion: string;
          readonly afterVersion: string;
        }
    )[];
  };
}

/** Compare bounded, caller-supplied inventories without inspecting log payloads or runtime health. */
export function assessStructuredLogRollout(
  input: StructuredLogRolloutInput,
): StructuredLogRolloutResult {
  const reader = compareStructuredLogContracts(input);
  const producer = compareLogProducerCompatibility(input);
  const readerDirection = 'earlier-reader-against-later-emissions' as const;
  const producerDirection = 'earlier-producer-against-later-contract' as const;
  const readerDiagnostics = reader.diagnostics.map((diagnostic) => ({
    ...diagnostic,
    direction: readerDirection,
    beforeVersion: reader.beforeVersion,
    afterVersion: reader.afterVersion,
  }));
  const producerDiagnostics = producer.diagnostics.map((diagnostic) => ({
    ...diagnostic,
    direction: producerDirection,
    beforeVersion: producer.beforeVersion,
    afterVersion: producer.afterVersion,
  }));

  return {
    validatorVersion: STRUCTURED_LOG_ROLLOUT_VERSION,
    beforeVersion: reader.beforeVersion,
    afterVersion: reader.afterVersion,
    status:
      reader.status === 'complete' && producer.status === 'complete' ? 'complete' : 'inconclusive',
    evidenceCeiling: 'static_tool',
    readerCompatibility: {
      direction: readerDirection,
      inventoryCoverage: reader.status === 'complete' ? 'complete' : 'incomplete',
      diagnostics: readerDiagnostics,
    },
    producerCompatibility: {
      direction: producerDirection,
      inventoryCoverage: producer.status === 'complete' ? 'complete' : 'incomplete',
      diagnostics: producerDiagnostics,
    },
  };
}
