/** Checks Unicode bidi isolate pairing in caller-decoded translation message trees. */

export const LOCALE_BIDI_ISOLATE_BALANCE_VERSION = '1.0.0';

export const LOCALE_BIDI_ISOLATE_BALANCE_LIMITS = {
  maxMessages: 5000,
  maxKeyLength: 1024,
  maxFilePathLength: 1024,
  maxNodesPerMessage: 50_000,
  maxBranches: 64,
  maxDepth: 16,
  maxRenderedPaths: 1000,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface LocaleBidiLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export type LocaleBidiSegment =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'interpolation' }
  | {
      readonly kind: 'choice';
      readonly complete: boolean;
      readonly branches: readonly {
        readonly selector: string;
        readonly segments: readonly LocaleBidiSegment[];
      }[];
    };

export interface LocaleBidiMessage {
  readonly key: string;
  readonly location: LocaleBidiLocation;
  readonly status: 'parsed' | 'unavailable' | 'unsupported';
  readonly segments?: readonly LocaleBidiSegment[];
  readonly complete?: boolean;
}

export interface LocaleBidiIsolateInput {
  readonly messages: readonly LocaleBidiMessage[];
}

export interface LocaleBidiIsolateDiagnostic {
  readonly code: 'unmatched-pdi' | 'unclosed-isolate';
  readonly messageKey: string;
  readonly location: LocaleBidiLocation;
  readonly segmentIndex: number;
  readonly isolate?: 'LRI' | 'RLI' | 'FSI';
  readonly branchPath?: readonly string[];
}

export interface LocaleBidiIsolateResult {
  readonly validatorVersion: typeof LOCALE_BIDI_ISOLATE_BALANCE_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'uncertain';
  readonly uncertainty: readonly (
    'incomplete-inventory' | 'incomplete-branches' | 'syntax-unavailable' | 'unsupported-syntax'
  )[];
  readonly diagnostics: readonly LocaleBidiIsolateDiagnostic[];
}

type PathPart = { readonly text: string; readonly segmentIndex: number };
type RenderedPath = { readonly parts: PathPart[]; readonly selectors: string[] };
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

function location(raw: unknown): LocaleBidiLocation {
  if (!plain(raw) || typeof raw.file !== 'string' || !raw.file.trim())
    throw new Error('invalid input');
  if (raw.file.length > LOCALE_BIDI_ISOLATE_BALANCE_LIMITS.maxFilePathLength)
    throw new Error('resource limit');
  if (typeof raw.line !== 'number' || !Number.isSafeInteger(raw.line) || raw.line < 1)
    throw new Error('invalid input');
  if (
    raw.column !== undefined &&
    (typeof raw.column !== 'number' || !Number.isSafeInteger(raw.column) || raw.column < 1)
  )
    throw new Error('invalid input');
  return raw.column === undefined
    ? { file: raw.file, line: raw.line }
    : { file: raw.file, line: raw.line, column: raw.column as number };
}

function renderedPaths(
  raw: unknown,
  budget: { nodes: number; chars: number },
  depth = 0,
  messageSegmentIndex?: number,
): RenderedPath[] {
  dense(raw);
  if (depth > LOCALE_BIDI_ISOLATE_BALANCE_LIMITS.maxDepth) throw new Error('resource limit');
  let paths: RenderedPath[] = [{ parts: [], selectors: [] }];
  for (let i = 0; i < raw.length; i++) {
    const node = raw[i];
    if (!plain(node) || ++budget.nodes > LOCALE_BIDI_ISOLATE_BALANCE_LIMITS.maxNodesPerMessage)
      throw new Error('invalid input');
    let alternatives: RenderedPath[];
    if (node.kind === 'text') {
      if (typeof node.value !== 'string') throw new Error('invalid input');
      budget.chars += node.value.length;
      if (budget.chars > LOCALE_BIDI_ISOLATE_BALANCE_LIMITS.maxTotalCharacters)
        throw new Error('resource limit');
      alternatives = [
        { parts: [{ text: node.value, segmentIndex: messageSegmentIndex ?? i }], selectors: [] },
      ];
    } else if (node.kind === 'interpolation') {
      alternatives = [{ parts: [], selectors: [] }];
    } else if (node.kind === 'choice') {
      dense(node.branches);
      if (
        typeof node.complete !== 'boolean' ||
        node.branches.length > LOCALE_BIDI_ISOLATE_BALANCE_LIMITS.maxBranches
      )
        throw new Error('resource limit');
      alternatives = [];
      const selectors = new Set<string>();
      for (const branch of node.branches) {
        if (
          !plain(branch) ||
          typeof branch.selector !== 'string' ||
          !branch.selector ||
          branch.selector.length > 256 ||
          selectors.has(branch.selector)
        )
          throw new Error('invalid input');
        selectors.add(branch.selector);
        budget.chars += branch.selector.length;
        if (budget.chars > LOCALE_BIDI_ISOLATE_BALANCE_LIMITS.maxTotalCharacters)
          throw new Error('resource limit');
        for (const path of renderedPaths(
          branch.segments,
          budget,
          depth + 1,
          messageSegmentIndex ?? i,
        ))
          alternatives.push({ parts: path.parts, selectors: [branch.selector, ...path.selectors] });
      }
      if (alternatives.length === 0) throw new Error('invalid input');
      if (alternatives.length > LOCALE_BIDI_ISOLATE_BALANCE_LIMITS.maxRenderedPaths)
        throw new Error('resource limit');
    } else throw new Error('invalid input');
    const combined: RenderedPath[] = [];
    for (const prefix of paths)
      for (const suffix of alternatives) {
        combined.push({
          parts: [...prefix.parts, ...suffix.parts],
          selectors: [...prefix.selectors, ...suffix.selectors],
        });
        if (combined.length > LOCALE_BIDI_ISOLATE_BALANCE_LIMITS.maxRenderedPaths)
          throw new Error('resource limit');
      }
    paths = combined;
  }
  return paths;
}

