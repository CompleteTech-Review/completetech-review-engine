import { parseDraft, previewDraft } from './workflow-data';

export type BuilderNode = { id: string; type: string };

export function readNodes(source: string): BuilderNode[] {
  const draft = parseDraft(source);
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw new Error('Invalid draft');
  const nodes = (draft as Record<string, unknown>).nodes;
  if (!Array.isArray(nodes) || nodes.length > 128) throw new Error('Invalid nodes');
  const ids = new Set<string>();
  for (const node of nodes) {
    if (
      !node ||
      typeof node !== 'object' ||
      Array.isArray(node) ||
      typeof node.id !== 'string' ||
      !node.id ||
      typeof node.type !== 'string' ||
      !node.type ||
      ids.has(node.id)
    )
      throw new Error('Invalid node');
    ids.add(node.id);
  }
  return nodes as BuilderNode[];
}

export function moveNode(source: string, from: number, to: number): string | null {
  try {
    const nodes = readNodes(source);
    if (
      !Number.isInteger(from) ||
      !Number.isInteger(to) ||
      from < 0 ||
      to < 0 ||
      from >= nodes.length ||
      to >= nodes.length ||
      from === to
    )
      return null;
    const draft = parseDraft(source) as Record<string, unknown>;
    const ordered = [...(draft.nodes as unknown[])];
    const [node] = ordered.splice(from, 1);
    ordered.splice(to, 0, node);
    const result = { ...draft, nodes: ordered };
    const formatted = previewDraft(result);
    return new TextEncoder().encode(formatted).length <= 256 * 1024
      ? formatted
      : JSON.stringify(result);
  } catch {
    return null;
  }
}
