/** Compare explicit argument forwarding in two resolved i18next call graphs. */
export const I18NEXT_NESTING_ARGUMENT_FORWARDING_VERSION = '1.0.0';

export const I18NEXT_NESTING_ARGUMENT_FORWARDING_LIMITS = {
  maxRoots: 2_000,
  maxRequirements: 10_000,
  maxEdges: 20_000,
  maxArguments: 64,
  maxBindings: 50_000,
  maxPathSegments: 32,
  maxLabelLength: 256,
  maxTotalCharacters: 2_000_000,
  maxDepth: 32,
  maxWork: 50_000,
  maxDiagnostics: 2_000,
  maxWitnessCharacters: 2_000_000,
} as const;
const limits = I18NEXT_NESTING_ARGUMENT_FORWARDING_LIMITS;

export interface I18nextForwardingKey {
  readonly locale: string;
  readonly namespace: string;
  readonly keyPath: readonly string[];
}

export type I18nextForwardingArgument =
  { readonly kind: 'literal' } | { readonly kind: 'forward'; readonly source: string };

export interface I18nextForwardingEdge {
  readonly from: I18nextForwardingKey;
  readonly to: I18nextForwardingKey;
  /** Stable within the caller across revisions, including repeated calls to the same key. */
  readonly callId: string;
  readonly options:
    | { readonly kind: 'dynamic' }
    | {
        readonly kind: 'static';
        readonly arguments: Readonly<Record<string, I18nextForwardingArgument>>;
      };
}

export interface I18nextForwardingRevision {
  readonly roots: readonly {
    readonly key: I18nextForwardingKey;
    readonly inputs: readonly string[];
  }[];
  readonly requirements: readonly {
    readonly key: I18nextForwardingKey;
    readonly argument: string;
  }[];
  readonly edges: readonly I18nextForwardingEdge[];
}

export interface I18nextForwardingStep {
  readonly key: I18nextForwardingKey;
  readonly callId?: string;
  readonly baseArgument: string | null;
  readonly headArgument: string | null;
}

interface Diagnostic<Reason extends string> {
  readonly reason: Reason;
  readonly witness: readonly I18nextForwardingStep[];
}

export interface I18nextNestingArgumentForwardingResult {
  readonly validatorVersion: typeof I18NEXT_NESTING_ARGUMENT_FORWARDING_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly newlyBroken: readonly Diagnostic<'missing-input' | 'missing-binding'>[];
  readonly inconclusive: readonly Diagnostic<'cycle' | 'depth-limit' | 'dynamic-options'>[];
}

type Options = Map<string, I18nextForwardingArgument> | null;
interface Call {
  target: string;
  options: Options;
}
interface Message {
  key: I18nextForwardingKey;
  inputs?: Set<string>;
  required: Set<string>;
  calls: Map<string, Call>;
}

function invalid(): never {
  throw new Error('invalid input');
}

function bound(count: number, maximum: number): void {
  if (count > maximum) throw new Error('resource limit');
}

function record(value: unknown): object {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const proto = Object.getPrototypeOf(value);
  if (proto !== null && proto !== Object.prototype) invalid();
  return value;
}

function field(value: object, name: string): unknown {
  const property = Object.getOwnPropertyDescriptor(value, name);
  if (!property || !('value' in property)) invalid();
  return property.value;
}

function list(value: unknown, maximum: number): unknown[] {
  if (!Array.isArray(value)) invalid();
  bound(value.length, maximum);
  return Array.from({ length: value.length }, (_, index) => field(value, String(index)));
}

function indexRevision(value: unknown): Map<string, Message> {
  const revision = record(value);
  const messages = new Map<string, Message>();
  let characters = 0;
  let bindingCount = 0;

  function label(raw: unknown): string {
    if (typeof raw !== 'string' || raw.length > limits.maxLabelLength || !raw.trim()) invalid();
    characters += raw.length;
    bound(characters, limits.maxTotalCharacters);
    return raw;
  }

  function identify(raw: unknown): string {
    const item = record(raw);
    const locale = label(field(item, 'locale'));
    const namespace = label(field(item, 'namespace'));
    const keyPath = list(field(item, 'keyPath'), limits.maxPathSegments).map(label);
    if (!keyPath.length) invalid();
    const id = JSON.stringify([locale, namespace, keyPath]);
    if (!messages.has(id)) {
      messages.set(id, {
        key: { locale, namespace, keyPath },
        required: new Set(),
        calls: new Map(),
      });
    }
    return id;
  }

  function options(raw: unknown): Options {
    const item = record(raw);
    const kind = field(item, 'kind');
    if (kind === 'dynamic') {
      if (Object.hasOwn(item, 'arguments')) invalid();
      return null;
    }
    if (kind !== 'static') invalid();
    const args = record(field(item, 'arguments'));
    const names = Reflect.ownKeys(args);
    bound(names.length, limits.maxArguments);
    bindingCount += names.length;
    bound(bindingCount, limits.maxBindings);
    const bindings = new Map<string, I18nextForwardingArgument>();
    for (const name of names) {
      const argument = label(name);
      const binding = record(field(args, argument));
      const type = field(binding, 'kind');
      if (type === 'literal' && !Object.hasOwn(binding, 'source')) {
        bindings.set(argument, { kind: 'literal' });
      } else if (type === 'forward') {
        bindings.set(argument, { kind: 'forward', source: label(field(binding, 'source')) });
      } else invalid();
    }
    return bindings;
  }

  for (const raw of list(field(revision, 'roots'), limits.maxRoots)) {
    const root = record(raw);
    const message = messages.get(identify(field(root, 'key')))!;
    const inputs = list(field(root, 'inputs'), limits.maxArguments).map(label);
    const supplied = new Set(inputs);
    if (message.inputs || supplied.size !== inputs.length) invalid();
    message.inputs = supplied;
  }
  for (const raw of list(field(revision, 'requirements'), limits.maxRequirements)) {
    const requirement = record(raw);
    const message = messages.get(identify(field(requirement, 'key')))!;
    const argument = label(field(requirement, 'argument'));
    if (message.required.has(argument)) invalid();
    message.required.add(argument);
  }
  for (const raw of list(field(revision, 'edges'), limits.maxEdges)) {
    const edge = record(raw);
    const caller = messages.get(identify(field(edge, 'from')))!;
    const callId = label(field(edge, 'callId'));
    if (caller.calls.has(callId)) invalid();
    caller.calls.set(callId, {
      target: identify(field(edge, 'to')),
      options: options(field(edge, 'options')),
    });
  }
  return messages;
}

