/**
 * Projects a trusted RecoveryGuard CI snapshot. The caller must authenticate and
 * normalize every source, establish the current review scope and independently
 * verify that each reproduced result correlates to its finding. This does not
 * ingest reports or establish their provenance.
 */
export {
  evaluatePipelineGuardEvidence as evaluateRecoveryGuardEvidence,
  pipelineGuardCiEvidenceText as recoveryGuardCiEvidenceText,
} from './pipeline-guard-evidence.js';
