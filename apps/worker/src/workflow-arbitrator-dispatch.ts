import { compareCodepoints } from '@ctr/core';
import { arbitrateOfflineFinding, type OfflineArbitrationDecision } from '@ctr/review';
import type { WorkflowNodeHandlers } from './workflow-node-dispatch.js';

export interface WorkflowArbitratorSources {
  /** Direct predecessor node ID supplying the disputed finding and producer vendor. */
  readonly findingNodeId: string;
  /** Direct predecessor node IDs supplying votes for the disputed finding. */
  readonly voteNodeIds: readonly string[];
  /** Optional direct predecessor node ID supplying verifier evidence. */
  readonly verifierNodeId?: string;
}

export interface WorkflowArbitratorOptions {
  /** Configured arbitrator identity from the trusted run configuration. */
  readonly arbitrator: {
    readonly agent: string;
    readonly manifestVersion: string;
  };
  /** Expected pinned commit SHA for the run (40 lowercase hex characters). */
  readonly headSha: string;
  /** Explicit trusted mapping from direct predecessor node IDs to arbitration inputs. */
  readonly sources: WorkflowArbitratorSources;
}

export interface WorkflowArbitratorOutput {
  readonly arbitrator: {
    readonly agent: string;
    readonly manifestVersion: string;
  };
  readonly headSha: string;
  readonly decision: OfflineArbitrationDecision;
  readonly evidenceRefs: readonly string[];
  /** True when the arbitration decision requires unresolved human review. */
  readonly unresolvedHumanReview: boolean;
  readonly sources: {
    readonly findingNodeId: string;
    readonly voteNodeIds: readonly string[];
    readonly verifierNodeId?: string;
  };
}

const HEAD_SHA_PATTERN = /^[0-9a-f]{40}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function readOwn(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function isTrimmedNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim();
}

function collectEvidenceRefs(source: Record<string, unknown>, target: Set<string>): void {
  const refs = readOwn(source, 'evidenceRefs');
  if (refs === undefined) return;
  if (!Array.isArray(refs)) {
    throw new Error('Invalid arbitrator evidence references');
  }
  for (let index = 0; index < refs.length; index += 1) {
    if (!Object.hasOwn(refs, index)) {
      throw new Error('Invalid arbitrator evidence references');
    }
    const ref: unknown = refs[index];
    if (!isTrimmedNonEmptyString(ref)) {
      throw new Error('Invalid arbitrator evidence references');
    }
    target.add(ref);
  }
}

function pickFinding(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid finding output');
  }
  const finding: Record<string, unknown> = {
    id: readOwn(raw, 'id'),
    agentId: readOwn(raw, 'agentId'),
    headSha: readOwn(raw, 'headSha'),
    severity: readOwn(raw, 'severity'),
    evidenceLevel: readOwn(raw, 'evidenceLevel'),
    status: readOwn(raw, 'status'),
  };
  if (
    !isTrimmedNonEmptyString(finding.id) ||
    !isTrimmedNonEmptyString(finding.agentId) ||
    typeof finding.headSha !== 'string' ||
    !HEAD_SHA_PATTERN.test(finding.headSha)
  ) {
    throw new Error('Invalid finding output');
  }
  return finding;
}

function pickVote(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid vote output');
  }
  const agentId = readOwn(raw, 'agentId');
  const findingId = readOwn(raw, 'findingId');
  const voteValue = readOwn(raw, 'vote');
  if (
    !isTrimmedNonEmptyString(agentId) ||
    !isTrimmedNonEmptyString(findingId) ||
    typeof voteValue !== 'string'
  ) {
    throw new Error('Invalid vote output');
  }
  const vote: Record<string, unknown> = {
    agentId,
    findingId,
    vote: voteValue,
  };
  const severity = readOwn(raw, 'severity');
  if (severity !== undefined) vote.severity = severity;
  const evidenceLevel = readOwn(raw, 'evidenceLevel');
  if (evidenceLevel !== undefined) vote.evidenceLevel = evidenceLevel;
  const confidence = readOwn(raw, 'confidence');
  if (confidence !== undefined) vote.confidence = confidence;
  const rationale = readOwn(raw, 'rationale');
  if (rationale !== undefined) vote.rationale = rationale;
  return vote;
}

