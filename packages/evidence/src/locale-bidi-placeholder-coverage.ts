/** Compares isolate context for explicitly paired interpolation occurrences. */

export const LOCALE_BIDI_PLACEHOLDER_COVERAGE_VERSION = '1.0.0';

export const LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS = {
  maxMessages: 5000,
  maxKeyLength: 1024,
  maxOccurrenceIdLength: 256,
  maxSelectorLength: 256,
  maxFilePathLength: 1024,
  maxNodesPerMessage: 50_000,
  maxBranches: 64,
  maxDepth: 16,
  maxRenderedPaths: 1000,
  maxTotalCharacters: 1_000_000,
  maxDiagnostics: 20_000,
} as const;

export interface LocaleBidiPlaceholderLocation {
  readonly file: string;
  readonly line: number;
  readonly column?: number;
}

export type LocaleBidiPlaceholderSegment =
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'interpolation'; readonly occurrenceId: string }
  | {
      readonly kind: 'choice';
      readonly complete: boolean;
      readonly branches: readonly {
        readonly selector: string;
        readonly segments: readonly LocaleBidiPlaceholderSegment[];
      }[];
    };

export interface LocaleBidiPlaceholderMessage {
  readonly key: string;
  readonly location: LocaleBidiPlaceholderLocation;
  readonly status: 'parsed' | 'unavailable' | 'unsupported';
  readonly segments?: readonly LocaleBidiPlaceholderSegment[];
  readonly complete?: boolean;
}

export interface LocaleBidiPlaceholderRevision {
  readonly messages: readonly LocaleBidiPlaceholderMessage[];
  readonly complete: boolean;
}

export interface LocaleBidiPlaceholderCoverageInput {
  readonly before: LocaleBidiPlaceholderRevision;
  readonly after: LocaleBidiPlaceholderRevision;
}

export interface LocaleBidiPlaceholderDiagnostic {
  readonly code:
    | 'isolation-context-changed'
    | 'unmatched-pdi'
    | 'unclosed-isolate'
    | 'unpaired-occurrence'
    | 'unavailable-message'
    | 'unsupported-message';
  readonly messageKey: string;
  readonly occurrenceId?: string;
  readonly branchPath?: readonly string[];
  readonly beforeLocation?: LocaleBidiPlaceholderLocation;
  readonly afterLocation?: LocaleBidiPlaceholderLocation;
  readonly beforeSegmentIndex?: number;
  readonly afterSegmentIndex?: number;
  readonly beforeIsolates?: readonly ('LRI' | 'RLI' | 'FSI')[];
  readonly afterIsolates?: readonly ('LRI' | 'RLI' | 'FSI')[];
  readonly side?: 'before' | 'after';
}

export interface LocaleBidiPlaceholderCoverageResult {
  readonly validatorVersion: typeof LOCALE_BIDI_PLACEHOLDER_COVERAGE_VERSION;
  readonly evidenceLevel: 'static_tool';
  readonly status: 'checked' | 'uncertain';
  readonly uncertainty: readonly (
    'incomplete-inventory' | 'incomplete-branches' | 'syntax-unavailable' | 'unsupported-syntax'
  )[];
  readonly diagnostics: readonly LocaleBidiPlaceholderDiagnostic[];
}

type Open = { kind: 'LRI' | 'RLI' | 'FSI'; index: number };
type Occurrence = {
  id: string;
  selectors: string[];
  stack: Array<Open['kind']>;
  index: number;
  location: LocaleBidiPlaceholderLocation;
};
type Path = {
  events: Array<
    | { kind: 'text'; value: string; index: number }
    | { kind: 'interpolation'; occurrence: Occurrence }
  >;
  selectors: string[];
};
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
function validateLocation(value: unknown): LocaleBidiPlaceholderLocation {
  if (!plain(value) || typeof value.file !== 'string' || !value.file.trim())
    throw new Error('invalid input');
  if (value.file.length > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxFilePathLength)
    throw new Error('resource limit');
  if (typeof value.line !== 'number' || !Number.isSafeInteger(value.line) || value.line < 1)
    throw new Error('invalid input');
  if (
    value.column !== undefined &&
    (typeof value.column !== 'number' || !Number.isSafeInteger(value.column) || value.column < 1)
  )
    throw new Error('invalid input');
  return value.column === undefined
    ? { file: value.file, line: value.line }
    : { file: value.file, line: value.line, column: value.column as number };
}

