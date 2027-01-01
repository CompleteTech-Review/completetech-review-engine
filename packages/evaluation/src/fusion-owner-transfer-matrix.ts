import type { PairedFusionComparison } from './paired-fusion-inputs.js';

/** Case-qualified identity of a finding whose owner changed between runs. */
export interface FusionOwnerTransferWitness {
  caseId: string;
  findingId: string;
}

/** Directional reassignment count and witnesses for one dedicated-to-fused owner pair. */
export interface FusionOwnerTransferCell {
  dedicatedAgentId: string;
  fusedAgentId: string;
  count: number;
  witnesses: FusionOwnerTransferWitness[];
}

/** Outgoing and incoming reassignment counts for one agent across the matrix. */
export interface FusionAgentTransferSummary {
  agentId: string;
  outgoing: number;
  incoming: number;
  net: number;
}

/** Reconciliation checks tying matrix totals back to the original reassignment list. */
export interface FusionOwnerTransferReconciliation {
  reassignedCount: number;
  outgoingTotal: number;
  incomingTotal: number;
  cellCountTotal: number;
  matchesReassigned: boolean;
}

export type FusionOwnerTransferMatrixResult =
  | {
      status: 'unavailable';
      reason: 'missing-input-evidence' | 'input-mismatch';
    }
  | {
      status: 'incomplete';
      passed: false;
      withinTolerance: null;
      ownershipMatches: null;
      lost: null;
      extra: null;
      reassigned: null;
    }
  | {
      status: 'complete';
      passed: boolean;
      withinTolerance: boolean;
      ownershipMatches: boolean;
      lost: { caseId: string; findingId: string; agentId: string }[];
      extra: { caseId: string; findingId: string; agentId: string }[];
      reassigned: {
        caseId: string;
        findingId: string;
        dedicatedAgentId: string;
        fusedAgentId: string;
      }[];
      agents: string[];
      cells: FusionOwnerTransferCell[];
      byAgent: FusionAgentTransferSummary[];
      reconciliation: FusionOwnerTransferReconciliation;
    };

function invalid(): never {
  throw new Error('Invalid fusion owner transfer input');
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function compareWitness(
  left: FusionOwnerTransferWitness,
  right: FusionOwnerTransferWitness,
): number {
  return compareText(left.caseId, right.caseId) || compareText(left.findingId, right.findingId);
}

/** Build a deterministic directional owner transfer matrix over paired fusion comparisons. */
export function buildFusionOwnerTransferMatrix(
  comparison: PairedFusionComparison,
): FusionOwnerTransferMatrixResult {
  if (!comparison || typeof comparison !== 'object') invalid();

  if (comparison.status === 'unavailable') {
    if (comparison.reason !== 'missing-input-evidence' && comparison.reason !== 'input-mismatch') {
      invalid();
    }
    return { status: 'unavailable', reason: comparison.reason };
  }

  if (comparison.status === 'incomplete') {
    return {
      status: 'incomplete',
      passed: false,
      withinTolerance: null,
      ownershipMatches: null,
      lost: null,
      extra: null,
      reassigned: null,
    };
  }

  if (
    comparison.status !== 'complete' ||
    typeof comparison.passed !== 'boolean' ||
    typeof comparison.withinTolerance !== 'boolean' ||
    typeof comparison.ownershipMatches !== 'boolean' ||
    !Array.isArray(comparison.lost) ||
    !Array.isArray(comparison.extra) ||
    !Array.isArray(comparison.reassigned)
  ) {
    invalid();
  }

  const seenByCase = new Map<string, Set<string>>();
  const grouped = new Map<string, Map<string, FusionOwnerTransferWitness[]>>();
  const agentSet = new Set<string>();
  const outgoingByAgent = new Map<string, number>();
  const incomingByAgent = new Map<string, number>();

  for (const item of comparison.reassigned) {
    if (
      !item ||
      !validId(item.caseId) ||
      !validId(item.findingId) ||
      !validId(item.dedicatedAgentId) ||
      !validId(item.fusedAgentId) ||
      item.dedicatedAgentId === item.fusedAgentId
    ) {
      invalid();
    }

    let seenFindings = seenByCase.get(item.caseId);
    if (!seenFindings) {
      seenFindings = new Set<string>();
      seenByCase.set(item.caseId, seenFindings);
    }
    if (seenFindings.has(item.findingId)) invalid();
    seenFindings.add(item.findingId);

    let targets = grouped.get(item.dedicatedAgentId);
    if (!targets) {
      targets = new Map<string, FusionOwnerTransferWitness[]>();
      grouped.set(item.dedicatedAgentId, targets);
    }
    let witnesses = targets.get(item.fusedAgentId);
    if (!witnesses) {
      witnesses = [];
      targets.set(item.fusedAgentId, witnesses);
    }
    witnesses.push({ caseId: item.caseId, findingId: item.findingId });

    agentSet.add(item.dedicatedAgentId);
    agentSet.add(item.fusedAgentId);
    outgoingByAgent.set(
      item.dedicatedAgentId,
      (outgoingByAgent.get(item.dedicatedAgentId) ?? 0) + 1,
    );
    incomingByAgent.set(item.fusedAgentId, (incomingByAgent.get(item.fusedAgentId) ?? 0) + 1);
  }

  const agents = [...agentSet].sort(compareText);
  const cells: FusionOwnerTransferCell[] = [];
  let cellCountTotal = 0;

  for (const dedicatedAgentId of [...grouped.keys()].sort(compareText)) {
    const targets = grouped.get(dedicatedAgentId)!;
    for (const fusedAgentId of [...targets.keys()].sort(compareText)) {
      const witnesses = [...targets.get(fusedAgentId)!].sort(compareWitness);
      cellCountTotal += witnesses.length;
      cells.push({
        dedicatedAgentId,
        fusedAgentId,
        count: witnesses.length,
        witnesses,
      });
    }
  }

  const byAgent: FusionAgentTransferSummary[] = agents.map((agentId) => {
    const outgoing = outgoingByAgent.get(agentId) ?? 0;
    const incoming = incomingByAgent.get(agentId) ?? 0;
    return {
      agentId,
      outgoing,
      incoming,
      net: incoming - outgoing,
    };
  });

  const outgoingTotal = byAgent.reduce((sum, entry) => sum + entry.outgoing, 0);
  const incomingTotal = byAgent.reduce((sum, entry) => sum + entry.incoming, 0);
  const reassignedCount = comparison.reassigned.length;

  return {
    status: 'complete',
    passed: comparison.passed,
    withinTolerance: comparison.withinTolerance,
    ownershipMatches: comparison.ownershipMatches,
    lost: comparison.lost.map((item) => ({ ...item })),
    extra: comparison.extra.map((item) => ({ ...item })),
    reassigned: comparison.reassigned.map((item) => ({ ...item })),
    agents,
    cells,
    byAgent,
    reconciliation: {
      reassignedCount,
      outgoingTotal,
      incomingTotal,
      cellCountTotal,
      matchesReassigned:
        outgoingTotal === reassignedCount &&
        incomingTotal === reassignedCount &&
        cellCountTotal === reassignedCount,
    },
  };
}
