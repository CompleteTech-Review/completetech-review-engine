import { findNodeAtLocation, parseTree, visit } from 'jsonc-parser';
import { parseDraft } from './workflow-data';

export type BuilderNode = { id: string; type: string };

export function readNodes(source: string): BuilderNode[] {
  const draft = parseDraft(source);
  const keys: Set<string>[] = [];
  visit(source, {
    onObjectBegin: () => {
      keys.push(new Set());
    },
    onObjectProperty: (key) => {
      const current = keys[keys.length - 1]!;
      if (current.has(key)) throw new Error('Duplicate object key');
      current.add(key);
    },
    onObjectEnd: () => {
      keys.pop();
    },
  });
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
    const tree = parseTree(source);
    const array = tree && findNodeAtLocation(tree, ['nodes']);
    const elements = array?.children;
    if (!elements || elements.length !== nodes.length) return null;
    const slices = elements.map(({ offset, length }) => source.slice(offset, offset + length));
    const [node] = slices.splice(from, 1);
    slices.splice(to, 0, node!);
    let result = source.slice(0, elements[0]!.offset);
    for (let i = 0; i < elements.length; i++) {
      const element = elements[i]!;
      result += slices[i];
      result += source.slice(
        element.offset + element.length,
        elements[i + 1]?.offset ?? source.length,
      );
    }
    return result;
  } catch {
    return null;
  }
}
