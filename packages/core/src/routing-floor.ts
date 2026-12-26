import { z } from 'zod';
import { ChangedAreaClassificationSchema } from './routing-areas.js';
import { ROUTING_FLOOR_TABLE_V1 } from './routing-floor-table.js';
import { parseReviewCommand } from './review-command.js';
import {
  buildRoutingDecision,
  DEFAULT_SECURITY_REVIEWER_AGENT,
  MandatoryWhenSchema,
  RoutingContextSchema,
} from './routing.js';

const AgentKeySchema = z.string().min(1);
// These facts must be supplied by the trusted admission boundary, never by PR
// content. IDs are GitHub.com user IDs, not GitHub Enterprise Server IDs.
const ReviewScopeSchema = z.strictObject({
  repositoryId: z.string().regex(/^[1-9][0-9]*$/),
  pullNumber: z.int().positive(),
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
});
const DependencyBotContextSchema = z.strictObject({
  author: z.strictObject({
    host: z.string(),
    id: z.string(),
    login: z.string(),
    type: z.string(),
  }),
  scope: ReviewScopeSchema,
  request: z
    .strictObject({
      command: z.string(),
      actorId: z.string().regex(/^[1-9][0-9]*$/),
      permission: z.enum(['admin', 'maintain', 'write', 'triage', 'read', 'none']),
      scope: ReviewScopeSchema,
    })
    .optional(),
});

const RoutingFloorInputSchema = z
  .strictObject({
    classification: ChangedAreaClassificationSchema,
    context: RoutingContextSchema.omit({ changedPaths: true }),
    conditions: z.record(AgentKeySchema, MandatoryWhenSchema),
    policy: z.strictObject({
      mandatoryAgents: z.array(AgentKeySchema),
      securityReviewerAgent: AgentKeySchema.default(DEFAULT_SECURITY_REVIEWER_AGENT),
    }),
    dependencyBot: DependencyBotContextSchema.optional(),
    reviewScope: ReviewScopeSchema.optional(),
    linkedIssueObservation: z
      .strictObject({
        scope: ReviewScopeSchema,
        issues: z.array(
          z.strictObject({
            issueNumber: z.int().positive(),
            specialistIds: z.array(AgentKeySchema),
          }),
        ),
      })
      .optional(),
  })
  .superRefine(({ reviewScope, linkedIssueObservation, dependencyBot }, ctx) => {
    if (
      reviewScope !== undefined &&
      dependencyBot !== undefined &&
      (dependencyBot.scope.repositoryId !== reviewScope.repositoryId ||
        dependencyBot.scope.pullNumber !== reviewScope.pullNumber ||
        dependencyBot.scope.headSha !== reviewScope.headSha)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['dependencyBot', 'scope'],
        message: 'Dependency bot scope must match the review scope',
      });
    }
    if (linkedIssueObservation === undefined) return;
    const observed = linkedIssueObservation.scope;
    if (
      reviewScope === undefined ||
      observed.repositoryId !== reviewScope.repositoryId ||
      observed.pullNumber !== reviewScope.pullNumber ||
      observed.headSha !== reviewScope.headSha
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['linkedIssueObservation', 'scope'],
        message: 'Linked issue observation must match the review scope',
      });
    }
  });

export type RoutingFloorInput = z.input<typeof RoutingFloorInputSchema>;

function useDependencyBotFloor(context: z.infer<typeof DependencyBotContextSchema>): boolean {
  const { author, request, scope } = context;
  const recognized =
    author.host === 'github.com' &&
    author.type === 'Bot' &&
    ((author.id === '49699333' && author.login === 'dependabot[bot]') ||
      (author.id === '29139614' && author.login === 'renovate[bot]'));
  const fullRequested =
    request !== undefined &&
    request.scope.repositoryId === scope.repositoryId &&
    request.scope.pullNumber === scope.pullNumber &&
    request.scope.headSha === scope.headSha &&
    ['admin', 'maintain', 'write'].includes(request.permission) &&
    parseReviewCommand(request.command).kind === 'full';
  return recognized && !fullRequested;
}

/** Compute the floor and whether the dependency-bot restriction is in force. */
export function evaluateRoutingFloorWithMode(input: RoutingFloorInput) {
  const { classification, context, conditions, policy, dependencyBot, linkedIssueObservation } =
    RoutingFloorInputSchema.parse(input);
  const restrictedBot = dependencyBot !== undefined && useDependencyBotFloor(dependencyBot);
  const tableAgents = restrictedBot
    ? ['release-guard', 'supply-shield']
    : classification.areas.flatMap(({ area }) => ROUTING_FLOOR_TABLE_V1.rows[area]);
  const conditionDecision = buildRoutingDecision(
    conditions,
    { ...context, changedPaths: classification.files.map(({ path }) => path) },
    policy,
  );

  return {
    restrictedBot,
    tableVersion: ROUTING_FLOOR_TABLE_V1.version,
    mandatoryAgents: [
      ...new Set([
        ...tableAgents,
        ...conditionDecision.mandatoryAgents,
        ...policy.mandatoryAgents,
        ...(linkedIssueObservation?.issues.flatMap(({ specialistIds }) => specialistIds) ?? []),
      ]),
    ].sort(),
  };
}

/** Union the selected floor, condition verdicts and effective policy requirements. */
export function evaluateRoutingFloor(input: RoutingFloorInput) {
  const { restrictedBot: _restrictedBot, ...floor } = evaluateRoutingFloorWithMode(input);
  return floor;
}
