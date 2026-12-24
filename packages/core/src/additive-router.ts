import { z } from 'zod';
import { evaluateRoutingFloorWithMode, type RoutingFloorInput } from './routing-floor.js';

const DepthSchema = z.int().nonnegative();
const ProposalSchema = z.strictObject({
  additionalAgents: z.array(z.string().min(1)).default([]),
  depth: DepthSchema.optional(),
  justification: z.string().trim().min(1),
});

export interface AdditiveRouterInput {
  readonly floor: RoutingFloorInput;
  readonly floorDepth: number;
  readonly eligibleAgentKeys: readonly string[];
  readonly proposal?: unknown;
}

export function evaluateAdditiveRouter(input: AdditiveRouterInput) {
  const { restrictedBot, ...floor } = evaluateRoutingFloorWithMode(input.floor);
  const floorDepth = DepthSchema.parse(input.floorDepth);
  const proposal = ProposalSchema.safeParse(input.proposal);

  if (!proposal.success) {
    return {
      ...floor,
      selectedAgents: [...floor.mandatoryAgents],
      depth: floorDepth,
      justification: null,
    };
  }

  const eligibleAgents = new Set(input.eligibleAgentKeys);
  const additionalAgents = restrictedBot
    ? []
    : proposal.data.additionalAgents.filter((agent) => eligibleAgents.has(agent));

  return {
    ...floor,
    selectedAgents: [...new Set([...floor.mandatoryAgents, ...additionalAgents])].sort(),
    depth: restrictedBot ? floorDepth : Math.max(floorDepth, proposal.data.depth ?? floorDepth),
    justification: proposal.data.justification,
  };
}
