import { parseTree, type Node } from 'jsonc-parser';
import type { Validation } from './workflow-data';

export type ModelSelection = {
  index: number;
  id: string;
  provider: string;
  model: string;
  modelRevision: string;
  reasons: string[];
  start: number;
  end: number;
};

// Match JSON.parse's last value for repeated keys, including escaped key names.
function property(node: Node | undefined, name: string) {
  if (node?.type !== 'object') return undefined;
  return node.children?.findLast((item) => item.children?.[0]?.value === name)?.children?.[1];
}

function stringProperty(node: Node | undefined, name: string): string | undefined {
  const value = property(node, name)?.value;
  return typeof value === 'string' ? value : undefined;
}

// Only called for the exact JSON source already accepted by parseDraft.
export function modelSelections(source: string, result: Validation): ModelSelection[] {
  if (!result.graphValid) return [];
  const nodes = property(parseTree(source), 'nodes');
  if (nodes?.type !== 'array') return [];

  const selections = new Map<string, ModelSelection>();
  nodes.children?.forEach((node, index) => {
    if (stringProperty(node, 'type') !== 'model_turn') return;
    const id = stringProperty(node, 'id');
    const config = property(node, 'config');
    const provider = stringProperty(config, 'provider');
    const model = stringProperty(config, 'model');
    const modelRevision = stringProperty(config, 'modelRevision');
    if (!id || !config || !provider || !model || !modelRevision) return;

    selections.set(String(index), {
      index,
      id,
      provider,
      model,
      modelRevision,
      reasons: [],
      start: config.offset,
      end: config.offset + config.length,
    });
  });

  for (const { code, path, message } of result.errors) {
    if (code !== 'model_turn_unavailable' || path.length !== 3) continue;
    const [collection, index, field] = path;
    if (collection === 'nodes' && index && field === 'config') {
      selections
        .get(index)
        ?.reasons.push(message.trim() || 'This pin is missing from the tenant inventory.');
    }
  }
  return [...selections.values()];
}
