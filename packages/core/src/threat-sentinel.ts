import { z } from 'zod';
import { SeveritySchema } from './findings.js';

// This is a shape contract only: evidence IDs and validation claims require a
// trusted, head-bound evidence resolver before any use in policy or publication.
const text = z.string().trim().min(1).max(2000);
const common = {
  severity: SeveritySchema,
  exploitPrerequisites: text,
  description: text,
  remediation: text,
};
export const ThreatSentinelOutputSchema = z
  .object({
    findings: z
      .array(
        z.discriminatedUnion('type', [
          z
            .object({
              ...common,
              type: z.literal('security-finding'),
              evidenceLevel: z.literal('model_inferred'),
            })
            .strict(),
          z
            .object({
              ...common,
              type: z.literal('validated-remediation'),
              evidenceLevel: z.literal('test_reproduced'),
              validation: z.object({ evidenceId: text, method: text }).strict(),
            })
            .strict(),
        ]),
      )
      .max(1000),
  })
  .strict();
export type ThreatSentinelOutput = z.infer<typeof ThreatSentinelOutputSchema>;
