import { describe, expect, it } from 'vitest';
import {
  buildRoutingDecision,
  classifyChangedAreas,
  evaluateRoutingFloor,
  RoutingDecisionSchema,
  validateFusionIsolation,
  type RoutingContextInput,
} from '../src/index.js';

const context = {
  changedPaths: ['docs/formatting.md'],
  labels: ['copy-edit'],
  risk: 'low',
} satisfies RoutingContextInput;
const conditions = {
  'handbook-editor': { labels: ['copy-edit'] },
  'index-reader': { paths: ['docs/index.md'] },
};
const policy = { mandatoryAgents: ['house-style'] };

function handbookFloor() {
  const { changedPaths, ...floorContext } = context;
  return evaluateRoutingFloor({
    classification: classifyChangedAreas(changedPaths),
    context: floorContext,
    conditions,
    policy,
  });
}

describe('offline routing decision checks', () => {
  it('round-trips the risk, verdicts, and reasons of a condition decision', () => {
    const serialized = JSON.stringify(buildRoutingDecision(conditions, context, policy));
    const decoded: unknown = JSON.parse(serialized);

    expect(RoutingDecisionSchema.parse(decoded)).toEqual({
      context,
      mandatoryAgents: ['handbook-editor'],
      optionalAgents: ['index-reader'],
      evaluations: [
        {
          agentKey: 'handbook-editor',
          mandatory: true,
          reasons: ['label:copy-edit'],
          condition: { paths: [], labels: ['copy-edit'] },
        },
        {
          agentKey: 'index-reader',
          mandatory: false,
          reasons: ['no changed path matched'],
          condition: { paths: ['docs/index.md'], labels: [] },
        },
      ],
    });
  });

  it('rejects an unknown risk level in the decoded condition decision', () => {
    const decision = buildRoutingDecision(conditions, context, policy);
    const result = RoutingDecisionSchema.safeParse({
      ...decision,
      context: { ...decision.context, risk: 'unrated' },
    });

    expect(result.error?.issues.map(({ path }) => path)).toEqual([['context', 'risk']]);
  });

  it('rejects an evaluation with a missing reasons array', () => {
    const decision = buildRoutingDecision(conditions, context, policy);
    const result = RoutingDecisionSchema.safeParse({
      ...decision,
      evaluations: decision.evaluations.map((evaluation) => ({
        ...evaluation,
        reasons: undefined,
      })),
    });

    expect(result.error?.issues.map(({ path }) => path)).toEqual([
      ['evaluations', 0, 'reasons'],
      ['evaluations', 1, 'reasons'],
    ]);
  });

  it('combines the table, condition, and policy requirements in the floor', () => {
    expect(handbookFloor()).toEqual({
      tableVersion: 'ctr-routing-floor-v1',
      mandatoryAgents: ['doc-smith', 'handbook-editor', 'house-style'],
    });
  });

  it('preserves the order of the proposed optional members', () => {
    const { mandatoryAgents } = handbookFloor();
    expect(validateFusionIsolation(['index-reader', 'copy-desk'], mandatoryAgents)).toEqual({
      allowed: true,
      members: ['index-reader', 'copy-desk'],
    });
  });

  it.each(['doc-smith', 'handbook-editor', 'house-style'])(
    'rejects a fusion group that includes required agent %s',
    (agentKey) => {
      const { mandatoryAgents } = handbookFloor();
      expect(validateFusionIsolation([agentKey, 'copy-desk'], mandatoryAgents)).toEqual({
        allowed: false,
        reason: 'mandatory-agent',
      });
    },
  );
});
