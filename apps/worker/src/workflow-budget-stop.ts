import {
  AccessFirstFindingSchema,
  ApiShieldFindingSchema,
  ArchGuardFindingSchema,
  CleanCodeFindingSchema,
  CostWiseFindingSchema,
  DataGuardFindingSchema,
  DataStewardFindingSchema,
  DocSmithFindingSchema,
  FindingSchema,
  FrontendForgeFindingSchema,
  InfraSentryFindingSchema,
  ModelGuardFindingSchema,
  PipelineGuardFindingSchema,
  PolicyAuditFindingSchema,
  RaceWatchFindingSchema,
  RecoveryGuardFindingSchema,
  ReleaseGuardFindingSchema,
  ResilienceGuardFindingSchema,
  SignalWatchFindingSchema,
  SpecTraceFindingSchema,
  SpendGateDecisionSchema,
  SupplyShieldFindingSchema,
  TestPilotFindingSchema,
  budgetStateFromGate,
  type BudgetState,
  type Finding,
} from '@ctr/core';

const specialistSchemas = new Map<string, { parse(value: unknown): Finding }>([
  ['access-first', AccessFirstFindingSchema],
  ['api-shield', ApiShieldFindingSchema],
  ['arch-guard', ArchGuardFindingSchema],
  ['clean-code', CleanCodeFindingSchema],
  ['cost-wise', CostWiseFindingSchema],
  ['data-guard', DataGuardFindingSchema],
  ['data-steward', DataStewardFindingSchema],
  ['doc-smith', DocSmithFindingSchema],
  ['frontend-forge', FrontendForgeFindingSchema],
  ['infra-sentry', InfraSentryFindingSchema],
  ['model-guard', ModelGuardFindingSchema],
  ['pipeline-guard', PipelineGuardFindingSchema],
  ['policy-audit', PolicyAuditFindingSchema],
  ['race-watch', RaceWatchFindingSchema],
  ['recovery-guard', RecoveryGuardFindingSchema],
  ['release-guard', ReleaseGuardFindingSchema],
  ['resilience-guard', ResilienceGuardFindingSchema],
  ['signal-watch', SignalWatchFindingSchema],
  ['spec-trace', SpecTraceFindingSchema],
  ['supply-shield', SupplyShieldFindingSchema],
  ['test-pilot', TestPilotFindingSchema],
]);

function parseFinding(value: unknown): Finding {
  const data = record(value);
  const schema = typeof data.agentId === 'string' ? specialistSchemas.get(data.agentId) : undefined;
  return (schema ?? FindingSchema).parse(value);
}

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

function denseArray(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array`);
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) throw new Error(`${name} must not contain holes`);
  }
  return value;
}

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
  const stageValues = denseArray(data.stages, 'stages');
  const ids = new Set<string>();
  const findings: Finding[] = [];
  const stages: StageResult[] = stageValues.map((value: unknown) => {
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
    if (!Array.isArray(stage.findings)) {
      throw new Error('only completed stages may contain findings');
    }
    const stageFindings = denseArray(stage.findings, 'findings');
    if (stage.status === 'pending' && stageFindings.length > 0) {
      throw new Error('only completed stages may contain findings');
    }
    findings.push(...stageFindings.map(parseFinding));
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
