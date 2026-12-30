import { decideWorkflowBudgetStop, type WorkflowBudgetResult } from './workflow-budget-stop.js';
import type { WorkflowNodeHandlers } from './workflow-node-dispatch.js';

type BudgetHandler = NonNullable<WorkflowNodeHandlers['budget']>;

export interface TrustedBudgetDecision {
  runId: string;
  nodeId: string;
  maxCostMicrousd: number;
  gate: unknown;
}

export interface BudgetPendingStage {
  id: string;
  required: boolean;
}

export interface BudgetNodeHandlerOptions {
  /** Run identity supplied by the trusted workflow caller. */
  runId: string;
  /** The exact node dispatched in this run. */
  nodeId: string;
  /** Decision and binding returned by the trusted spend caller. */
  decision: TrustedBudgetDecision;
  /** Trusted classification of every stage that has not completed. */
  pendingRoster: readonly BudgetPendingStage[];
}

/** Bind a trusted spend observation before processing dependency evidence. */
export function createBudgetNodeHandler(options: BudgetNodeHandlerOptions): BudgetHandler {
  return ({ node, dependencies }) => {
    if (node.id !== options.nodeId || node.config.exhaustion !== 'stop_optional') {
      throw new Error('Unsupported or mismatched budget node');
    }
    if (
      options.decision.runId !== options.runId ||
      options.decision.nodeId !== node.id ||
      options.decision.maxCostMicrousd !== node.config.maxCostMicrousd
    ) {
      throw new Error('Trusted spend decision binding mismatch');
    }

    const roster = denseArray(options.pendingRoster, 'pending roster');
    const rosterById = new Map<string, BudgetPendingStage>();
    for (const value of roster) {
      const stage = record(value);
      if (
        typeof stage.id !== 'string' ||
        stage.id.trim().length === 0 ||
        typeof stage.required !== 'boolean' ||
        rosterById.has(stage.id)
      ) {
        throw new Error('Pending roster entries must have unique IDs and explicit requirements');
      }
      rosterById.set(stage.id, { id: stage.id, required: stage.required });
    }

    const completed = new Map<string, unknown[]>();
    for (const [id, output] of Object.entries(dependencies)) {
      if (!rosterById.has(id))
        throw new Error('Dependency is missing from the trusted stage roster');
      const data = record(output);
      const findings = denseArray(data.findings, 'completed findings');
      completed.set(id, findings);
    }
    const stages = [...rosterById.values()].map((stage) => ({
      ...stage,
      status: completed.has(stage.id) ? ('completed' as const) : ('pending' as const),
      findings: completed.get(stage.id) ?? [],
    }));
    return decideWorkflowBudgetStop({ gate: options.decision.gate, stages });
  };
}

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Expected an object');
  }
  return value as Record<string, unknown>;
}

function denseArray(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array`);
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) throw new Error(`${name} must not contain holes`);
  }
  return value;
}

export type BudgetNodeHandlerResult = WorkflowBudgetResult;
