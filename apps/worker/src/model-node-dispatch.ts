import {
  executeWorkflowModelStep,
  transformWorkflowContext,
  type SyntheticTurnExecutor,
} from '@ctr/review';
import {
  dispatchWorkflowNodeWithObservation,
  type ObservedWorkflowNodeDispatchResult,
} from './workflow-stage-observations.js';
import {
  dispatchWorkflowNode,
  type WorkflowNodeDispatchInput,
  type WorkflowNodeDispatchResult,
  type WorkflowNodeHandlers,
} from './workflow-node-dispatch.js';

type Binding = { tenantId: string; runId: string; headSha: string };
type Model = { provider: string; model: string; modelRevision: string };
type Message = { role: 'user' | 'assistant'; content: string };
type Material = {
  binding: Binding;
  nodeId: string;
  content: string;
  model?: Model;
  transcript?: Message[];
};
type Options = {
  binding: Binding;
  base: unknown;
  budgetBytes: number;
  deadline: number;
  signal?: AbortSignal;
  execute: SyntheticTurnExecutor;
  redact?: (content: string) => string;
  maxStoreBytes: number;
  initial?: Material[];
};

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024;
}

function withOverrides(
  handlers: WorkflowNodeHandlers | undefined,
  overrides: WorkflowNodeHandlers,
) {
  if (!handlers) return overrides;
  return new Proxy(overrides, {
    get(target, key) {
      return Object.hasOwn(target, key) ? Reflect.get(target, key) : Reflect.get(handlers, key);
    },
  });
}

/** In-memory, run-bound adapter. The caller authenticates all inputs and serializes durable commits. */
export function createModelNodeDispatcher(options: Options) {
  const { execute, maxStoreBytes, budgetBytes, deadline, signal, redact } = options;
  const { tenantId, runId, headSha } = options.binding;
  if (
    !validId(tenantId) ||
    !validId(runId) ||
    typeof headSha !== 'string' ||
    !/^[0-9a-f]{40}$/.test(headSha)
  )
    throw new Error('invalid_material');
  const binding = { tenantId, runId, headSha };
  const base = structuredClone(options.base);
  if (!Number.isSafeInteger(maxStoreBytes) || maxStoreBytes < 1 || maxStoreBytes > 8_388_608)
    throw new Error('invalid_store_limit');
  const store = new Map<string, Material>();
  let size = 0;
  const active = new Set<string>();
  const terminal = new Set<string>();
  function save(value: Material) {
    const { binding: source, nodeId, content, model, transcript } = value;
    if (
      source?.tenantId !== binding.tenantId ||
      source.runId !== binding.runId ||
      source.headSha !== binding.headSha ||
      !validId(nodeId) ||
      typeof content !== 'string' ||
      store.has(nodeId)
    )
      throw new Error('invalid_material');

    // Only retain the plain fields included in the byte count.
    const item: Material = { binding, nodeId, content };
    if (model !== undefined) {
      const { provider, model: name, modelRevision } = model ?? {};
      if (!validId(provider) || !validId(name) || !validId(modelRevision))
        throw new Error('invalid_material');
      item.model = { provider, model: name, modelRevision };
    }
    if (transcript !== undefined) {
      if (!Array.isArray(transcript)) throw new Error('invalid_material');
      const count = transcript.length;
      if (!Number.isSafeInteger(count) || count < 0 || count > 1000)
        throw new Error('invalid_material');
      item.transcript = [];
      for (let index = 0; index < count; index++) {
        const message = transcript[index];
        const role = message?.role;
        const text = message?.content;
        if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string')
          throw new Error('invalid_material');
        item.transcript.push({ role, content: text });
      }
    }
    const bytes = Buffer.byteLength(JSON.stringify(item));
    if (size + bytes > maxStoreBytes || store.size >= 128) throw new Error('store_limit');
    store.set(item.nodeId, item);
    size += bytes;
  }
  for (const item of options.initial ?? []) save(item);
  function get(id: string): Material {
    const item = store.get(id);
    if (!item) throw new Error('missing_material');
    return structuredClone(item);
  }
  async function run(
    input: WorkflowNodeDispatchInput,
    clock?: () => number,
  ): Promise<
    Awaited<ReturnType<typeof dispatchWorkflowNode>> | ObservedWorkflowNodeDispatchResult
  > {
    const nodeId = input.nodeId;
    if (active.has(nodeId) || terminal.has(nodeId)) throw new Error('node_claimed');
    active.add(nodeId);
    try {
      const { router, finish } = input;
      const dispatchInput: WorkflowNodeDispatchInput = {
        nodeId,
        document: input.document,
        contentDigest: input.contentDigest,
        ledger: input.ledger,
        event: input.event,
        outputs: input.outputs,
        copyOutput: (value) => input.copyOutput(value),
        ...(router ? { router } : {}),
        ...(finish !== undefined ? { finish } : {}),
        handlers: withOverrides(input.handlers, {
          context_transform: ({ node }) => {
            if (signal?.aborted) throw new Error('cancelled');
            const source = get(node.dependsOn[0]!);
            const transformed = transformWorkflowContext(
              {
                binding,
                node,
                source: {
                  binding: source.binding,
                  nodeId: source.nodeId,
                  content: source.content,
                },
              },
              redact,
            );
            if (signal?.aborted) throw new Error('cancelled');
            save({ binding, nodeId: node.id, content: transformed.content });
            return transformed.metadata;
          },
          model_turn: async ({ node }) => {
            const predecessor =
              node.config.context === 'continued' ? get(node.dependsOn[0]!) : undefined;
            if (predecessor && (!predecessor.model || !predecessor.transcript))
              throw new Error('missing_transcript');
            let output: string | undefined;
            const outcome = await executeWorkflowModelStep(
              {
                node,
                binding,
                base,
                budgetBytes,
                deadline,
                ...(signal ? { signal } : {}),
                ...(predecessor
                  ? {
                      prior: {
                        binding: predecessor.binding,
                        turnId: predecessor.nodeId,
                        model: predecessor.model,
                        transcript: predecessor.transcript,
                      },
                    }
                  : {}),
              },
              async (request) => {
                const raw = structuredClone(await execute(request));
                if (
                  typeof raw === 'object' &&
                  raw !== null &&
                  'output' in raw &&
                  typeof raw.output === 'string'
                )
                  output = raw.output;
                return raw;
              },
            );
            if (output === undefined) throw new Error('missing_output');
            const transcript: Message[] = [
              ...(predecessor?.transcript ?? []),
              { role: 'assistant', content: output },
            ];
            if (signal?.aborted) throw new Error('cancelled');
            save({ binding, nodeId: node.id, model: outcome.model, content: output, transcript });
            return outcome;
          },
        }),
      };
      const result = clock
        ? await dispatchWorkflowNodeWithObservation(dispatchInput, { tenantId, runId }, clock)
        : await dispatchWorkflowNode(dispatchInput);
      const nodeResult = 'result' in result ? result.result : result;
      if (nodeResult.kind === 'executed') terminal.add(nodeId);
      return result;
    } finally {
      active.delete(nodeId);
    }
  }
  return {
    read(nodeId: string): Material | undefined {
      const item = store.get(nodeId);
      return item && structuredClone(item);
    },
    dispatch(input: WorkflowNodeDispatchInput): Promise<WorkflowNodeDispatchResult> {
      return run(input) as Promise<WorkflowNodeDispatchResult>;
    },
    dispatchObserved(input: WorkflowNodeDispatchInput, clock: () => number) {
      return run(input, clock) as Promise<ObservedWorkflowNodeDispatchResult>;
    },
  };
}
