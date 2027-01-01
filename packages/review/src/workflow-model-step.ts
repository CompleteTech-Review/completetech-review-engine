import { WorkflowNodeSchema } from '@ctr/core';
import { z } from 'zod';
import { buildWorkflowTurnContext } from './workflow-turn-context.js';
import { withTurnContextLineage, type TurnContextLineagePorts } from './turn-context-lineage.js';

const text = z.string().min(1).max(1024);
const bindingSchema = z.strictObject({
  tenantId: text,
  runId: text,
  headSha: z.string().regex(/^[0-9a-f]{40}$/),
});
const modelSchema = z.strictObject({ provider: text, model: text, modelRevision: text });
const resultSchema = z.strictObject({
  binding: bindingSchema,
  nodeId: text,
  model: modelSchema,
  output: z.string().max(8_388_608),
  outputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  costMicrousd: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
type Binding = z.infer<typeof bindingSchema>;
type Model = z.infer<typeof modelSchema>;
export interface SyntheticTurnRequest {
  readonly binding: Readonly<Binding>;
  readonly nodeId: string;
  readonly model: Readonly<Model>;
  readonly context: Readonly<{ encodedContext: string; byteLength: number }>;
  readonly maxOutputTokens: number;
  readonly maxCostMicrousd: number;
  readonly deadline: number;
  readonly signal: AbortSignal;
}
export type SyntheticTurnExecutor = (request: SyntheticTurnRequest) => Promise<unknown>;
export interface WorkflowModelStepInput {
  readonly node: unknown;
  readonly binding: unknown;
  readonly base: unknown;
  readonly prior?: unknown;
  readonly budgetBytes: number;
  /** Absolute Unix time in milliseconds, supplied by the trusted caller. */
  readonly deadline: number;
  readonly signal?: AbortSignal;
  /** Optional durable lineage ports and stable parent/child snapshot IDs. */
  readonly lineage?: TurnContextLineagePorts;
}

/** Offline composition boundary; caller authorizes the node, binding, base and prior. */
export async function executeWorkflowModelStep(
  input: WorkflowModelStepInput,
  execute: SyntheticTurnExecutor,
) {
  const signal = input.signal;
  const started = Date.now();
  const parsed = WorkflowNodeSchema.parse(input.node);
  if (parsed.type !== 'model_turn') throw new Error('invalid_node');
  const binding = bindingSchema.parse(input.binding);
  const { id, dependsOn, config } = parsed;
  const model = {
    provider: config.provider,
    model: config.model,
    modelRevision: config.modelRevision,
  };
  if (!Number.isSafeInteger(input.deadline)) throw new Error('invalid_deadline');
  const deadline = Math.min(input.deadline, started + config.timeoutMs);
  if (signal?.aborted) throw new Error('cancelled');
  if (Date.now() >= deadline) throw new Error('deadline_exceeded');
  const common = {
    binding,
    base: input.base,
    turn: { id, dependsOn, model },
    budgetBytes: input.budgetBytes,
  };
  if (config.context === 'fresh' && input.prior !== undefined) throw new Error('unexpected_prior');
  const context = buildWorkflowTurnContext(
    config.context === 'fresh'
      ? { ...common, mode: 'fresh' }
      : { ...common, mode: 'continued', prior: input.prior },
  );
  if (signal?.aborted) throw new Error('cancelled');
  if (Date.now() >= deadline) throw new Error('deadline_exceeded');
  const executor = input.lineage ? withTurnContextLineage(execute, input.lineage) : execute;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const cancellation = new Promise<never>((_resolve, reject) => {
      onAbort = () => {
        controller.abort();
        reject(new Error('cancelled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(
        () => {
          controller.abort();
          reject(new Error('deadline_exceeded'));
        },
        Math.max(0, deadline - Date.now()),
      );
      if (signal?.aborted) onAbort();
    });
    const request: SyntheticTurnRequest = Object.freeze({
      binding: Object.freeze({ ...binding }),
      nodeId: id,
      model: Object.freeze({ ...model }),
      context,
      maxOutputTokens: config.maxOutputTokens,
      maxCostMicrousd: config.maxCostMicrousd,
      deadline,
      signal: controller.signal,
    });
    const raw = await Promise.race([
      Promise.resolve().then(() => {
        if (controller.signal.aborted) throw new Error('cancelled');
        if (Date.now() >= deadline) throw new Error('deadline_exceeded');
        return executor(request);
      }),
      cancellation,
    ]);
    if (signal?.aborted) throw new Error('cancelled');
    if (Date.now() >= deadline) {
      controller.abort();
      throw new Error('deadline_exceeded');
    }
    const result = resultSchema.parse(raw);
    if (
      result.nodeId !== id ||
      result.binding.tenantId !== binding.tenantId ||
      result.binding.runId !== binding.runId ||
      result.binding.headSha !== binding.headSha ||
      result.model.provider !== model.provider ||
      result.model.model !== model.model ||
      result.model.modelRevision !== model.modelRevision ||
      result.outputTokens > config.maxOutputTokens ||
      result.costMicrousd > config.maxCostMicrousd ||
      Buffer.byteLength(result.output) > 8_388_608
    )
      throw new Error('invalid_result');
    if (signal?.aborted) throw new Error('cancelled');
    if (Date.now() >= deadline) {
      controller.abort();
      throw new Error('deadline_exceeded');
    }
    return Object.freeze({
      status: 'completed' as const,
      nodeId: id,
      binding: Object.freeze({ ...binding }),
      model: Object.freeze({ ...model }),
      outputTokens: result.outputTokens,
      costMicrousd: result.costMicrousd,
    });
  } finally {
    if (Date.now() >= deadline) controller.abort();
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener('abort', onAbort);
  }
}
