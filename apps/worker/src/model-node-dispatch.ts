import {
  executeWorkflowModelStep,
  transformWorkflowContext,
  type SyntheticTurnExecutor,
} from '@ctr/review';
import { dispatchWorkflowNode, type WorkflowNodeDispatchInput } from './workflow-node-dispatch.js';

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

/** In-memory, run-bound adapter. The caller authenticates all inputs and serializes durable commits. */
export function createModelNodeDispatcher(options: Options) {
  const binding = structuredClone(options.binding);
  const base = structuredClone(options.base);
  if (
    !Number.isSafeInteger(options.maxStoreBytes) ||
    options.maxStoreBytes < 1 ||
    options.maxStoreBytes > 8_388_608
  )
    throw new Error('invalid_store_limit');
  const store = new Map<string, Material>();
  let size = 0;
  const active = new Set<string>();
  const terminal = new Set<string>();
  function save(value: Material) {
    const item = structuredClone(value);
    if (
      item.binding.tenantId !== binding.tenantId ||
      item.binding.runId !== binding.runId ||
      item.binding.headSha !== binding.headSha ||
      typeof item.nodeId !== 'string' ||
      !item.nodeId ||
      item.nodeId.length > 1024 ||
      typeof item.content !== 'string' ||
      store.has(item.nodeId)
    )
      throw new Error('invalid_material');
    if (
      item.transcript &&
      (item.transcript.length > 1000 ||
        item.transcript.some(
          (message) =>
            !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string',
        ))
    )
      throw new Error('invalid_material');
    const bytes = Buffer.byteLength(JSON.stringify(item));
    if (size + bytes > options.maxStoreBytes || store.size >= 128) throw new Error('store_limit');
    store.set(item.nodeId, item);
    size += bytes;
  }
  for (const item of options.initial ?? []) save(item);
  function get(id: string): Material {
    const item = store.get(id);
    if (!item) throw new Error('missing_material');
    return structuredClone(item);
  }
  return {
    read(nodeId: string): Material | undefined {
      const item = store.get(nodeId);
      return item && structuredClone(item);
    },
    async dispatch(input: WorkflowNodeDispatchInput) {
      if (active.has(input.nodeId) || terminal.has(input.nodeId)) throw new Error('node_claimed');
      active.add(input.nodeId);
      try {
        const result = await dispatchWorkflowNode({
          ...input,
          handlers: {
            ...input.handlers,
            context_transform: ({ node }) => {
              if (options.signal?.aborted) throw new Error('cancelled');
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
                options.redact,
              );
              if (options.signal?.aborted) throw new Error('cancelled');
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
                  budgetBytes: options.budgetBytes,
                  deadline: options.deadline,
                  ...(options.signal ? { signal: options.signal } : {}),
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
                  const raw = structuredClone(await options.execute(request));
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
              save({ binding, nodeId: node.id, model: outcome.model, content: output, transcript });
              return outcome;
            },
          },
        });
        if (result.kind === 'executed') terminal.add(input.nodeId);
        return result;
      } finally {
        active.delete(input.nodeId);
      }
    },
  };
}
