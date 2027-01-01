import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
  FindingSchema,
  ModelVoteSchema,
  WorkflowDocumentSchema,
  replayWorkflowGraph,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import {
  arbitrateOfflineFinding,
  type OfflineArbitrationDecision,
  type OfflineArbitrationInput,
} from './offline-arbitration.js';

const identity = z
  .string()
  .min(1)
  .refine((value) => value === value.trim());
const findingSchema = FindingSchema.pick({
  id: true,
  headSha: true,
  agentId: true,
  severity: true,
  evidenceLevel: true,
  status: true,
});
const primarySchema = z.strictObject({
  agentId: identity,
  vendor: identity,
  finding: findingSchema.nullable(),
});
const challengerSchema = z.strictObject({
  agentId: identity,
  findingId: ModelVoteSchema.shape.findingId.nullable(),
  vote: z.enum(['agree', 'disagree', 'abstain']),
});
export type PrimaryAssessment = z.infer<typeof primarySchema>;
export type ChallengerAssessment = z.infer<typeof challengerSchema>;
export interface SmokeFixture {
  headSha: string;
  change: string;
}
export interface SmokeHandlers {
  primary: (fixture: SmokeFixture) => Promise<PrimaryAssessment | undefined>;
  challenger: (fixture: SmokeFixture) => Promise<ChallengerAssessment | undefined>;
  arbiter: (
    fixture: SmokeFixture,
    primary: PrimaryAssessment,
    challenger: ChallengerAssessment,
  ) => Promise<OfflineArbitrationInput['verifier']>;
}

/** A bounded fixture runner, not a general workflow interpreter or an authorization boundary. */
export async function runAdversarialWorkflowSmoke(
  input: {
    document: unknown;
    pin: { key: string; version: number; contentDigest: string };
    fixture: SmokeFixture;
  },
  handlers: SmokeHandlers,
) {
  const rawDocument: unknown = structuredClone(input.document);
  const digest = createHash('sha256').update(JSON.stringify(rawDocument)).digest('hex');
  const document = WorkflowDocumentSchema.parse(rawDocument);
  const fixture = z
    .strictObject({ headSha: z.string().regex(/^[0-9a-f]{40}$/), change: z.string().min(1) })
    .parse(input.fixture);
  const ledger: WorkflowCompletionLedger = { ...input.pin, records: [] };
  replayWorkflowGraph(document, digest, ledger);
  const expected = [
    ['start', 'trigger', []],
    ['primary', 'model_turn', ['start']],
    ['challenger', 'model_turn', ['primary']],
    ['arbiter', 'arbitrator', ['challenger']],
    ['end', 'finish', ['arbiter']],
  ] as const;
  if (
    document.nodes.length !== expected.length ||
    expected.some(([id, type, deps]) => {
      const node = document.nodes.find((item) => item.id === id);
      return (
        !node ||
        node.type !== type ||
        JSON.stringify(node.dependsOn) !== JSON.stringify(deps) ||
        (node.type === 'model_turn' && node.config.context !== 'fresh')
      );
    })
  )
    throw new Error('Unsupported adversarial smoke graph');

  const primaryHandler = handlers.primary;
  const challengerHandler = handlers.challenger;
  const arbiterHandler = handlers.arbiter;

  let primary: PrimaryAssessment | undefined;
  let challenger: ChallengerAssessment | undefined;
  let outcome: OfflineArbitrationDecision | { outcome: 'no_finding' } | undefined;
  for (const [nodeId] of expected) {
    if (!replayWorkflowGraph(document, digest, ledger).ready.includes(nodeId))
      throw new Error('Node is not ready');
    try {
      if (nodeId === 'primary') {
        const assessment = primarySchema.parse(
          await primaryHandler.call(handlers, structuredClone(fixture)),
        );
        if (
          assessment.finding &&
          (assessment.finding.agentId !== assessment.agentId ||
            assessment.finding.headSha !== fixture.headSha)
        )
          throw new Error('Primary scope mismatch');
        primary = assessment;
      } else if (nodeId === 'challenger') {
        const assessment = challengerSchema.parse(
          await challengerHandler.call(handlers, structuredClone(fixture)),
        );
        if (
          assessment.agentId === primary!.agentId ||
          assessment.findingId !== (primary!.finding?.id ?? null) ||
          (!primary!.finding && assessment.vote !== 'agree')
        )
          throw new Error('Invalid challenger assessment');
        challenger = assessment;
      } else if (nodeId === 'arbiter') {
        const verifier = await arbiterHandler.call(
          handlers,
          structuredClone(fixture),
          structuredClone(primary!),
          structuredClone(challenger!),
        );
        if (!primary!.finding) {
          if (verifier !== undefined) throw new Error('Unexpected verifier');
          outcome = { outcome: 'no_finding' };
        } else {
          outcome = arbitrateOfflineFinding({
            finding: primary!.finding,
            producerVendor: primary!.vendor,
            votes: [{ ...challenger!, findingId: challenger!.findingId! }],
            ...(verifier === undefined ? {} : { verifier }),
          });
        }
      }
      ledger.records.push({ nodeId, status: 'succeeded' });
    } catch {
      ledger.records.push({ nodeId, status: 'failed' });
      return {
        status: 'incomplete' as const,
        failedNode: nodeId,
        trace: ledger.records,
        graph: replayWorkflowGraph(document, digest, ledger),
        ...(primary === undefined ? {} : { primary }),
        ...(challenger === undefined ? {} : { challenger }),
      };
    }
  }
  return {
    status: 'complete' as const,
    trace: ledger.records,
    graph: replayWorkflowGraph(document, digest, ledger),
    primary: primary!,
    challenger: challenger!,
    outcome: outcome!,
  };
}