function expand(
  raw: unknown,
  budget: { nodes: number; chars: number },
  depth: number,
  loc: LocaleBidiPlaceholderLocation,
): Path[] {
  dense(raw);
  if (depth > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxDepth) throw new Error('resource limit');
  let paths: Path[] = [{ events: [], selectors: [] }];
  for (let i = 0; i < raw.length; i++) {
    const n = raw[i];
    if (!plain(n) || ++budget.nodes > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxNodesPerMessage)
      throw new Error('invalid input');
    let alts: Path[];
    if (n.kind === 'text') {
      if (typeof n.value !== 'string') throw new Error('invalid input');
      budget.chars += n.value.length;
      if (budget.chars > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxTotalCharacters)
        throw new Error('resource limit');
      alts = [{ events: [{ kind: 'text', value: n.value, index: i }], selectors: [] }];
    } else if (n.kind === 'interpolation') {
      if (typeof n.occurrenceId !== 'string' || !n.occurrenceId.trim())
        throw new Error('invalid input');
      if (n.occurrenceId.length > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxOccurrenceIdLength)
        throw new Error('resource limit');
      alts = [
        {
          events: [
            {
              kind: 'interpolation',
              occurrence: { id: n.occurrenceId, selectors: [], stack: [], index: i, location: loc },
            },
          ],
          selectors: [],
        },
      ];
    } else if (n.kind === 'choice') {
      dense(n.branches);
      if (
        typeof n.complete !== 'boolean' ||
        n.branches.length > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxBranches
      )
        throw new Error('resource limit');
      alts = [];
      const seen = new Set<string>();
      for (const b of n.branches) {
        if (
          !plain(b) ||
          typeof b.selector !== 'string' ||
          !b.selector ||
          b.selector.length > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxSelectorLength ||
          seen.has(b.selector)
        )
          throw new Error('invalid input');
        seen.add(b.selector);
        budget.chars += b.selector.length;
        if (budget.chars > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxTotalCharacters)
          throw new Error('resource limit');
        for (const p of expand(b.segments, budget, depth + 1, loc))
          alts.push({ ...p, selectors: [b.selector, ...p.selectors] });
      }
      if (!alts.length) throw new Error('invalid input');
      if (alts.length > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxRenderedPaths)
        throw new Error('resource limit');
    } else throw new Error('invalid input');
    const combined: Path[] = [];
    for (const a of paths)
      for (const b of alts) {
        combined.push({
          events: [...a.events, ...b.events],
          selectors: [...a.selectors, ...b.selectors],
        });
        if (combined.length > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxRenderedPaths)
          throw new Error('resource limit');
      }
    paths = combined;
  }
  return paths;
}

type Indexed = {
  complete: boolean;
  messages: Map<
    string,
    {
      raw: LocaleBidiPlaceholderMessage;
      occurrences: Map<string, Occurrence>;
      malformed: LocaleBidiPlaceholderDiagnostic[];
    }
  >;
};
function indexRevision(raw: unknown): Indexed {
  if (!plain(raw) || typeof raw.complete !== 'boolean') throw new Error('invalid input');
  dense(raw.messages);
  if (raw.messages.length > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxMessages)
    throw new Error('resource limit');
  const messages = new Map();
  for (const m of raw.messages) {
    if (
      !plain(m) ||
      typeof m.key !== 'string' ||
      !m.key ||
      m.key.length > LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxKeyLength
    )
      throw new Error('invalid input');
    if (messages.has(m.key)) throw new Error('duplicate message key');
    const loc = validateLocation(m.location);
    if (m.complete !== undefined && typeof m.complete !== 'boolean')
      throw new Error('invalid input');
    if (m.status !== 'parsed' && m.status !== 'unavailable' && m.status !== 'unsupported')
      throw new Error('invalid input');
    if (m.status !== 'parsed') {
      if (m.segments !== undefined) throw new Error('invalid input');
      messages.set(m.key, { raw: m, occurrences: new Map(), malformed: [] });
      continue;
    }
    if (!Array.isArray(m.segments) || (m.complete === false && m.segments === undefined))
      throw new Error('invalid input');
    const paths = expand(m.segments, { nodes: 0, chars: m.key.length + loc.file.length }, 0, loc);
    const occurrences = new Map<string, Occurrence>();
    const malformed: LocaleBidiPlaceholderDiagnostic[] = [];
    for (const p of paths) {
      const stack: Open[] = [];
      for (const event of p.events) {
        if (event.kind === 'interpolation') {
          const o = event.occurrence;
          o.selectors = p.selectors;
          o.stack = stack.map((x): Open['kind'] => x.kind);
          const k = JSON.stringify([o.id, p.selectors]);
          if (occurrences.has(k)) throw new Error('duplicate occurrence identity');
          occurrences.set(k, o);
          continue;
        }
        const part = event;
        for (let off = 0; off < part.value.length; off++) {
          const cp = part.value.codePointAt(off)!;
          if (cp > 0xffff) off++;
          if (cp === 0x2066 || cp === 0x2067 || cp === 0x2068)
            stack.push({
              kind: cp === 0x2066 ? 'LRI' : cp === 0x2067 ? 'RLI' : 'FSI',
              index: part.index,
            });
          else if (cp === 0x2069) {
            if (!stack.length)
              malformed.push({
                code: 'unmatched-pdi',
                messageKey: m.key,
                ...(p.selectors.length ? { branchPath: p.selectors } : {}),
                beforeLocation: loc,
                beforeSegmentIndex: part.index,
              });
            else stack.pop();
          } else if (cp >= 0x202a && cp <= 0x202e) throw new Error('invalid control sequence');
        }
      }
      for (const open of stack)
        malformed.push({
          code: 'unclosed-isolate',
          messageKey: m.key,
          ...(p.selectors.length ? { branchPath: p.selectors } : {}),
          beforeLocation: loc,
          beforeSegmentIndex: open.index,
        });
    }
    messages.set(m.key, { raw: m, occurrences, malformed });
  }
  return { complete: raw.complete, messages };
}

