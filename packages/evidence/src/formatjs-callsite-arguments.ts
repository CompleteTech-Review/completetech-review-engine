/** Correlate parsed FormatJS requirements with bounded static application callsites. */

import {
  FORMATJS_PARITY_LIMITS,
  type FormatJsMessageObservation,
  type FormatJsSourceLocation,
} from './formatjs-placeholder-parity.js';

export const FORMATJS_CALLSITE_ARGUMENTS_VERSION = '1.0.0';

const SUPPORTED_KINDS = new Set([
  'argument',
  'number',
  'date',
  'time',
  'plural',
  'select',
  'selectordinal',
]);

export interface FormatJsCallsite {
  readonly messageId:
    { readonly status: 'static'; readonly value: string } | { readonly status: 'dynamic' };
  readonly location: FormatJsSourceLocation;
  readonly values: {
    /** Names found directly in the explicit values object, excluding spread contents. */
    readonly explicitNames: readonly string[];
    /** False when a spread or other unknown shape may provide additional values. */
    readonly complete: boolean;
  };
}

export interface FormatJsCallsiteArgumentsInput {
  readonly messages: readonly FormatJsMessageObservation[];
  readonly callsites: readonly FormatJsCallsite[];
}

export interface FormatJsCallsiteArgumentsDiagnostic {
  readonly code:
    | 'missing-argument'
    | 'unknown-values-shape'
    | 'dynamic-message-id'
    | 'unknown-message'
    | 'syntax-unavailable'
    | 'unsupported-syntax';
  readonly messageId?: string;
  readonly argument?: string;
  readonly callsiteLocation: FormatJsSourceLocation;
  readonly messageLocation?: FormatJsSourceLocation;
}

export interface FormatJsCallsiteArgumentsResult {
  readonly validatorVersion: string;
  readonly evidenceLevel: 'static_tool';
  readonly diagnostics: readonly FormatJsCallsiteArgumentsDiagnostic[];
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasUnsupportedArguments(
  arguments_: NonNullable<FormatJsMessageObservation['arguments']>,
): boolean {
  return arguments_.some(
    (argument) =>
      !SUPPORTED_KINDS.has(argument.kind) ||
      (!!argument.branches?.length &&
        !['plural', 'select', 'selectordinal'].includes(argument.kind)) ||
      (argument.branches?.some((branch) => hasUnsupportedArguments(branch.arguments)) ?? false),
  );
}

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
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) throw new Error('invalid input');
  }
}

function boundedString(value: unknown, max: number, empty = false): asserts value is string {
  if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) {
    throw new Error(
      typeof value === 'string' && value.length > max ? 'resource limit' : 'invalid input',
    );
  }
}

function validateLocation(value: unknown, seen: Set<object>): FormatJsSourceLocation {
  if (!plain(value) || seen.has(value)) throw new Error('invalid input');
  seen.add(value);
  boundedString(value.file, FORMATJS_PARITY_LIMITS.maxFilePathLength);
  if (!Number.isSafeInteger(value.line) || (value.line as number) < 1)
    throw new Error('invalid input');
  if (
    value.column !== undefined &&
    (!Number.isSafeInteger(value.column) || (value.column as number) < 1)
  ) {
    throw new Error('invalid input');
  }
  return {
    file: value.file as string,
    line: value.line as number,
    ...(value.column !== undefined ? { column: value.column as number } : {}),
  };
}

