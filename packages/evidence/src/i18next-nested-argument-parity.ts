/** Compares caller-normalized arguments forwarded by bounded i18next nesting calls. */
export const I18NEXT_NESTED_ARGUMENT_PARITY_VERSION = '1.0.0';

export const I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS = {
  maxCalls: 20_000,
  maxNamespaceLength: 256,
  maxPathSegments: 32,
  maxPathSegmentLength: 1_024,
  maxIdentifierLength: 1_024,
  maxFileLength: 1_024,
  maxLine: 10_000_000,
  maxColumn: 1_000_000,
  maxTotalCharacters: 2_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface I18nextNestedArgumentLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
}

export interface I18nextNestedArgumentBinding {
  /** Interpolation argument name in the nested target call. */
  readonly argument: string;
  /** Caller-resolved identifier bound to that argument. */
  readonly variable: string;
}

export interface I18nextNestedArgumentCall {
  /** Caller-resolved nested target; keys and namespaces are opaque. */
  readonly target: { readonly namespace: string; readonly keyPath: readonly string[] };
  /** Stable zero-based occurrence among calls from the same caller key. */
  readonly occurrence: number;
  readonly location: I18nextNestedArgumentLocation;
  /** Dynamic options are unresolved; explicit empty arguments use explicit with []. */
  readonly options:
    | { readonly kind: 'explicit'; readonly bindings: readonly I18nextNestedArgumentBinding[] }
    | { readonly kind: 'dynamic' };
}

export interface I18nextNestedArgumentInventory {
  readonly caller: { readonly namespace: string; readonly keyPath: readonly string[] };
  readonly calls: readonly I18nextNestedArgumentCall[];
  readonly complete: boolean;
}

export interface I18nextNestedArgumentParityInput {
  readonly file: string;
  readonly source: I18nextNestedArgumentInventory;
  readonly target: I18nextNestedArgumentInventory;
}

export type I18nextNestedArgumentParityDiagnostic =
  | {
      readonly code: 'removed-argument';
      readonly argument: string;
      readonly variable: string;
      readonly location: I18nextNestedArgumentLocation;
    }
  | {
      readonly code: 'rebound-argument';
      readonly argument: string;
      readonly fromVariable: string;
      readonly toVariable: string;
      readonly sourceLocation: I18nextNestedArgumentLocation;
      readonly targetLocation: I18nextNestedArgumentLocation;
    }
  | {
      readonly code: 'unknown-arguments';
      readonly sourceLocation?: I18nextNestedArgumentLocation;
      readonly targetLocation?: I18nextNestedArgumentLocation;
    };

export interface I18nextNestedArgumentParityResult {
  readonly file: string;
  readonly validatorVersion: typeof I18NEXT_NESTED_ARGUMENT_PARITY_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'inconclusive';
  readonly diagnostics: readonly I18nextNestedArgumentParityDiagnostic[];
}

type Call = I18nextNestedArgumentCall;
const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
function plain(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return (
    (proto === Object.prototype || proto === null) &&
    Object.getOwnPropertySymbols(value).length === 0
  );
}
function dense(value: unknown): asserts value is readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('invalid input');
  for (let i = 0; i < value.length; i++)
    if (!Object.hasOwn(value, i)) throw new Error('invalid input');
}