function pickVerifier(raw: unknown): Record<string, unknown> {
  if (!isPlainObject(raw)) {
    throw new Error('Invalid verifier output');
  }
  const findingId = readOwn(raw, 'findingId');
  const headSha = readOwn(raw, 'headSha');
  const agentId = readOwn(raw, 'agentId');
  const vendor = readOwn(raw, 'vendor');
  const tier = readOwn(raw, 'tier');
  const verdict = readOwn(raw, 'verdict');
  const evidenceLevel = readOwn(raw, 'evidenceLevel');
  const evidenceRef = readOwn(raw, 'evidenceRef');
  if (
    !isTrimmedNonEmptyString(findingId) ||
    typeof headSha !== 'string' ||
    !HEAD_SHA_PATTERN.test(headSha) ||
    !isTrimmedNonEmptyString(agentId) ||
    !isTrimmedNonEmptyString(vendor) ||
    !isTrimmedNonEmptyString(tier) ||
    !isTrimmedNonEmptyString(verdict) ||
    !isTrimmedNonEmptyString(evidenceLevel) ||
    !isTrimmedNonEmptyString(evidenceRef)
  ) {
    throw new Error('Invalid verifier output');
  }
  return {
    findingId,
    headSha,
    agentId,
    vendor,
    tier,
    verdict,
    evidenceLevel,
    evidenceRef,
  };
}

function validateSourceId(value: unknown): string {
  if (!isTrimmedNonEmptyString(value)) {
    throw new Error('Invalid arbitrator source mapping');
  }
  return value;
}

/**
 * Construct an offline `arbitrator` node handler for `dispatchWorkflowNode`.
 *
 * The caller must authenticate the run configuration, pinned workflow, head SHA,
 * and predecessor outputs before invoking dispatch.
 */
