import { parentPort, workerData } from 'node:worker_threads';
import ts from 'typescript';
import { createHash } from 'node:crypto';

interface Request {
  files: { path: string; content: string }[];
  specs: { file: string; rule: string; line?: number; column?: number; discriminator?: string }[];
  mock: boolean;
  observer?: { path: string; target: string };
}
interface Candidate {
  node: ts.Node;
  scope: string;
  identity: string | null;
  line: number;
  start: number;
  end: number;
}
const fail = (): never => {
  throw new Error('FINGERPRINT_UNANCHORABLE');
};
const input = workerData as Request;

// An intentionally small AST codec. Unknown expressions fail closed.
function encode(n: ts.Node, sf: ts.SourceFile): unknown {
  if (
    ts.isIdentifier(n) ||
    ts.isStringLiteral(n) ||
    ts.isNumericLiteral(n) ||
    n.kind === ts.SyntaxKind.TrueKeyword ||
    n.kind === ts.SyntaxKind.FalseKeyword ||
    n.kind === ts.SyntaxKind.NullKeyword ||
    n.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral
  )
    return [
      n.kind,
      ts.isStringLiteral(n) || n.kind === ts.SyntaxKind.NoSubstitutionTemplateLiteral
        ? n.getText(sf).replace(/\r\n?/g, '\n')
        : n.getText(sf),
    ];
  if (ts.isCallExpression(n))
    return [
      'call',
      !!n.questionDotToken,
      encode(n.expression, sf),
      n.typeArguments?.map((x) => encode(x, sf)) ?? null,
      n.arguments.map((x) => encode(x, sf)),
    ];
  if (ts.isPropertyAccessExpression(n))
    return ['property', !!n.questionDotToken, encode(n.expression, sf), encode(n.name, sf)];
  if (ts.isElementAccessExpression(n))
    return [
      'element',
      !!n.questionDotToken,
      encode(n.expression, sf),
      encode(n.argumentExpression, sf),
    ];
  if (ts.isBinaryExpression(n))
    return ['binary', n.operatorToken.kind, encode(n.left, sf), encode(n.right, sf)];
  if (ts.isPrefixUnaryExpression(n)) return ['prefix', n.operator, encode(n.operand, sf)];
  if (ts.isPostfixUnaryExpression(n)) return ['postfix', n.operator, encode(n.operand, sf)];
  if (ts.isParenthesizedExpression(n)) return ['paren', encode(n.expression, sf)];
  if (ts.isArrayLiteralExpression(n))
    return [
      'array',
      n.elements.map((x) =>
        x.kind === ts.SyntaxKind.OmittedExpression ? ['hole'] : encode(x, sf),
      ),
    ];
  if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
    if (
      n.type ||
      n.exclamationToken ||
      !ts.isVariableDeclarationList(n.parent) ||
      !ts.isVariableStatement(n.parent.parent)
    )
      return fail();
    return [
      'variable',
      n.parent.flags & (ts.NodeFlags.Const | ts.NodeFlags.Let | ts.NodeFlags.Using),
      n.parent.parent.modifiers?.map((m) => m.kind) ?? [],
      encode(n.name, sf),
      encode(n.initializer, sf),
    ];
  }
  if (ts.isExpressionStatement(n)) return ['expression', encode(n.expression, sf)];
  if (ts.isReturnStatement(n)) return ['return', n.expression ? encode(n.expression, sf) : null];
  return fail();
}
function isEval(n: ts.Node): n is ts.CallExpression & { expression: ts.Identifier } {
  return ts.isCallExpression(n) && ts.isIdentifier(n.expression) && n.expression.text === 'eval';
}
function run() {
  if (ts.version !== '5.9.3') fail();
  const indexes = new Map<
    string,
    {
      candidates: Candidate[];
      source: ts.SourceFile;
      scopes: Map<string, number>;
      starts: number[];
    }
  >();
  let combinedNodes = 0;
  let combinedCandidates = 0;
  let combinedAnchorBytes = 0;
  let reservedEncodingBytes = 0;
  let encodingVisits = 0;
  const scopeKey = (parts: string[]) => {
    if (input.observer) {
      let bound = 2;
      for (const part of parts) {
        if (++encodingVisits > 100000) throw new Error('FINGERPRINT_RESOURCE_LIMIT');
        bound += 4 + part.length * 6;
        if (bound > 65536 || reservedEncodingBytes + bound > 1024 * 1024)
          throw new Error('FINGERPRINT_RESOURCE_LIMIT');
      }
      if (bound > 65536 || reservedEncodingBytes + bound > 1024 * 1024)
        throw new Error('FINGERPRINT_RESOURCE_LIMIT');
      reservedEncodingBytes += bound;
    }
    return JSON.stringify(parts);
  };
  for (const file of input.files) {
    if (!/\.(?:[cm]?[jt]s|[jt]sx)$/i.test(file.path)) continue;
    const sf = ts.createSourceFile(
      file.path,
      file.content,
      ts.ScriptTarget.Latest,
      true,
      /\.tsx$/i.test(file.path)
        ? ts.ScriptKind.TSX
        : /\.jsx$/i.test(file.path)
          ? ts.ScriptKind.JSX
          : /\.[cm]?ts$/i.test(file.path)
            ? ts.ScriptKind.TS
            : ts.ScriptKind.JS,
    );
    if ((sf as ts.SourceFile & { parseDiagnostics: readonly unknown[] }).parseDiagnostics.length)
      fail();
    const starts = [0];
    for (let i = 0; i < file.content.length; i++) if (file.content[i] === '\n') starts.push(i + 1);
    const lineAt = (position: number) => {
      let low = 0,
        high = starts.length;
      while (low + 1 < high) {
        const mid = (low + high) >>> 1;
        if (starts[mid]! <= position) low = mid;
        else high = mid;
      }
      return low + 1;
    };
    const candidates: Candidate[] = [];
    const scopes = new Map<string, number>();
    let count = 0;
    function visit(node: ts.Node, scope: string[], depth: number) {
      if (++count > 100000 || depth > 256 || (input.observer && ++combinedNodes > 100000))
        throw new Error('FINGERPRINT_RESOURCE_LIMIT');
      if (input.observer && ts.isCallExpression(node) && !isEval(node)) {
        // Any eval reference in an unsupported callee might be related. Scan it
        // conservatively, with the same finite observer work counter.
        let related = false;
        const inspect = (part: ts.Node, level: number) => {
          if (++encodingVisits > 100000 || level > 256)
            throw new Error('FINGERPRINT_RESOURCE_LIMIT');
          if ((ts.isIdentifier(part) || ts.isStringLiteral(part)) && part.text === 'eval')
            related = true;
          ts.forEachChild(part, (child) => inspect(child, level + 1));
        };
        inspect(node.expression, 0);
        if (related) return fail();
      }
      if (input.observer && isEval(node) && ++combinedCandidates > 10000)
        throw new Error('FINGERPRINT_RESOURCE_LIMIT');
      let next = scope;
      if (ts.isClassLike(node)) {
        next = [...scope, node.name ? `class:${node.name.text}` : '<anonymous>'];
        const key = scopeKey(next);
        scopes.set(key, (scopes.get(key) ?? 0) + 1);
      } else if (ts.isFunctionLike(node) && 'body' in node && node.body) {
        let name: string | undefined;
        if (ts.isConstructorDeclaration(node)) name = 'constructor';
        else if (node.name && (ts.isIdentifier(node.name) || ts.isPrivateIdentifier(node.name)))
          name = node.name.text;
        else if (
          (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
          (ts.isVariableDeclaration(node.parent) ||
            (ts.isArrowFunction(node) && ts.isPropertyDeclaration(node.parent))) &&
          ts.isIdentifier(node.parent.name)
        )
          name = node.parent.name.text;
        next = [...scope, name ? `${node.kind}:${name}` : '<anonymous>'];
        const key = scopeKey(next);
        scopes.set(key, (scopes.get(key) ?? 0) + 1);
      }
      if (
        isEval(node) ||
        (!input.observer &&
          (ts.isExpressionStatement(node) ||
            ts.isReturnStatement(node) ||
            ts.isVariableDeclaration(node)))
      ) {
        if (input.observer) {
          // Reserve a conservative upper bound before creating the encoded object
          // or JSON strings. Six bytes per source UTF-16 unit covers JSON escaping;
          // per-node overhead covers tuple tags, punctuation and numeric kinds.
          let reservation = 128;
          for (const part of next) reservation += 24 + part.length * 36;
          const reserve = (part: ts.Node, level: number) => {
            if (++encodingVisits > 100000 || level > 256)
              throw new Error('FINGERPRINT_RESOURCE_LIMIT');
            reservation += 64 + part.getWidth(sf) * 6;
            if (reservation > 65536 || reservedEncodingBytes + reservation > 1024 * 1024)
              throw new Error('FINGERPRINT_RESOURCE_LIMIT');
            ts.forEachChild(part, (child) => reserve(child, level + 1));
          };
          reserve(node, 0);
          reservedEncodingBytes += reservation;
        }
        let identity: string | null = null;
        try {
          identity = JSON.stringify(encode(node, sf));
        } catch {
          /* Rejected if selected. */
        }
        const start = node.getStart(sf),
          end = node.getEnd();
        candidates.push({
          node,
          scope: scopeKey(next),
          identity,
          line: lineAt(start),
          start,
          end,
        });
      }
      ts.forEachChild(node, (child) => visit(child, next, depth + 1));
    }
    visit(sf, [], 0);
    indexes.set(file.path, { candidates, source: sf, scopes, starts });
  }
  if (input.observer) {
    const scan = (key: string) => {
      const index = indexes.get(key);
      if (!index) return fail();
      const counts = new Map<string, number>();
      const found: { fingerprint: string; line: number }[] = [];
      for (const c of index.candidates) {
        if (!isEval(c.node)) continue;
        if (
          c.identity === null ||
          c.scope.includes('<anonymous>') ||
          (c.scope !== '[]' && index.scopes.get(c.scope) !== 1)
        )
          return fail();
        // Reserve before either nested anchor JSON or the fingerprint tuple JSON.
        // Each original UTF-16 code unit can expand to at most six JSON ASCII
        // bytes per escaping pass. Scope and identity are escaped twice; path
        // once. Fixed tuple tags, delimiters and hash input are covered by 256.
        const tupleReservation =
          256 + input.observer!.path.length * 6 + (c.scope.length + c.identity.length) * 36;
        if (++encodingVisits > 100000 || reservedEncodingBytes + tupleReservation > 1024 * 1024)
          throw new Error('FINGERPRINT_RESOURCE_LIMIT');
        reservedEncodingBytes += tupleReservation;
        const anchor = JSON.stringify([c.scope, c.identity]);
        if (anchor.length > 65536) throw new Error('FINGERPRINT_RESOURCE_LIMIT');
        combinedAnchorBytes += Buffer.byteLength(anchor);
        if (combinedAnchorBytes > 1024 * 1024) throw new Error('FINGERPRINT_RESOURCE_LIMIT');
        counts.set(anchor, (counts.get(anchor) ?? 0) + 1);
        const fingerprint = createHash('sha256')
          .update(
            JSON.stringify([
              'ctr-finding/v2',
              'mock-reviewer',
              'security/no-eval',
              input.observer!.path,
              ['source', 'typescript-5.9.3/ast-v1', anchor, 'null'],
            ]),
          )
          .digest('hex')
          .slice(0, 32);
        found.push({ fingerprint, line: c.line });
      }
      if ([...counts.values()].some((n) => n !== 1)) return fail();
      const matches = found.filter((x) => x.fingerprint === input.observer!.target);
      if (matches.length > 1) return fail();
      return matches[0]?.line ?? null;
    };
    return [scan('prior/' + input.observer.path), scan('current/' + input.observer.path)];
  }
  const result = [];
  for (const spec of input.specs) {
    const index = indexes.get(spec.file);
    if (!index) return fail();
    let candidates = index.candidates.filter((c) =>
      spec.rule === 'security/no-eval' ? isEval(c.node) : !isEval(c.node),
    );
    if (input.mock) candidates = candidates.sort((a, b) => a.start - b.start).slice(0, 1);
    else {
      if (!Number.isSafeInteger(spec.line) || !spec.line || spec.line > index.starts.length)
        return fail();
      const starts = index.starts;
      const start = starts[spec.line - 1]!;
      const end = starts[spec.line] ?? index.source.end;
      if (spec.column !== undefined) {
        let columnEnd = end;
        if (columnEnd > start && index.source.text[columnEnd - 1] === '\n') {
          columnEnd--;
          if (columnEnd > start && index.source.text[columnEnd - 1] === '\r') columnEnd--;
        }
        if (
          !Number.isSafeInteger(spec.column) ||
          spec.column < 1 ||
          start + spec.column - 1 >= columnEnd
        )
          return fail();
        const offset = start + spec.column - 1;
        candidates = candidates
          .filter((c) => c.start <= offset && offset < c.end)
          .sort((a, b) => a.end - a.start - (b.end - b.start));
        if (
          candidates.length > 1 &&
          candidates[0]!.end - candidates[0]!.start === candidates[1]!.end - candidates[1]!.start
        )
          return fail();
        candidates = candidates.slice(0, 1);
      } else candidates = candidates.filter((c) => c.start < end && c.end > start);
    }
    if (input.mock && candidates.length === 0) {
      result.push(null);
      continue;
    }
    if (candidates.length !== 1) return fail();
    const c = candidates[0]!;
    if (c.identity === null) return fail();
    if (c.scope.includes('<anonymous>') || (c.scope !== '[]' && index.scopes.get(c.scope) !== 1))
      return fail();
    const duplicates = index.candidates.filter(
      (other) => other.scope === c.scope && other.identity === c.identity,
    );
    if (duplicates.length > 1 && !spec.discriminator) return fail();
    const anchor = JSON.stringify([c.scope, c.identity]);
    if (anchor.length > 65536) throw new Error('FINGERPRINT_RESOURCE_LIMIT');
    result.push({
      line: c.line,
      anchor,
      discriminator: JSON.stringify(spec.discriminator ?? null),
    });
  }
  return result;
}
try {
  parentPort!.postMessage({ result: run() });
} catch (error) {
  parentPort!.postMessage({
    error:
      error instanceof RangeError ||
      (error instanceof Error && error.message === 'FINGERPRINT_RESOURCE_LIMIT')
        ? 'RESOURCE_LIMIT'
        : 'UNANCHORABLE',
  });
}
