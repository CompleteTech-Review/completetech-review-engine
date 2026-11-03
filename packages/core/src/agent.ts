import { z } from 'zod';

/** The product ships exactly thirty specialist disciplines. */
export const AGENT_COUNT = 30;

export const AgentManifestSchema = z.object({
  key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().min(1),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  disciplines: z.array(z.string().min(1)).min(1),
  appliesTo: z.array(z.string().min(1)).min(1),
  evidenceLevels: z
    .array(z.enum(['model_inferred', 'static_tool', 'test_reproduced', 'runtime_verified']))
    .min(1),
  severityMap: z.record(z.string(), z.enum(['blocker', 'high', 'medium', 'low', 'info'])),
  budgetWeight: z.number().positive(),
});
export type AgentManifest = z.infer<typeof AgentManifestSchema>;
