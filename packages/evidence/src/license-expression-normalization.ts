/** Offline interpretation of caller-supplied package license observations. */
export interface LicenseObservation {
  readonly name: string;
  readonly version: string;
  readonly expression: string;
}
export interface LicenseNormalizationInput {
  readonly observations: readonly LicenseObservation[];
  readonly knownLicenses: readonly string[];
  readonly knownExceptions: readonly string[];
  readonly provenance: {
    readonly origin: 'executed' | 'caller_claimed' | 'model_inferred';
    readonly tool: string;
    readonly version: string;
  };
}
export type LicenseTree =
  | { readonly type: 'license'; readonly id: string }
  | { readonly type: 'with'; readonly license: LicenseTree; readonly exception: string }
  | { readonly type: 'and' | 'or'; readonly left: LicenseTree; readonly right: LicenseTree };
type Diagnostic =
  | { readonly code: 'unsupported-syntax' }
  | { readonly code: 'unknown-license' | 'unknown-exception'; readonly identifier: string };

const identifier = /^[A-Za-z0-9][A-Za-z0-9.-]*$/;
const reserved = new Set(['AND', 'OR', 'WITH', 'NONE', 'NOASSERTION']);
function validId(id: string): boolean {
  return (
    id.length <= 128 &&
    identifier.test(id) &&
    !reserved.has(id) &&
    !/^LicenseRef-/i.test(id) &&
    !/^DocumentRef-/i.test(id)
  );
}
function text(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= max &&
    value.trim().length > 0 &&
    ![...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}
function inventory(values: readonly string[]): Set<string> {
  if (!Array.isArray(values) || values.length > 10000) throw new Error('invalid inventory');
  const result = new Set<string>();
  for (let i = 0; i < values.length; i++) {
    const value = values[i];
    if (
      !Object.hasOwn(values, i) ||
      typeof value !== 'string' ||
      !validId(value) ||
      result.has(value)
    )
      throw new Error('invalid inventory');
    result.add(value);
  }
  return result;
}

function parse(
  source: string,
  licenses: Set<string>,
  exceptions: Set<string>,
):
  | {
      tree: LicenseTree;
      diagnostics: Diagnostic[];
    }
  | undefined {
  const tokens: string[] = [];
  let pos = 0;
  while (pos < source.length) {
    const match = /^(?:\s+|[()]|[A-Za-z0-9][A-Za-z0-9.-]*)/.exec(source.slice(pos));
    if (!match) return undefined;
    pos += match[0].length;
    if (!/^\s+$/.test(match[0])) tokens.push(match[0]);
    if (tokens.length > 512) return undefined;
  }
  let index = 0;
  const diagnostics: Diagnostic[] = [];
  const seen = new Set<string>();
  function unknown(code: 'unknown-license' | 'unknown-exception', id: string): void {
    const key = `${code}:${id}`;
    if (!seen.has(key)) {
      seen.add(key);
      diagnostics.push({ code, identifier: id });
    }
  }
  function atom(depth: number): LicenseTree {
    if (depth > 32) throw new Error('syntax');
    const token = tokens[index++];
    if (token === '(') {
      const node = disjunction(depth + 1);
      if (tokens[index++] !== ')') throw new Error('syntax');
      return node;
    }
    if (!token || !validId(token)) throw new Error('syntax');
    if (!licenses.has(token)) unknown('unknown-license', token);
    const node: LicenseTree = { type: 'license', id: token };
    if (tokens[index] !== 'WITH') return node;
    index++;
    const exception = tokens[index++];
    if (!exception || !validId(exception)) throw new Error('syntax');
    if (!exceptions.has(exception)) unknown('unknown-exception', exception);
    return { type: 'with', license: node, exception };
  }
  function conjunction(depth: number): LicenseTree {
    let node = atom(depth);
    while (tokens[index] === 'AND') {
      index++;
      node = { type: 'and', left: node, right: atom(depth) };
    }
    return node;
  }
  function disjunction(depth: number): LicenseTree {
    let node = conjunction(depth);
    while (tokens[index] === 'OR') {
      index++;
      node = { type: 'or', left: node, right: conjunction(depth) };
    }
    return node;
  }
  try {
    const tree = disjunction(0);
    if (index !== tokens.length) return undefined;
    return { tree, diagnostics };
  } catch {
    return undefined;
  }
}
function render(node: LicenseTree, parent = 0, right = false): string {
  if (node.type === 'license') return node.id;
  if (node.type === 'with') return `${render(node.license)} WITH ${node.exception}`;
  const precedence = node.type === 'and' ? 2 : 1;
  const value = `${render(node.left, precedence)} ${node.type.toUpperCase()} ${render(node.right, precedence, true)}`;
  return precedence < parent || (right && precedence === parent) ? `(${value})` : value;
}

export function normalizeLicenseObservations(input: LicenseNormalizationInput) {
  if (
    !input ||
    !Array.isArray(input.observations) ||
    input.observations.length > 2000 ||
    !input.provenance ||
    !['executed', 'caller_claimed', 'model_inferred'].includes(input.provenance.origin) ||
    !text(input.provenance.tool, 256) ||
    !text(input.provenance.version, 256)
  )
    throw new Error('invalid input');
  const licenses = inventory(input.knownLicenses);
  const exceptions = inventory(input.knownExceptions);
  let characters = 0;
  const packages = [];
  for (let i = 0; i < input.observations.length; i++) {
    const observation = input.observations[i];
    if (
      !Object.hasOwn(input.observations, i) ||
      !observation ||
      !text(observation.name, 1024) ||
      !text(observation.version, 1024) ||
      typeof observation.expression !== 'string' ||
      observation.expression.length > 8192
    )
      throw new Error('invalid observation');
    characters +=
      observation.name.length + observation.version.length + observation.expression.length;
    if (characters > 1000000) throw new Error('resource limit');
    const result = parse(observation.expression, licenses, exceptions);
    packages.push({
      name: observation.name,
      version: observation.version,
      expression: observation.expression,
      status: result
        ? result.diagnostics.length
          ? ('unknown' as const)
          : ('normalized' as const)
        : ('unsupported' as const),
      normalized: result ? render(result.tree) : null,
      tree: result?.tree ?? null,
      diagnostics: result?.diagnostics ?? [{ code: 'unsupported-syntax' as const }],
    });
  }
  return {
    validatorVersion: '1.0.0',
    provenance: {
      origin: input.provenance.origin,
      tool: input.provenance.tool,
      version: input.provenance.version,
    },
    evidenceLevel:
      input.provenance.origin === 'executed'
        ? ('static_tool' as const)
        : ('model_inferred' as const),
    packages,
  };
}