function validateInput(input: FormatJsCallsiteArgumentsInput): {
  messages: Map<string, FormatJsMessageObservation>;
  callsites: FormatJsCallsite[];
} {
  if (!plain(input)) throw new Error('invalid input');
  dense(input.messages);
  dense(input.callsites);
  if (
    input.messages.length > FORMATJS_PARITY_LIMITS.maxMessagesPerInventory ||
    input.callsites.length > FORMATJS_PARITY_LIMITS.maxMessagesPerInventory
  )
    throw new Error('resource limit');
  const seen = new Set<object>();
  let nodes = 0;
  let characters = 0;
  const countNode = (): void => {
    if (++nodes > FORMATJS_PARITY_LIMITS.maxNodesPerInventory) throw new Error('resource limit');
  };
  const countString = (value: string): void => {
    characters += value.length;
    if (characters > FORMATJS_PARITY_LIMITS.maxTotalCharacters) throw new Error('resource limit');
  };
  const messages = new Map<string, FormatJsMessageObservation>();
  for (const raw of input.messages) {
    countNode();
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    boundedString(raw.id, FORMATJS_PARITY_LIMITS.maxMessageIdLength, true);
    countString(raw.id as string);
    if (messages.has(raw.id as string)) throw new Error('duplicate message id');
    const location = validateLocation(raw.location, seen);
    countString(location.file);
    if (raw.status !== 'parsed' && raw.status !== 'unavailable' && raw.status !== 'unsupported')
      throw new Error('invalid input');
    // The shared observation validator owns recursive tree bounds and shape. Reuse its input
    // contract through a local structural walk to avoid accepting unbounded branch trees.
    if (raw.status === 'parsed') {
      const walk = (nodes: unknown, depth: number): void => {
        dense(nodes);
        if (
          nodes.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode ||
          depth > FORMATJS_PARITY_LIMITS.maxNestingDepth
        )
          throw new Error('resource limit');
        for (const node of nodes) {
          countNode();
          if (!plain(node) || seen.has(node)) throw new Error('invalid input');
          seen.add(node);
          boundedString(node.name, FORMATJS_PARITY_LIMITS.maxArgumentNameLength, true);
          boundedString(node.kind, FORMATJS_PARITY_LIMITS.maxArgumentNameLength, true);
          countString(node.name as string);
          countString(node.kind as string);
          if (node.branches !== undefined) {
            dense(node.branches);
            if (node.branches.length > FORMATJS_PARITY_LIMITS.maxBranchesPerArgument)
              throw new Error('resource limit');
            for (const branch of node.branches) {
              countNode();
              if (!plain(branch) || seen.has(branch)) throw new Error('invalid input');
              seen.add(branch);
              boundedString(branch.selector, FORMATJS_PARITY_LIMITS.maxSelectorLength, true);
              countString(branch.selector as string);
              walk(branch.arguments, depth + 1);
            }
          }
        }
      };
      walk(raw.arguments, 0);
    } else if (raw.arguments !== undefined) throw new Error('invalid input');
    messages.set(raw.id as string, { ...raw, location } as unknown as FormatJsMessageObservation);
  }

  const callsites: FormatJsCallsite[] = [];
  for (const raw of input.callsites) {
    countNode();
    if (!plain(raw) || seen.has(raw)) throw new Error('invalid input');
    seen.add(raw);
    if (!plain(raw.messageId) || seen.has(raw.messageId)) throw new Error('invalid input');
    seen.add(raw.messageId);
    if (raw.messageId.status === 'static') {
      boundedString(raw.messageId.value, FORMATJS_PARITY_LIMITS.maxMessageIdLength, true);
      countString(raw.messageId.value as string);
    } else if (raw.messageId.status !== 'dynamic') throw new Error('invalid input');
    if (!plain(raw.values) || seen.has(raw.values) || typeof raw.values.complete !== 'boolean')
      throw new Error('invalid input');
    seen.add(raw.values);
    dense(raw.values.explicitNames);
    if (raw.values.explicitNames.length > FORMATJS_PARITY_LIMITS.maxArgumentsPerNode)
      throw new Error('resource limit');
    for (const name of raw.values.explicitNames) {
      boundedString(name, FORMATJS_PARITY_LIMITS.maxArgumentNameLength, true);
      countString(name as string);
    }
    const location = validateLocation(raw.location, seen);
    countString(location.file);
    callsites.push({ ...raw, location } as unknown as FormatJsCallsite);
  }
  return { messages, callsites };
}

/** Compare required root arguments with each callsite's explicit values inventory. */
export function correlateFormatJsCallsiteArguments(
  input: FormatJsCallsiteArgumentsInput,
): FormatJsCallsiteArgumentsResult {
  const { messages, callsites } = validateInput(input);
  const diagnostics: FormatJsCallsiteArgumentsDiagnostic[] = [];
  const add = (diagnostic: FormatJsCallsiteArgumentsDiagnostic): void => {
    if (diagnostics.length >= FORMATJS_PARITY_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(diagnostic);
  };
  for (const callsite of callsites) {
    if (callsite.messageId.status === 'dynamic') {
      add({ code: 'dynamic-message-id', callsiteLocation: callsite.location });
      continue;
    }
    const messageId = callsite.messageId.value;
    const message = messages.get(messageId);
    if (!message) {
      add({ code: 'unknown-message', messageId, callsiteLocation: callsite.location });
      continue;
    }
    if (message.status === 'unavailable') {
      add({
        code: 'syntax-unavailable',
        messageId,
        callsiteLocation: callsite.location,
        messageLocation: message.location,
      });
      continue;
    }
    if (message.status === 'unsupported') {
      add({
        code: 'unsupported-syntax',
        messageId,
        callsiteLocation: callsite.location,
        messageLocation: message.location,
      });
      continue;
    }
    if (hasUnsupportedArguments(message.arguments ?? [])) {
      add({
        code: 'unsupported-syntax',
        messageId,
        callsiteLocation: callsite.location,
        messageLocation: message.location,
      });
      continue;
    }
    if (!callsite.values.complete) {
      add({
        code: 'unknown-values-shape',
        messageId,
        callsiteLocation: callsite.location,
        messageLocation: message.location,
      });
      continue;
    }
    const supplied = new Set(callsite.values.explicitNames);
    const required = new Set((message.arguments ?? []).map((argument) => argument.name));
    for (const argument of [...required].sort(compare)) {
      if (!supplied.has(argument))
        add({
          code: 'missing-argument',
          messageId,
          argument,
          callsiteLocation: callsite.location,
          messageLocation: message.location,
        });
    }
  }
  diagnostics.sort((a, b) =>
    compare(
      JSON.stringify([
        a.messageId ?? '',
        a.callsiteLocation.file,
        a.callsiteLocation.line,
        a.callsiteLocation.column ?? 0,
        a.code,
        a.argument ?? '',
      ]),
      JSON.stringify([
        b.messageId ?? '',
        b.callsiteLocation.file,
        b.callsiteLocation.line,
        b.callsiteLocation.column ?? 0,
        b.code,
        b.argument ?? '',
      ]),
    ),
  );
  return {
    validatorVersion: FORMATJS_CALLSITE_ARGUMENTS_VERSION,
    evidenceLevel: 'static_tool',
    diagnostics,
  };
}
