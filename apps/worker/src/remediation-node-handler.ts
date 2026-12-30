import type { WorkflowNode } from '@ctr/core';
import { executeRemediationCycles, type CycleOperations } from './remediation-cycles.js';
import type { WorkflowNodeHandlers } from './workflow-node-dispatch.js';

type ReviewNode = Extract<WorkflowNode, { type: 're_review' }>;

export interface RemediationNodeHandlerOptions {
  /** Run identity established by the caller's authorization boundary. */
  runId: string;
  operations: CycleOperations;
  /** Trusted run-level cap, when configured by the caller. */
  verificationCap?: number;
  signal?: AbortSignal;
}

/** Bind trusted run context to the ready pinned node supplied by dispatch. */
export function createRemediationNodeHandler(
  options: RemediationNodeHandlerOptions,
): NonNullable<WorkflowNodeHandlers['re_review']> {
  const runId = options.runId;
  const verificationCap = options.verificationCap;
  const signal = options.signal;
  const operations = options.operations;
  return ({ node }: { node: ReviewNode }) =>
    executeRemediationCycles(
      {
        runId,
        node,
        ...(verificationCap !== undefined ? { verificationCap } : {}),
        ...(signal ? { signal } : {}),
      },
      operations,
    );
}
