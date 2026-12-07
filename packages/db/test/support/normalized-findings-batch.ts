import { MANIFEST_DOMAIN } from '../../src/agent-manifest-canonical.js';
import type {
  NormalizedFindingBinding,
  NormalizedFindingObservation,
} from '../../src/normalized-findings.js';

/** The adapter's canonical input bound (agent-manifest-canonical.ts MAX_BYTES). */
export const NORMALIZED_FINDINGS_MAX_BYTES = 1_048_576;

function evidence(): NormalizedFindingObservation['evidence'][number] {
  return {
    record: {
      source: 'model',
      evidenceLevel: 'model_inferred',
      tier: 0,
      summary: 'S',
      details: {},
    },
    observedAt: '2026-11-17T10:20:30.456Z',
  };
}

/**
 * A documented-maximum batch: `findings` findings (at most 1000) whose evidence is
 * filled round-robin (at most 100 per finding) until one more observation would
 * exceed the 1 MiB canonical bound. 1000 findings yields about 5.6k evidence rows; 75
 * findings yields about 7.4k, the largest evidence row count the bound admits.
 */
export function maximumNormalizedFindingBatch(
  binding: NormalizedFindingBinding,
  findings: number,
  file = 'src/a.ts',
): NormalizedFindingObservation[] {
  const batch: NormalizedFindingObservation[] = Array.from({ length: findings }, (_, i) => ({
    finding: {
      id: `p${i}`,
      fingerprint: `f${i}`,
      agentId: binding.agentKey,
      title: 'T',
      body: 'B',
      severity: 'low',
      evidenceLevel: 'model_inferred',
      confidence: 0.5,
      file,
      status: 'open',
      headSha: binding.headSha,
    },
    evidence: [evidence()],
  }));
  const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));
  // Canonical JSON only reorders keys, so its length equals JSON.stringify's; the
  // codec also counts its domain prefix.
  const budget =
    NORMALIZED_FINDINGS_MAX_BYTES -
    Buffer.byteLength(MANIFEST_DOMAIN) -
    size({ binding, observations: batch });
  let remaining = Math.floor(budget / (size(evidence()) + 1));
  for (let i = 0; remaining > 0 && i < findings * 99; i++, remaining--)
    (batch[i % findings]!.evidence as unknown[]).push(evidence());
  return batch;
}
