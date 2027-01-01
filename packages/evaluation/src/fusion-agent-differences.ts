import {
  comparePairedFusionInputs,
  type PairedFusionComparison,
  type PairedFusionFixture,
} from './paired-fusion-inputs.js';

export interface FusionAgentDifference {
  agentId: string;
  completePairedCaseCount: number;
  dedicatedFindings: number;
  fusedFindings: number;
  losses: number;
  extras: number;
  transfersOut: number;
  transfersIn: number;
}

export interface FusionAgentDifferencesResult {
  comparison: PairedFusionComparison;
  agentDifferences: FusionAgentDifference[] | null;
}

/** Summarize a complete paired comparison by agent without changing its verdict. */
export function comparePairedFusionAgentDifferences(
  dedicated: PairedFusionFixture | undefined,
  fused: PairedFusionFixture | undefined,
  tolerance: number,
): FusionAgentDifferencesResult {
  const comparison = comparePairedFusionInputs(dedicated, fused, tolerance);
  if (comparison.status !== 'complete') return { comparison, agentDifferences: null };

  const rows = new Map<string, FusionAgentDifference>();
  for (const item of dedicated!.run.cases) {
    const other = fused!.run.cases.find((candidate) => candidate.caseId === item.caseId)!;
    for (const agentId of item.agents) {
      const row = rows.get(agentId) ?? {
        agentId,
        completePairedCaseCount: 0,
        dedicatedFindings: 0,
        fusedFindings: 0,
        losses: 0,
        extras: 0,
        transfersOut: 0,
        transfersIn: 0,
      };
      row.completePairedCaseCount += 1;
      row.dedicatedFindings += item.findings.filter(
        (finding) => finding.agentId === agentId,
      ).length;
      row.fusedFindings += other.findings.filter((finding) => finding.agentId === agentId).length;
      rows.set(agentId, row);
    }
  }

  const getRow = (agentId: string) => rows.get(agentId)!;
  for (const finding of comparison.lost) getRow(finding.agentId).losses += 1;
  for (const finding of comparison.extra) getRow(finding.agentId).extras += 1;
  for (const finding of comparison.reassigned) {
    getRow(finding.dedicatedAgentId).transfersOut += 1;
    getRow(finding.fusedAgentId).transfersIn += 1;
  }

  return {
    comparison,
    agentDifferences: [...rows.values()].sort((left, right) =>
      left.agentId.localeCompare(right.agentId),
    ),
  };
}
