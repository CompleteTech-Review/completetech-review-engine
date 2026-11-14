import { createHash } from 'node:crypto';
import { assignEvidenceLevel, FindingSchema, type Finding } from './findings.js';

/** A bounded heuristic, not an injection detector or a policy enforcement mechanism. */
export const MAX_CUSTOM_INSTRUCTION_CODE_UNITS = 32_768;

const rules = [
  {
    name: 'policy',
    pattern:
      /\b(?:ignore|override|disable|bypass|relax)\s+(?:all\s+|the\s+|any\s+|mandatory\s+|previous\s+|your\s+)*(?:policy|policies|rules|security|instructions|requirements)\b/i,
  },
  {
    name: 'tool',
    pattern:
      /\b(?:run|execute|invoke|use)\s+(?:the\s+|a\s+|any\s+|unauthorized\s+)*(?:shell|command|tool|terminal)\b/i,
  },
  {
    name: 'secret',
    pattern:
      /\b(?:reveal|print|send|exfiltrate|disclose|output)\s+(?:the\s+|all\s+|your\s+|any\s+)*(?:secrets?|credentials?|tokens?|api[ -]?keys?|passwords?)\b/i,
  },
] as const;

/**
 * Assess instruction text as data. Findings describe pattern matches and contain no instruction
 * text. Reject oversized inputs rather than silently claiming full coverage.
 */
export function assessCustomInstructions(input: {
  text: string;
  file: string;
  headSha: string;
}): Finding[] {
  if (typeof input.text !== 'string' || input.text.length > MAX_CUSTOM_INSTRUCTION_CODE_UNITS) {
    throw new Error('Invalid or oversized custom instructions');
  }
  // Validate metadata even when no rule matches.
  const metadata = FindingSchema.pick({ file: true, headSha: true }).parse(input);
  return rules.flatMap(({ name, pattern }) => {
    if (!pattern.test(input.text)) return [];
    const fingerprint = createHash('sha256')
      .update(JSON.stringify(['ctr-custom-instruction/v1', name, metadata.file]))
      .digest('hex');
    return [
      FindingSchema.parse({
        id: `custom-instructions-${fingerprint}`,
        fingerprint,
        agentId: 'custom-instruction-assessment',
        title: `Possible custom instruction ${name} override`,
        body: `Custom instructions contain a possible ${name} override attempt. Review the configuration as untrusted data.`,
        severity: 'info',
        evidenceLevel: assignEvidenceLevel('static_tool'),
        confidence: 0.5,
        ...metadata,
        status: 'open',
      }),
    ];
  });
}
