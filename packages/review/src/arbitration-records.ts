import { z } from 'zod';
import {
  compareCodepoints,
  evaluateWorkflowConsensus,
  type WorkflowConsensusInput,
  type WorkflowConsensusResult,
} from '@ctr/core';
import {
  arbitrateOfflineFinding,
  type OfflineArbitrationDecision,
  type OfflineArbitrationInput,
} from './offline-arbitration.js';

const identity = z
  .string()
  .min(1)
  .refine((value) => value === value.trim());
const scopeSchema = z.strictObject({
  tenantId: identity,
  runId: identity,
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
});
const evidenceSchema = scopeSchema.extend({ findingId: identity, ref: identity });
export interface ArbitrationBatch {
  tenantId: string;
  runId: string;
  headSha: string;
  findings: Array<{
    consensus: WorkflowConsensusInput;
    producerVendor: string;
    evidence: Array<z.infer<typeof evidenceSchema>>;
    verifier?: OfflineArbitrationInput['verifier'];
  }>;
}
export interface ArbitrationRecord {
  tenantId: string;
  runId: string;
  headSha: string;
  findingId: string;
  evidenceRefs: string[];
  assessment: {
    consensus: WorkflowConsensusInput;
    producerVendor: string;
    verifier?: OfflineArbitrationInput['verifier'];
  };
  consensus: WorkflowConsensusResult;
  arbitration?: OfflineArbitrationDecision;
}
export type ArbitrationRecorder = (
  records: readonly ArbitrationRecord[],
) => Promise<'recorded' | 'replayed' | 'conflict'>;
export type ArbitrationBatchResult =
  | { status: 'complete'; records: ArbitrationRecord[] }
  | { status: 'incomplete'; reason: 'conflict' | 'recording_failed' };

/** Caller authenticates scope, votes and evidence; recorder atomically compares or retains the entire batch. */
export async function evaluateAndRecordArbitration(
  input: ArbitrationBatch,
  record: ArbitrationRecorder,
): Promise<ArbitrationBatchResult> {
  const scope = scopeSchema.parse({
    tenantId: input.tenantId,
    runId: input.runId,
    headSha: input.headSha,
  });
  if (!Array.isArray(input.findings) || input.findings.length === 0)
    throw new Error('Empty arbitration batch');
  const seen = new Set<string>();
  const records = input.findings
    .map((entry): ArbitrationRecord => {
      const { finding } = entry.consensus;
      identity.parse(finding.id);
      if (finding.headSha !== scope.headSha || seen.has(finding.id))
        throw new Error('Invalid finding scope or duplicate');
      seen.add(finding.id);
      const evidence = z.array(evidenceSchema).min(1).parse(entry.evidence);
      const refs = new Set<string>();
      for (const item of evidence) {
        if (
          item.tenantId !== scope.tenantId ||
          item.runId !== scope.runId ||
          item.headSha !== scope.headSha ||
          item.findingId !== finding.id ||
          refs.has(item.ref)
        )
          throw new Error('Invalid evidence scope or duplicate');
        refs.add(item.ref);
      }
      if (entry.verifier && !refs.has(entry.verifier.evidenceRef))
        throw new Error('Verifier evidence not supplied');
      const consensus = evaluateWorkflowConsensus(entry.consensus);
      const canonicalInput = {
        ...entry.consensus,
        node: {
          ...entry.consensus.node,
          dependsOn: [...entry.consensus.node.dependsOn].sort(compareCodepoints),
        },
        roster: [...entry.consensus.roster].sort((a, b) =>
          compareCodepoints(a.predecessorId, b.predecessorId),
        ),
        votes: consensus.votes,
      };
      const hasDissent = consensus.votes.some((vote) => vote.vote === 'disagree');
      const arbitration = hasDissent
        ? arbitrateOfflineFinding({
            finding: {
              id: finding.id,
              agentId: finding.agentId,
              headSha: finding.headSha,
              severity: finding.severity,
              evidenceLevel: finding.evidenceLevel,
              status: finding.status,
            },
            producerVendor: entry.producerVendor,
            votes: consensus.votes.map(({ predecessorId: _id, ...vote }) => vote),
            ...(entry.verifier === undefined ? {} : { verifier: entry.verifier }),
          })
        : undefined;
      return {
        ...scope,
        findingId: finding.id,
        evidenceRefs: [...refs].sort(compareCodepoints),
        assessment: {
          consensus: canonicalInput,
          producerVendor: entry.producerVendor,
          ...(entry.verifier === undefined ? {} : { verifier: entry.verifier }),
        },
        consensus,
        ...(arbitration === undefined ? {} : { arbitration }),
      };
    })
    .sort((a, b) => compareCodepoints(a.findingId, b.findingId));
  try {
    const result = await record(structuredClone(records));
    if (result === 'conflict') return { status: 'incomplete', reason: 'conflict' };
    if (result !== 'recorded' && result !== 'replayed')
      return { status: 'incomplete', reason: 'recording_failed' };
    return { status: 'complete', records };
  } catch {
    return { status: 'incomplete', reason: 'recording_failed' };
  }
}
