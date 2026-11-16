import { parentPort, workerData } from 'node:worker_threads';
import ts from 'typescript';

type Item = {
  kind: string;
  label: string;
  start: number;
  end: number;
  startLine: number;
  endLine: number;
};
try {
  if (ts.version !== '5.9.3') throw new Error('unavailable');
  const { path, content } = workerData as { path: string; content: string };
  const ext = path.toLowerCase().split('.').pop();
  const kind =
    ext === 'tsx'
      ? ts.ScriptKind.TSX
      : ext === 'jsx'
        ? ts.ScriptKind.JSX
        : ['js', 'mjs', 'cjs'].includes(ext ?? '')
          ? ts.ScriptKind.JS
          : ts.ScriptKind.TS;
  const source = ts.createSourceFile(path, content, ts.ScriptTarget.Latest, true, kind);
  if ((source as ts.SourceFile & { parseDiagnostics: readonly unknown[] }).parseDiagnostics.length)
    throw new Error('unavailable');
  const stack: Array<[ts.Node, number]> = [[source, 1]];
  let count = 0;
  while (stack.length) {
    const [node, depth] = stack.pop()!;
    if (++count > 100000 || depth > 256) throw new Error('resource_limit');
    ts.forEachChild(node, (child) => {
      stack.push([child, depth + 1]);
    });
  }
  const items: Item[] = [];
  const labels = new Set<string>();
  function add(node: ts.Node, name: ts.Identifier | undefined, type: string) {
    if (!name) throw new Error('unsupported');
    const label = name.text;
    if (!label || label.length > 1024 || Buffer.byteLength(label) > 1024)
      throw new Error('resource_limit');
    if (label.includes('\u0000') || /[\uD800-\uDFFF]/u.test(label) || labels.has(label))
      throw new Error('unsupported');
    labels.add(label);
    if (items.length >= 1000) throw new Error('resource_limit');
    const start = node.getStart(source, false),
      end = node.getEnd();
    items.push({
      kind: type,
      label,
      start,
      end,
      startLine: source.getLineAndCharacterOfPosition(start).line + 1,
      endLine: source.getLineAndCharacterOfPosition(end - 1).line + 1,
    });
  }
  for (const node of source.statements) {
    if (ts.isFunctionDeclaration(node)) add(node, node.name, 'function');
    else if (ts.isClassDeclaration(node)) add(node, node.name, 'class');
    else if (ts.isInterfaceDeclaration(node)) add(node, node.name, 'interface');
    else if (ts.isTypeAliasDeclaration(node)) add(node, node.name, 'type');
    else if (ts.isEnumDeclaration(node)) add(node, node.name, 'enum');
    else if (ts.isVariableStatement(node))
      for (const declaration of node.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) throw new Error('unsupported');
        add(declaration, declaration.name, 'variable');
      }
  }
  parentPort?.postMessage({ items });
} catch (error) {
  const reason =
    error instanceof Error && ['unsupported', 'resource_limit'].includes(error.message)
      ? error.message
      : 'unavailable';
  parentPort?.postMessage({ reason });
}
