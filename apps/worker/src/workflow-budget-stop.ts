import {
  FindingSchema,
  SpendGateDecisionSchema,
  budgetStateFromGate,
  type BudgetState,
  type Finding,
} from '@ctr/core';

type StageResult = {
  id: string;
  required: boolean;
  status: 'completed' | 'waiting' | 'stopped_budget';
};

export type WorkflowBudgetResult = {
  outcome: 'continue' | 'budget_stopped';
  completeness: 'complete' | 'incomplete';
  budget: BudgetState;
  findings: Finding[];
  stages: StageResult[];
};

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected an object');
  }
  return value as Record<string, unknown>;
}

/** Project a supplied stage snapshot and spend observation; neither grants execution. */
export function decideWorkflowBudgetStop(input: unknown): WorkflowBudgetResult {
  const data = record(input);
  const gate = SpendGateDecisionSchema.parse(data.gate);
  if (!Array.isArray(data.stages)) throw new Error('stages must be an array');
  const ids = new Set<string>();
  const findings: Finding[] = [];
  const stages: StageResult[] = data.stages.map((value: unknown) => {
    const stage = record(value);
    if (typeof stage.id !== 'string' || stage.id.trim().length === 0 || ids.has(stage.id)) {
      throw new Error('stage IDs must be nonempty and unique');
    }
    ids.add(stage.id);
    if (
      typeof stage.required !== 'boolean' ||
      (stage.status !== 'completed' && stage.status !== 'pending')
    ) {
      throw new Error('stage requirement and status must be explicit');
    }
    if (
      !Array.isArray(stage.findings) ||
      (stage.status === 'pending' && stage.findings.length > 0)
    ) {
      throw new Error('only completed stages may contain findings');
    }
    findings.push(...stage.findings.map((finding: unknown) => FindingSchema.parse(finding)));
    return {
      id: stage.id,
      required: stage.required,
      status:
        stage.status === 'completed'
          ? 'completed'
          : !gate.allowed && !stage.required
            ? 'stopped_budget'
            : 'waiting',
    };
  });
  return {
    outcome: gate.allowed ? 'continue' : 'budget_stopped',
    completeness: stages.some((stage) => stage.required && stage.status !== 'completed')
      ? 'incomplete'
      : 'complete',
    budget: budgetStateFromGate(gate),
    findings,
    stages,
  };
}