/** Checks literal segments from a trusted parser; interpolation values and rendering are not inspected. */
export function analyzeLocaleBidiIsolateBalance(
  input: LocaleBidiIsolateInput,
): LocaleBidiIsolateResult {
  if (!plain(input)) throw new Error('invalid input');
  dense(input.messages);
  if (input.messages.length > LOCALE_BIDI_ISOLATE_BALANCE_LIMITS.maxMessages)
    throw new Error('resource limit');
  const uncertainty = new Set<LocaleBidiIsolateResult['uncertainty'][number]>();
  const diagnostics: LocaleBidiIsolateDiagnostic[] = [];
  const add = (d: LocaleBidiIsolateDiagnostic): void => {
    if (diagnostics.length >= LOCALE_BIDI_ISOLATE_BALANCE_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(d);
  };
  const keys = new Set<string>();
  for (const raw of input.messages) {
    if (
      !plain(raw) ||
      typeof raw.key !== 'string' ||
      raw.key.length > LOCALE_BIDI_ISOLATE_BALANCE_LIMITS.maxKeyLength
    )
      throw new Error('invalid input');
    if (keys.has(raw.key)) throw new Error('duplicate message key');
    keys.add(raw.key);
    const loc = location(raw.location);
    if (raw.complete !== undefined && typeof raw.complete !== 'boolean')
      throw new Error('invalid input');
    if (raw.complete === false) uncertainty.add('incomplete-inventory');
    if (raw.status === 'unavailable') {
      if (raw.segments !== undefined) throw new Error('invalid input');
      uncertainty.add('syntax-unavailable');
      continue;
    }
    if (raw.status === 'unsupported') {
      if (raw.segments !== undefined) throw new Error('invalid input');
      uncertainty.add('unsupported-syntax');
      continue;
    }
    if (raw.status !== 'parsed' || (raw.complete === false && raw.segments === undefined))
      throw new Error('invalid input');
    const paths = renderedPaths(raw.segments, {
      nodes: 0,
      chars: raw.key.length + loc.file.length,
    });
    for (const path of paths) {
      const stack: Array<{ isolate: 'LRI' | 'RLI' | 'FSI'; index: number }> = [];
      for (const part of path.parts)
        for (let offset = 0; offset < part.text.length; offset++) {
          const cp = part.text.codePointAt(offset)!;
          if (cp > 0xffff) offset++;
          if (cp === 0x2066 || cp === 0x2067 || cp === 0x2068)
            stack.push({
              isolate: cp === 0x2066 ? 'LRI' : cp === 0x2067 ? 'RLI' : 'FSI',
              index: part.segmentIndex,
            });
          else if (cp === 0x2069) {
            if (!stack.length)
              add({
                code: 'unmatched-pdi',
                messageKey: raw.key,
                location: loc,
                segmentIndex: part.segmentIndex,
                ...(path.selectors.length ? { branchPath: path.selectors } : {}),
              });
            else stack.pop();
          }
        }
      for (const open of stack)
        add({
          code: 'unclosed-isolate',
          messageKey: raw.key,
          location: loc,
          segmentIndex: open.index,
          isolate: open.isolate,
          ...(path.selectors.length ? { branchPath: path.selectors } : {}),
        });
    }
    const incompleteBranches = (nodes: readonly LocaleBidiSegment[]): boolean =>
      nodes.some(
        (n) =>
          n.kind === 'choice' &&
          (!n.complete || n.branches.some((b) => incompleteBranches(b.segments))),
      );
    if (incompleteBranches(raw.segments!)) uncertainty.add('incomplete-branches');
  }
  diagnostics.sort(
    (a, b) =>
      cmp(a.messageKey, b.messageKey) ||
      cmp(a.code, b.code) ||
      a.segmentIndex - b.segmentIndex ||
      cmp(a.branchPath?.join('\0') ?? '', b.branchPath?.join('\0') ?? '') ||
      cmp(a.isolate ?? '', b.isolate ?? ''),
  );
  return {
    validatorVersion: LOCALE_BIDI_ISOLATE_BALANCE_VERSION,
    evidenceLevel: 'static_tool',
    status: uncertainty.size ? 'uncertain' : 'checked',
    uncertainty: [...uncertainty].sort(cmp),
    diagnostics,
  };
}
