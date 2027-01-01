import { splitFusionResults, type Finding } from '@ctr/core';
import type { FusionRun } from './fusion-quality-comparison.js';
import { comparePairedFusionInputs, type PairedFusionFixture } from './paired-fusion-inputs.js';

const MAX_CASES = 100;
const MAX_MEMBERS_PER_CASE = 32;
const MAX_FINDINGS_PER_CASE = 500;

/** A bounded offline replay with independently recorded provenance for both modes. */
export interface FusionSplitQualityReplay {
  corpusRevision: string;
  cases: {
    caseId: string;
    members: string[];
    headSha: string;
    dedicated: {
      inputDigest: string;
      findings: { findingId: string; agentId: string }[];
    };
    fused: {
      inputDigest: string;
      results: { agentId: string; status: 'success' | 'failed' }[];
      findings: { owner: string; finding: Finding }[];
    };
  }[];
}

type ReplayResult = ReturnType<typeof comparePairedFusionInputs>;

function invalid(): never {
  throw new Error('Invalid fusion split quality replay');
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.trim() === value;
}

/** Adapt split member records into paired scorer runs for deterministic local replay. */
export function compareFusionSplitQualityReplay(
  replay: FusionSplitQualityReplay,
  tolerance: number,
): ReplayResult {
  if (
    !replay ||
    !validId(replay.corpusRevision) ||
    !Array.isArray(replay.cases) ||
    replay.cases.length === 0 ||
    replay.cases.length > MAX_CASES
  )
    return { status: 'unavailable', reason: 'missing-input-evidence' };

  const dedicatedRun: FusionRun = { cases: [] };
  const fusedRun: FusionRun = { cases: [] };
  const dedicatedInputs: PairedFusionFixture['caseInputs'] = [];
  const fusedInputs: PairedFusionFixture['caseInputs'] = [];
  const seenCases = new Set<string>();

  for (const item of replay.cases) {
    if (
      !item ||
      !validId(item.caseId) ||
      seenCases.has(item.caseId) ||
      !Array.isArray(item.members) ||
      item.members.length === 0 ||
      item.members.length > MAX_MEMBERS_PER_CASE ||
      !/^[0-9a-f]{40}$/.test(item.headSha) ||
      !item.dedicated ||
      !item.fused ||
      !validId(item.dedicated.inputDigest) ||
      !validId(item.fused.inputDigest) ||
      !Array.isArray(item.dedicated.findings) ||
      item.dedicated.findings.length > MAX_FINDINGS_PER_CASE ||
      !Array.isArray(item.fused.results) ||
      !Array.isArray(item.fused.findings) ||
      item.fused.findings.length > MAX_FINDINGS_PER_CASE
    )
      return { status: 'unavailable', reason: 'missing-input-evidence' };
    seenCases.add(item.caseId);
    const members = new Set(item.members);
    if (members.size !== item.members.length || item.members.some((member) => !validId(member)))
      return { status: 'unavailable', reason: 'missing-input-evidence' };

    const dedicatedIds = new Set<string>();
    for (const finding of item.dedicated.findings) {
      if (
        !finding ||
        !validId(finding.findingId) ||
        !validId(finding.agentId) ||
        !members.has(finding.agentId) ||
        dedicatedIds.has(finding.findingId)
      )
        invalid();
      dedicatedIds.add(finding.findingId);
    }

    let split;
    try {
      split = splitFusionResults({
        members: item.members,
        headSha: item.headSha,
        results: item.fused.results,
        findings: item.fused.findings,
      });
    } catch {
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

    const fusedIds = new Set<string>();
    for (const member of split) {
      for (const finding of member.findings) {
        if (fusedIds.has(finding.id)) invalid();
        fusedIds.add(finding.id);
      }
    }

    dedicatedRun.cases.push({
      caseId: item.caseId,
      agents: [...item.members],
      completed: true,
      findings: item.dedicated.findings.map(({ findingId, agentId }) => ({
        findingId,
        agentId,
      })),
    });
    fusedRun.cases.push({
      caseId: item.caseId,
      agents: split.map(({ agentId }) => agentId),
      completed: split.every(({ status }) => status === 'success'),
      findings: split.flatMap(({ agentId, findings }) =>
        findings.map(({ id }) => ({ findingId: id, agentId })),
      ),
    });
    dedicatedInputs.push({ caseId: item.caseId, inputDigest: item.dedicated.inputDigest });
    fusedInputs.push({ caseId: item.caseId, inputDigest: item.fused.inputDigest });
  }

  return comparePairedFusionInputs(
    { corpusRevision: replay.corpusRevision, run: dedicatedRun, caseInputs: dedicatedInputs },
    { corpusRevision: replay.corpusRevision, run: fusedRun, caseInputs: fusedInputs },
    tolerance,
  );
}