export function compareI18nextNestedArgumentParity(
  input: I18nextNestedArgumentParityInput,
): I18nextNestedArgumentParityResult {
  if (
    !plain(input) ||
    typeof input.file !== 'string' ||
    !input.file.trim() ||
    input.file.length > I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxFileLength
  )
    throw new Error('invalid input');
  let chars = input.file.length;
  const text = (value: unknown, max: number): string => {
    if (typeof value !== 'string' || !value.trim() || value.length > max)
      throw new Error('invalid input');
    chars += value.length;
    if (chars > I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxTotalCharacters)
      throw new Error('resource limit');
    return value;
  };
  const path = (raw: unknown): string[] => {
    dense(raw);
    if (!raw.length || raw.length > I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxPathSegments)
      throw new Error('invalid input');
    return raw.map((part) =>
      text(part, I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxPathSegmentLength),
    );
  };
  const location = (raw: unknown): I18nextNestedArgumentLocation => {
    if (!plain(raw)) throw new Error('invalid input');
    const file = text(raw.file, I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxFileLength);
    if (
      !Number.isSafeInteger(raw.line) ||
      (raw.line as number) < 1 ||
      (raw.line as number) > I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxLine ||
      !Number.isSafeInteger(raw.column) ||
      (raw.column as number) < 1 ||
      (raw.column as number) > I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxColumn
    )
      throw new Error('invalid input');
    return { file, line: raw.line as number, column: raw.column as number };
  };
  const inventory = (raw: unknown): { caller: string; calls: Call[]; complete: boolean } => {
    if (!plain(raw) || typeof raw.complete !== 'boolean' || !plain(raw.caller))
      throw new Error('invalid input');
    const callerNamespace = text(
      raw.caller.namespace,
      I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxNamespaceLength,
    );
    const callerPath = path(raw.caller.keyPath);
    dense(raw.calls);
    if (raw.calls.length > I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxCalls)
      throw new Error('resource limit');
    const caller = JSON.stringify([callerNamespace, callerPath]);
    const seen = new Set<string>();
    const calls: Call[] = raw.calls.map((item) => {
      if (!plain(item) || !plain(item.target) || !plain(item.options))
        throw new Error('invalid input');
      const namespace = text(
        item.target.namespace,
        I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxNamespaceLength,
      );
      const keyPath = path(item.target.keyPath);
      if (
        !Number.isSafeInteger(item.occurrence) ||
        (item.occurrence as number) < 0 ||
        (item.occurrence as number) > I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxCalls
      )
        throw new Error('invalid input');
      const loc = location(item.location);
      const id = JSON.stringify([namespace, keyPath, item.occurrence]);
      if (seen.has(id)) throw new Error('invalid input');
      seen.add(id);
      let options: Call['options'];
      if (item.options.kind === 'dynamic') options = { kind: 'dynamic' };
      else if (item.options.kind === 'explicit') {
        dense(item.options.bindings);
        const bindings = item.options.bindings.map((binding) => {
          if (!plain(binding)) throw new Error('invalid input');
          return {
            argument: text(
              binding.argument,
              I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxIdentifierLength,
            ),
            variable: text(
              binding.variable,
              I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxIdentifierLength,
            ),
          };
        });
        if (new Set(bindings.map((binding) => binding.argument)).size !== bindings.length)
          throw new Error('invalid input');
        options = { kind: 'explicit', bindings };
      } else throw new Error('invalid input');
      return {
        target: { namespace, keyPath },
        occurrence: item.occurrence as number,
        location: loc,
        options,
      };
    });
    return { caller, calls, complete: raw.complete };
  };
  const source = inventory(input.source);
  const target = inventory(input.target);
  if (source.caller !== target.caller) throw new Error('caller identity mismatch');
  const left = new Map(
    source.calls.map((call) => [
      JSON.stringify([call.target.namespace, call.target.keyPath, call.occurrence]),
      call,
    ]),
  );
  const right = new Map(
    target.calls.map((call) => [
      JSON.stringify([call.target.namespace, call.target.keyPath, call.occurrence]),
      call,
    ]),
  );
  const diagnostics: I18nextNestedArgumentParityDiagnostic[] = [];
  let status: I18nextNestedArgumentParityResult['status'] = 'checked';
  const add = (diagnostic: I18nextNestedArgumentParityDiagnostic) => {
    if (diagnostics.length >= I18NEXT_NESTED_ARGUMENT_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  if (!source.complete || !target.complete) {
    status = 'inconclusive';
    add({ code: 'unknown-arguments' });
  }
  const ids = [...new Set([...left.keys(), ...right.keys()])].sort(cmp);
  for (const id of ids) {
    const a = left.get(id);
    const b = right.get(id);
    if (!a || !b) {
      if (!source.complete || !target.complete) continue;
      status = 'inconclusive';
      add({
        code: 'unknown-arguments',
        ...(a ? { sourceLocation: a.location } : {}),
        ...(b ? { targetLocation: b.location } : {}),
      });
      continue;
    }
    if (a.options.kind === 'dynamic' || b.options.kind === 'dynamic') {
      status = 'inconclusive';
      add({ code: 'unknown-arguments', sourceLocation: a.location, targetLocation: b.location });
      continue;
    }
    const from = new Map(a.options.bindings.map((binding) => [binding.argument, binding.variable]));
    const to = new Map(b.options.bindings.map((binding) => [binding.argument, binding.variable]));
    for (const argument of [...from.keys()].sort(cmp)) {
      const previous = from.get(argument)!;
      const next = to.get(argument);
      if (next === undefined)
        add({ code: 'removed-argument', argument, variable: previous, location: b.location });
      else if (previous !== next)
        add({
          code: 'rebound-argument',
          argument,
          fromVariable: previous,
          toVariable: next,
          sourceLocation: a.location,
          targetLocation: b.location,
        });
    }
  }
  diagnostics.sort((a, b) => cmp(JSON.stringify(a), JSON.stringify(b)));
  return {
    file: input.file,
    validatorVersion: I18NEXT_NESTED_ARGUMENT_PARITY_VERSION,
    evidenceLevel: 'static_tool',
    status,
    diagnostics,
  };
}
