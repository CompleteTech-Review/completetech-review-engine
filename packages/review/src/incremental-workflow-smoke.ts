import { createHash } from 'node:crypto';
import {
  replayWorkflowGraph,
  WorkflowDocumentSchema,
  type WorkflowCompletionLedger,
} from '@ctr/core';
import { planIncrementalReview, type IncrementalReviewInput } from './incremental-plan.js';

type Plan = ReturnType<typeof planIncrementalReview>;
type Verification = { findingId: string; headSha: string; status: 'open' | 'closed' };

/** Handlers are synthetic and must return the exact requested identity and head. */
export interface IncrementalSmokeHandlers {
  specialist(request: { agentId: string; headSha: string }): Promise<{
    agentId: string;
    headSha: string;
    status: 'completed';
  }>;
  verify(request: { findingId: string; headSha: string }): Promise<Verification>;
}

/** Execute only the pinned example's four-stage synthetic graph, without publication. */
export async function runIncrementalWorkflowSmoke(
  inputDocument: unknown,
  contentDigest: string,
  input: IncrementalReviewInput,
  handlers: IncrementalSmokeHandlers,
) {
  const document = WorkflowDocumentSchema.parse(inputDocument);
  const actualDigest = createHash('sha256').update(JSON.stringify(document)).digest('hex');
  if (actualDigest !== contentDigest) throw new Error('Workflow content pin mismatch');
  const expected = [
    ['start', 'trigger', ''],
    ['previous-findings', 'context_transform', 'start'],
    ['changed-code-verifier', 're_review', 'previous-findings'],
    ['finish', 'finish', 'changed-code-verifier'],
  ];
  if (
    document.key !== 'fixture-incremental' ||
    document.version !== 1 ||
    document.nodes.length !== expected.length ||
    expected.some(([id, type, dependency]) => {
      const node = document.nodes.find((candidate) => candidate.id === id);
      return !node || node.type !== type || node.dependsOn.join(',') !== dependency;
    })
  )
    throw new Error('Unsupported smoke workflow');
  const review = document.nodes.find((node) => node.id === 'changed-code-verifier');
  if (
    review?.type !== 're_review' ||
    review.config.scope !== 'changed_files' ||
    review.config.maxIterations !== 1
  )
    throw new Error('Unsupported smoke re-review');

  const ledger: WorkflowCompletionLedger = {
    key: document.key,
    version: document.version,
    contentDigest,
    records: [],
  };
  const trace: string[] = [];
  let plan: Plan | undefined;
  let verifications: Verification[] = [];
  let graph = replayWorkflowGraph(document, contentDigest, ledger);
  while (graph.ready.length > 0) {
    const id = graph.ready[0]!;
    trace.push(id);
    let status: 'succeeded' | 'failed' = 'succeeded';
    try {
      if (id === 'previous-findings') plan = planIncrementalReview(input);
      if (id === 'changed-code-verifier') {
        if (!plan) throw new Error('Missing plan');
        for (const agentId of plan.agents) {
          const response = await handlers.specialist({ agentId, headSha: plan.headSha });
          if (
            !response ||
            response.agentId !== agentId ||
            response.headSha !== plan.headSha ||
            response.status !== 'completed'
          )
            throw new Error('Invalid specialist response');
        }
        const verified: Verification[] = [];
        for (const request of plan.verifications) {
          const response = await handlers.verify({ ...request });
          const findingId = response?.findingId;
          const headSha = response?.headSha;
          const responseStatus = response?.status;
          if (
            !response ||
            findingId !== request.findingId ||
            headSha !== request.headSha ||
            (responseStatus !== 'open' && responseStatus !== 'closed')
          )
            throw new Error('Invalid verification response');
          verified.push({
            findingId,
            headSha,
            status: responseStatus,
          });
        }
        verifications = verified;
      }
    } catch {
      status = 'failed';
    }
    ledger.records.push({ nodeId: id, status });
    graph = replayWorkflowGraph(document, contentDigest, ledger);
  }
  return {
    outcome: ledger.records.some((record) => record.status === 'failed')
      ? ('failed' as const)
      : ('completed' as const),
    trace,
    graph,
    plan,
    verifications,
  };
}