/** Compares isolate stacks for caller-matched occurrences on exactly matching branches. */
export function analyzeLocaleBidiPlaceholderCoverage(
  input: LocaleBidiPlaceholderCoverageInput,
): LocaleBidiPlaceholderCoverageResult {
  if (!plain(input)) throw new Error('invalid input');
  const before = indexRevision(input.before),
    after = indexRevision(input.after);
  const uncertainty = new Set<LocaleBidiPlaceholderCoverageResult['uncertainty'][number]>();
  if (!before.complete || !after.complete) uncertainty.add('incomplete-inventory');
  const diagnostics: LocaleBidiPlaceholderDiagnostic[] = [];
  const add = (d: LocaleBidiPlaceholderDiagnostic): void => {
    if (diagnostics.length >= LOCALE_BIDI_PLACEHOLDER_COVERAGE_LIMITS.maxDiagnostics)
      throw new Error('resource limit');
    diagnostics.push(d);
  };
  const keys = [...new Set([...before.messages.keys(), ...after.messages.keys()])].sort(cmp);
  for (const key of keys) {
    const b = before.messages.get(key),
      a = after.messages.get(key);
    for (const [side, entry] of [
      ['before', b],
      ['after', a],
    ] as const) {
      if (!entry) continue;
      const hasIncompleteChoice = (segments: readonly LocaleBidiPlaceholderSegment[]): boolean =>
        segments.some(
          (segment) =>
            segment.kind === 'choice' &&
            (!segment.complete ||
              segment.branches.some((branch) => hasIncompleteChoice(branch.segments))),
        );
      if (
        entry.raw.complete === false ||
        (entry.raw.status === 'parsed' && hasIncompleteChoice(entry.raw.segments!))
      )
        uncertainty.add('incomplete-branches');
      if (entry.raw.status === 'unavailable') {
        uncertainty.add('syntax-unavailable');
        add({ code: 'unavailable-message', messageKey: key, side });
      } else if (entry.raw.status === 'unsupported') {
        uncertainty.add('unsupported-syntax');
        add({ code: 'unsupported-message', messageKey: key, side });
      } else
        for (const d of entry.malformed)
          add({
            ...d,
            side,
            ...(side === 'before'
              ? { beforeLocation: entry.raw.location }
              : { afterLocation: entry.raw.location }),
          });
    }
    if (!b || !a || b.raw.status !== 'parsed' || a.raw.status !== 'parsed') continue;
    const ids = [...new Set([...b.occurrences.keys(), ...a.occurrences.keys()])].sort(cmp);
    for (const identity of ids) {
      const bo = b.occurrences.get(identity),
        ao = a.occurrences.get(identity);
      const sample = bo ?? ao!;
      if (!bo || !ao) {
        if (
          before.complete &&
          after.complete &&
          b.raw.complete !== false &&
          a.raw.complete !== false
        )
          add({
            code: 'unpaired-occurrence',
            messageKey: key,
            occurrenceId: sample.id,
            ...(sample.selectors.length ? { branchPath: sample.selectors } : {}),
            ...(bo ? { beforeLocation: bo.location, beforeSegmentIndex: bo.index } : {}),
            ...(ao ? { afterLocation: ao.location, afterSegmentIndex: ao.index } : {}),
          });
        else uncertainty.add('incomplete-inventory');
      } else if (JSON.stringify(bo.stack) !== JSON.stringify(ao.stack))
        add({
          code: 'isolation-context-changed',
          messageKey: key,
          occurrenceId: bo.id,
          ...(bo.selectors.length ? { branchPath: bo.selectors } : {}),
          beforeLocation: bo.location,
          afterLocation: ao.location,
          beforeSegmentIndex: bo.index,
          afterSegmentIndex: ao.index,
          beforeIsolates: bo.stack,
          afterIsolates: ao.stack,
        });
    }
  }
  diagnostics.sort(
    (x, y) =>
      cmp(x.messageKey, y.messageKey) ||
      cmp(x.code, y.code) ||
      cmp(x.occurrenceId ?? '', y.occurrenceId ?? '') ||
      cmp(x.branchPath?.join('\0') ?? '', y.branchPath?.join('\0') ?? '') ||
      cmp(x.side ?? '', y.side ?? ''),
  );
  return {
    validatorVersion: LOCALE_BIDI_PLACEHOLDER_COVERAGE_VERSION,
    evidenceLevel: 'static_tool',
    status: uncertainty.size ? 'uncertain' : 'checked',
    uncertainty: [...uncertainty].sort(cmp),
    diagnostics,
  };
}