export function createArbitratorHandler(
  options: WorkflowArbitratorOptions,
): Pick<WorkflowNodeHandlers, 'arbitrator'> {
  if (
    !isPlainObject(options) ||
    !isPlainObject(options.arbitrator) ||
    !isPlainObject(options.sources)
  ) {
    throw new Error('Invalid arbitrator configuration');
  }
  const configuredAgent = readOwn(options.arbitrator, 'agent');
  const configuredManifestVersion = readOwn(options.arbitrator, 'manifestVersion');
  if (
    !isTrimmedNonEmptyString(configuredAgent) ||
    !isTrimmedNonEmptyString(configuredManifestVersion)
  ) {
    throw new Error('Invalid arbitrator identity');
  }
  const headSha = readOwn(options, 'headSha');
  if (typeof headSha !== 'string' || !HEAD_SHA_PATTERN.test(headSha)) {
    throw new Error('Invalid pinned head');
  }

  const findingNodeId = validateSourceId(readOwn(options.sources, 'findingNodeId'));
  const rawVoteNodeIds = readOwn(options.sources, 'voteNodeIds');
  if (!Array.isArray(rawVoteNodeIds) || rawVoteNodeIds.length === 0) {
    throw new Error('Invalid arbitrator source mapping');
  }
  const voteNodeIds: string[] = [];
  for (let index = 0; index < rawVoteNodeIds.length; index += 1) {
    if (!Object.hasOwn(rawVoteNodeIds, index)) {
      throw new Error('Invalid arbitrator source mapping');
    }
    voteNodeIds.push(validateSourceId(rawVoteNodeIds[index]));
  }
  const rawVerifierNodeId = readOwn(options.sources, 'verifierNodeId');
  const verifierNodeId =
    rawVerifierNodeId === undefined ? undefined : validateSourceId(rawVerifierNodeId);

  const mappedNodeIds = new Set<string>([findingNodeId]);
  for (const nodeId of voteNodeIds) {
    if (mappedNodeIds.has(nodeId)) {
      throw new Error('Ambiguous arbitrator source mapping');
    }
    mappedNodeIds.add(nodeId);
  }
  if (verifierNodeId !== undefined) {
    if (mappedNodeIds.has(verifierNodeId)) {
      throw new Error('Ambiguous arbitrator source mapping');
    }
    mappedNodeIds.add(verifierNodeId);
  }

  return {
    arbitrator: ({ node, dependencies }): WorkflowArbitratorOutput => {
      if (
        node.config.agent !== configuredAgent ||
        node.config.manifestVersion !== configuredManifestVersion
      ) {
        throw new Error('Arbitrator identity mismatch');
      }

      const directDeps = new Set(node.dependsOn);
      for (const sourceNodeId of mappedNodeIds) {
        if (!directDeps.has(sourceNodeId) || !Object.hasOwn(dependencies, sourceNodeId)) {
          throw new Error('Missing or non-dependency arbitrator source');
        }
      }

      const evidenceRefs = new Set<string>();

      const findingSource = dependencies[findingNodeId];
      if (!isPlainObject(findingSource)) {
        throw new Error('Invalid finding source output');
      }
      const producerVendor = readOwn(findingSource, 'producerVendor');
      if (!isTrimmedNonEmptyString(producerVendor)) {
        throw new Error('Invalid finding source output');
      }
      const finding = pickFinding(readOwn(findingSource, 'finding'));
      if (finding.headSha !== headSha) {
        throw new Error('Finding head mismatch');
      }
      collectEvidenceRefs(findingSource, evidenceRefs);

      const findingId = finding.id as string;
      const votes: Record<string, unknown>[] = [];
      const seenVoters = new Set<string>();
      for (const voteNodeId of voteNodeIds) {
        const voteSource = dependencies[voteNodeId];
        if (!isPlainObject(voteSource)) {
          throw new Error('Invalid vote source output');
        }
        const sourceHeadSha = readOwn(voteSource, 'headSha');
        if (sourceHeadSha !== undefined && sourceHeadSha !== headSha) {
          throw new Error('Vote head mismatch');
        }
        const vote = pickVote(readOwn(voteSource, 'vote'));
        if (vote.findingId !== findingId) {
          throw new Error('Vote finding mismatch');
        }
        const voterAgentId = vote.agentId as string;
        if (seenVoters.has(voterAgentId)) {
          throw new Error('Ambiguous duplicate voter');
        }
        seenVoters.add(voterAgentId);
        collectEvidenceRefs(voteSource, evidenceRefs);
        votes.push(vote);
      }

      let verifier: Record<string, unknown> | undefined;
      if (verifierNodeId !== undefined) {
        const verifierSource = dependencies[verifierNodeId];
        if (!isPlainObject(verifierSource)) {
          throw new Error('Invalid verifier source output');
        }
        verifier = pickVerifier(readOwn(verifierSource, 'verifier'));
        if (verifier.headSha !== headSha) {
          throw new Error('Verifier head mismatch');
        }
        if (verifier.findingId !== findingId) {
          throw new Error('Verifier finding mismatch');
        }
        collectEvidenceRefs(verifierSource, evidenceRefs);
        evidenceRefs.add(verifier.evidenceRef as string);
      }

      let decision: OfflineArbitrationDecision;
      try {
        decision = arbitrateOfflineFinding({
          finding,
          producerVendor,
          votes,
          ...(verifier === undefined ? {} : { verifier }),
        });
      } catch {
        throw new Error('Arbitration policy rejected input');
      }

      return {
        arbitrator: {
          agent: configuredAgent,
          manifestVersion: configuredManifestVersion,
        },
        headSha,
        decision,
        evidenceRefs: [...evidenceRefs].sort(compareCodepoints),
        unresolvedHumanReview: decision.outcome === 'human_review',
        sources: {
          findingNodeId,
          voteNodeIds: [...voteNodeIds],
          ...(verifierNodeId === undefined ? {} : { verifierNodeId }),
        },
      };
    },
  };
}
