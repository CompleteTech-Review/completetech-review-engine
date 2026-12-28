import { EVIDENCE_RANK, EvidenceLevelSchema, assignEvidenceLevel } from '@ctr/core';
import { z } from 'zod';

const scope = z.object({
  installationId: z.number().int().positive().safe(),
  repositoryId: z.number().int().positive().safe(),
  headSha: z.string().regex(/^[a-f0-9]{40}$/),
});
const evidence = scope.extend({
  tool: z.enum(['external-link-check', 'typedoc-build', 'sphinx-build', 'example-tests']),
  tier: z.union([z.literal(1), z.literal(2)]),
  source: z.enum(['static_tool', 'test', 'runtime']),
  outcome: z.enum(['failed', 'passed']),
  findingId: z.string().min(1).max(200).regex(/\S/).nullable(),
});
const inputSchema = z.object({
  scope,
  complete: z.literal(true),
  findings: z
    .array(
      z.object({ id: z.string().min(1).max(200).regex(/\S/), evidenceLevel: EvidenceLevelSchema }),
    )
    .max(1000),
  evidence: z.array(evidence).max(2000),
});
export type DocSmithCiInput = z.input<typeof inputSchema>;

/**
 * Projects a complete, trusted snapshot. The caller authenticates the scope,
 * tool provenance, outcome and each exact finding link before invoking this function.
 * No report text or model claim establishes those facts here.
 */
export function evaluateDocSmithCi(input: DocSmithCiInput) {
  const parsed = inputSchema.parse(input);
  const ids = new Set(parsed.findings.map((finding) => finding.id));
  if (ids.size !== parsed.findings.length) throw new Error('duplicate finding id');
  for (const record of parsed.evidence) {
    if (
      record.installationId !== parsed.scope.installationId ||
      record.repositoryId !== parsed.scope.repositoryId ||
      record.headSha !== parsed.scope.headSha
    ) {
      throw new Error('CI evidence scope mismatch');
    }
  }
  const cards = parsed.findings.map((finding) => {
    const matching = parsed.evidence.filter((record) => record.findingId === finding.id);
    let level = finding.evidenceLevel;
    for (const record of matching) {
      if (record.outcome !== 'failed' || record.source === 'static_tool') continue;
      const candidate = assignEvidenceLevel(record.source);
      if (EVIDENCE_RANK[candidate] > EVIDENCE_RANK[level]) level = candidate;
    }
    return {
      id: finding.id,
      evidenceLevel: level,
      ciEvidence:
        parsed.evidence.length === 0
          ? 'No CI evidence available.'
          : matching.length === 0
            ? 'No matching CI evidence for this finding.'
            : 'Matching CI evidence available.',
    };
  });
  return {
    cards,
    summary: parsed.evidence.length === 0 ? 'No CI evidence available.' : 'CI evidence available.',
  };
}