interface Hop {
  key: I18nextForwardingKey;
  callId: string;
  base: Options;
  head: Options;
}

// Walk from the placeholder toward the root. Each map is keyed by the
// callee's option name. Only an explicit forward continues into the caller.
function trace(path: readonly Hop[], argument: string, side: 'base' | 'head', inputs: Set<string>) {
  const names = Array<string | null>(path.length + 1).fill(null);
  for (let index = path.length; index > 0; index--) {
    names[index] = argument;
    const options = path[index - 1]![side];
    if (!options) return { status: 'dynamic-options', names } as const;
    const binding = options.get(argument);
    if (!binding) {
      // Dropping the leaf option itself is a different change from losing its source.
      const status = index === path.length ? 'absent-option' : 'missing-binding';
      return { status, names } as const;
    }
    if (binding.kind === 'literal') return { status: 'supplied', names } as const;
    argument = binding.source;
  }
  names[0] = argument;
  return { status: inputs.has(argument) ? 'supplied' : 'missing-input', names } as const;
}

export function compareI18nextNestingArgumentForwarding(input: {
  readonly base: I18nextForwardingRevision;
  readonly head: I18nextForwardingRevision;
}): I18nextNestingArgumentForwardingResult {
  const pair = record(input);
  const base = indexRevision(field(pair, 'base'));
  const head = indexRevision(field(pair, 'head'));
  const newlyBroken: Diagnostic<'missing-input' | 'missing-binding'>[] = [];
  const inconclusive: Diagnostic<'cycle' | 'depth-limit' | 'dynamic-options'>[] = [];
  let work = 0;
  let witnessCharacters = 0;

  for (const rootId of [...head.keys()].sort()) {
    const headRoot = head.get(rootId)!;
    const baseInputs = base.get(rootId)?.inputs;
    const headInputs = headRoot.inputs;
    if (!baseInputs || !headInputs) continue;

    const path: Hop[] = [];
    const active = new Set([rootId]);
    function witness(before: (string | null)[] = [], after: (string | null)[] = []) {
      bound(newlyBroken.length + inconclusive.length + 1, limits.maxDiagnostics);
      const steps: I18nextForwardingStep[] = [
        { key: headRoot.key, baseArgument: before[0] ?? null, headArgument: after[0] ?? null },
        ...path.map(({ key, callId }, i) => ({
          key,
          callId,
          baseArgument: before[i + 1] ?? null,
          headArgument: after[i + 1] ?? null,
        })),
      ];
      witnessCharacters += JSON.stringify(steps).length;
      bound(witnessCharacters, limits.maxWitnessCharacters);
      return steps;
    }

    // Visit matching occurrences, not just keys. A shared callee can receive
    // different bindings on every path, including calls from the same root.
    const visit = (id: string): void => {
      const prior = base.get(id)!;
      const current = head.get(id)!;
      if (path.length) {
        work += current.required.size;
        bound(work, limits.maxWork);
        for (const name of [...current.required].sort()) {
          if (!prior.required.has(name)) continue;
          const before = trace(path, name, 'base', baseInputs);
          const after = trace(path, name, 'head', headInputs);
          if (before.status === 'dynamic-options' || after.status === 'dynamic-options') {
            inconclusive.push({
              reason: 'dynamic-options',
              witness: witness(before.names, after.names),
            });
          } else if (
            before.status === 'supplied' &&
            (after.status === 'missing-input' || after.status === 'missing-binding')
          ) {
            newlyBroken.push({ reason: after.status, witness: witness(before.names, after.names) });
          }
        }
      }
      work += current.calls.size;
      bound(work, limits.maxWork);
      for (const callId of [...current.calls.keys()].sort()) {
        const old = prior.calls.get(callId);
        const call = current.calls.get(callId)!;
        if (!old || old.target !== call.target) continue;
        if (path.length === limits.maxDepth) {
          inconclusive.push({ reason: 'depth-limit', witness: witness() });
          break;
        }
        path.push({
          key: head.get(call.target)!.key,
          callId,
          base: old.options,
          head: call.options,
        });
        if (active.has(call.target)) {
          inconclusive.push({ reason: 'cycle', witness: witness() });
        } else {
          active.add(call.target);
          visit(call.target);
          active.delete(call.target);
        }
        path.pop();
      }
    };
    visit(rootId);
  }

  return {
    validatorVersion: I18NEXT_NESTING_ARGUMENT_FORWARDING_VERSION,
    evidenceLevel: 'static_tool',
    newlyBroken,
    inconclusive,
  };
}
