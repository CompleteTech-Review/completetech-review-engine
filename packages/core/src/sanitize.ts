import MarkdownIt from 'markdown-it';
import { mappedPublicationParser, type PublicationSourceRange } from './publication-source.js';

export const DEFAULT_PUBLISHED_TEXT_LIMIT = 4000;
export const MAX_PUBLISHED_TEXT_LIMIT = 65535;

export interface SanitizePublishedTextOptions {
  readonly maxLength?: number;
  /** Collapse line breaks for table cells. */
  readonly singleLine?: boolean;
}

const REDACTED = '[REDACTED]';
const PRE_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/gi,
    REDACTED,
  ],
  [
    /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb|rediss?|amqps?|mssql|sqlserver|cockroachdb)(?:\+[a-z0-9]+)?(?:\+srv)?:\/\/[^\s]+/gi,
    REDACTED,
  ],
  [/\bgh[pour]_[A-Za-z0-9]{20,}\b/g, REDACTED],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, REDACTED],
  [/\bAKIA[0-9A-Z]{16}\b/g, REDACTED],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, REDACTED],
  [/\bBearer\s+[A-Za-z0-9._~+/-]+=*/gi, `Bearer ${REDACTED}`],
];

const GLOBAL_URL_PATTERNS = [
  /(?:[a-z][a-z0-9+.-]{0,63}:\/\/)[^\s<>()]+/gi,
  /www\.[^\s<>]*/gi,
  /(?:mailto:|xmpp:|ftp:|data:|javascript:)[^\s<>()]+/gi,
] as const;
function wholePrivateURL(text: string): boolean {
  return GLOBAL_URL_PATTERNS.some(
    (pattern, index) =>
      (index !== 0 || text.includes('://')) &&
      [...text.matchAll(pattern)].some(
        (match) => match.index === 0 && match[0].length === text.length,
      ),
  );
}

const CREDENTIAL_KEY_SOURCE =
  'password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url';
const CREDENTIAL_KEY_PRESENT = new RegExp(CREDENTIAL_KEY_SOURCE, 'i');

/**
 * Match a credential key and its delimiter without consuming the value. Used to find
 * composite object/array values that the bounded scalar patterns cannot match safely.
 */
const COMPOSITE_ASSIGNMENT_PATTERN = new RegExp(
  String.raw`(?:\b[A-Za-z0-9_.-]{0,500}(?:${CREDENTIAL_KEY_SOURCE})[A-Za-z0-9_.-]{0,500}\s*[:=]\s*|"[^"\r\n]{0,500}(?:${CREDENTIAL_KEY_SOURCE})[^"\r\n]{0,500}"[^"\r\n:=]{0,500}\s*[:=]\s*|'[^'\r\n]{0,500}(?:${CREDENTIAL_KEY_SOURCE})[^'\r\n]{0,500}'[^'\r\n:=]{0,500}\s*[:=]\s*)`,
  'gi',
);

const ASSIGNMENT_PATTERN: readonly [RegExp, string] = [
  /\b([A-Za-z0-9_.-]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[A-Za-z0-9_.-]{0,500})\s*[:=]\s*(?:"(?:[^"\\]|\\.)*"(?:(?!\s*[;,]\s*(?:\uE000CTRQK\d+\uE001|(?=[^\s:=]{0,1100}\s*[:=])[^\s:=]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^\s:=]{0,500}\s*[:=]))[^\s])*|'(?:[^'\\]|\\.)*'(?:(?!\s*[;,]\s*(?:\uE000CTRQK\d+\uE001|(?=[^\s:=]{0,1100}\s*[:=])[^\s:=]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^\s:=]{0,500}\s*[:=]))[^\s])*|\S+?(?=\s|$|[,;]\s*(?:\uE000CTRQK\d+\uE001|(?=[^\s:=]{0,1100}\s*[:=])[^\s:=]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^\s:=]{0,500}\s*[:=])|["'](?=\s|$|[,;}])))/gi,
  `$1=${REDACTED}`,
];

// A next-key match needs an assignment delimiter after the current one. With
// only one delimiter in the text, that alternative cannot match; retain the
// placeholder alternative and the rest of the assignment grammar unchanged.
const ASSIGNMENT_SINGLE_DELIMITER = new RegExp(
  ASSIGNMENT_PATTERN[0].source.replaceAll(String.raw`(?=[^\s:=]{0,1100}\s*[:=])`, '(?!)'),
  'gi',
);

function assignmentPatternFor(text: string): RegExp {
  const firstDelimiter = text.search(/[:=]/);
  return firstDelimiter >= 0 && !/[:=]/.test(text.slice(firstDelimiter + 1))
    ? ASSIGNMENT_SINGLE_DELIMITER
    : ASSIGNMENT_PATTERN[0];
}

/** Return the index just past a balanced `{…}` or `[…]`, respecting quotes and escapes. */
function balancedValueEnd(text: string, start: number): number | undefined {
  const stack: string[] = [];
  let quote: '"' | "'" | undefined;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (quote !== undefined) {
      if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === quote) {
        quote = undefined;
      }
      continue;
    }
    if (character === '"' || character === "'") {
      quote = character;
    } else if (character === '{') {
      stack.push('}');
    } else if (character === '[') {
      stack.push(']');
    } else if (character === '}' || character === ']') {
      if (stack.pop() !== character) {
        return undefined;
      }
      if (stack.length === 0) {
        return index + 1;
      }
    }
  }
  return undefined;
}

/**
 * Mark characters inside a JSON-like quoted string. A quote only opens a string after
 * `{`, `[`, `,`, `:`, `=` or at the start, so prose apostrophes do not hide assignments.
 */
function quotedStringMask(text: string): Uint8Array {
  const mask = new Uint8Array(text.length);
  let quote: '"' | "'" | undefined;
  let escaped = false;
  let previousSignificant = '';
  for (let index = 0; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (quote !== undefined) {
      mask[index] = 1;
      if (escaped) {
        escaped = false;
      } else if (character === '\\') {
        escaped = true;
      } else if (character === quote) {
        quote = undefined;
      }
      continue;
    }
    if (
      (character === '"' || character === "'") &&
      (previousSignificant === '' ||
        previousSignificant === '{' ||
        previousSignificant === '[' ||
        previousSignificant === ',' ||
        previousSignificant === ':' ||
        previousSignificant === '=')
    ) {
      quote = character;
      previousSignificant = character;
      continue;
    }
    if (character.trim() !== '') {
      previousSignificant = character;
    }
  }
  return mask;
}

/**
 * Return the index of the enclosing quoted-string boundary that starts at `start`
 * (normally its closing quote). A boundary followed by a key-like continuation is an
 * inner quote inside a composite, not the real boundary, so skip it. Whitespace is not
 * proof of a real boundary: in malformed JSON an unlabeled secret can follow a
 * whitespace-separated key inside an unclosed credential composite. If the string never
 * closes, return the end of the text so the tail is redacted.
 */
function quotedRegionEnd(text: string, mask: Uint8Array, start: number): number {
  for (let index = start; index < mask.length; index += 1) {
    if (mask[index] !== 1 || (index + 1 < mask.length && mask[index + 1] === 1)) {
      continue;
    }
    if (index + 1 >= mask.length) {
      return mask.length;
    }
    const continuation = text.slice(index + 1, index + 1 + 640);
    if (/^\s*["']?[A-Za-z0-9_.-]{0,500}["']?\s*[:=]/.test(continuation)) {
      continue;
    }
    return index;
  }
  return mask.length;
}

/**
 * Redact object/array values after credential keys before the scalar passes run.
 * A quote-aware bracket stack handles arbitrary nesting and braces inside strings,
 * which a bounded regular expression cannot express. A composite that sits inside a
 * quoted string is bounded by that string's closing quote, so an unbalanced literal
 * cannot suppress the rest of the body. An unbalanced top-level composite is redacted
 * to the end of the text so truncation cannot leave its contents readable.
 */
function compositeValueSpans(text: string): readonly RedactionSpan[] {
  const pattern = new RegExp(COMPOSITE_ASSIGNMENT_PATTERN.source, 'gi');
  const stringMask = quotedStringMask(text);
  const spans: RedactionSpan[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const valueStart = match.index + match[0].length;
    const first = text.charAt(valueStart);
    if (first !== '{' && first !== '[') {
      continue;
    }
    const insideString = stringMask[match.index] === 1;
    const balanced = balancedValueEnd(text, valueStart);
    const valueEnd =
      balanced !== undefined && balanced < text.length
        ? balanced
        : insideString
          ? quotedRegionEnd(text, stringMask, valueStart)
          : text.length;
    if (valueEnd <= valueStart) {
      continue;
    }
    spans.push({ start: valueStart, end: valueEnd, headerStart: match.index });
    pattern.lastIndex = valueEnd;
  }
  return spans;
}

const QUOTED_KEY_PATTERNS: readonly RegExp[] = [
  /("([^"\r\n]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^"\r\n]{0,500})"[^"\r\n:=]{0,500}\s*)([:=])\s*(?:"(?:[^"\\]|\\.)*"[^,\s}]*|'(?:[^'\\]|\\.)*'[^,\s}]*|[^,\s}]+)/gi,
  /('([^'\r\n]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^'\r\n]{0,500})'[^'\r\n:=]{0,500}\s*)([:=])\s*(?:"(?:[^"\\]|\\.)*"[^,\s}]*|'(?:[^'\\]|\\.)*'[^,\s}]*|[^,\s}]+)/gi,
];

function stripControlCharacters(text: string): string {
  let result = '';
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    const bidi =
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2060 && code <= 0x206f) ||
      (code >= 0x180b && code <= 0x180e) ||
      (code >= 0xfe00 && code <= 0xfe0f) ||
      (code >= 0xe000 && code <= 0xf8ff) ||
      (code >= 0xf0000 && code <= 0xffffd) ||
      (code >= 0x100000 && code <= 0x10fffd) ||
      code === 0x034f ||
      code === 0x061c ||
      code === 0x200b ||
      code === 0x200c ||
      code === 0x200d ||
      code === 0x200e ||
      code === 0x200f ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0x3164 ||
      code === 0xfeff ||
      code === 0x00ad;
    const control = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    if (character === '\n' || character === '\t') {
      result += character;
    } else if (control) {
      result += ' ';
    } else if (!bidi) {
      result += character;
    }
  }
  return result;
}

/** @internal Exported for the pre-bound surrogate regression test. */
export function sliceCodeUnits(text: string, limit: number): string {
  if (text.length <= limit) {
    return text;
  }
  const sliced = text.slice(0, limit);
  const last = sliced.charCodeAt(sliced.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced;
}

function truncate(text: string, maxLength: number): string {
  const characters = Array.from(text);
  if (characters.length <= maxLength) {
    return text;
  }
  const head = characters.slice(0, Math.max(0, maxLength - 1)).join('');
  return `${head.replace(/\\+$/, '')}…`;
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>]/g, (character) => {
    switch (character) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      default:
        return character;
    }
  });
}

interface RedactionSpan {
  readonly start: number;
  readonly end: number;
  readonly headerStart?: number;
}

interface RawCause {
  readonly header?: RedactionSpan | undefined;
  readonly headerText: string;
  readonly values: readonly RedactionSpan[];
  readonly escapedQuote?: boolean;
}
interface RawContext {
  readonly length: number;
  readonly causes: readonly RawCause[];
}
const normalizedHeader = (text: string): string => text.toLowerCase().replace(/\s+/g, ' ');

interface GenericSeed {
  readonly kind: 'generic';
  readonly owner: object;
  readonly at: number;
  readonly prefix: string;
  readonly requiresDelimiter?: boolean;
}
type RecognitionSeed = InstallationSeed | GenericSeed;
function seedKey(seed: RecognitionSeed): string {
  return seed.kind === 'installation'
    ? `i:${seed.prefix}:${seed.body}`
    : `g:${seed.requiresDelimiter ? 'delimiter:' : ''}${seed.prefix}`;
}

/** Canonical publication bytes and syntax the actual parser removes from visible text. */
interface RemovedOwner extends RedactionSpan {
  readonly sources: readonly PublicationSourceRange[];
  readonly headers: ReadonlySet<string>;
  readonly blockBoundary: boolean;
  readonly wholeValue: boolean;
  readonly formattingGap: boolean;
  readonly emptyFormattingGap: boolean;
  readonly id: object;
}
interface InstallationSeed {
  readonly kind: 'installation';
  readonly owner: object;
  readonly at: number;
  readonly prefix: string;
  readonly body: string;
}
interface PublicationText {
  readonly text: string;
  readonly hidden: readonly boolean[];
  readonly literal: readonly boolean[];
  readonly sensitive: readonly boolean[];
  readonly origins: readonly number[] | undefined;
  readonly protectedOrigins: Map<number, readonly number[]> | undefined;
  readonly sourceStarts: readonly number[] | undefined;
  readonly sourceEnds: readonly number[] | undefined;
  readonly rawContext: RawContext | undefined;
  readonly removed: readonly RemovedOwner[];
  readonly seeds: readonly RecognitionSeed[];
}

function publicationText(text: string, hidden = false, literal = false): PublicationText {
  return {
    text,
    removed: [],
    seeds: [],
    sensitive: Array<boolean>(text.length).fill(false),
    origins: undefined,
    protectedOrigins: undefined,
    sourceStarts: undefined,
    sourceEnds: undefined,
    rawContext: undefined,
    hidden: Array<boolean>(text.length).fill(hidden),
    literal: Array<boolean>(text.length).fill(literal),
  };
}

// Parser-owned nonvoid tags, empty comments, and valueless break elements are
// formatting gaps. Other void elements can occupy a value.
function isHtmlFormattingGap(text: string): boolean {
  const isComment = text.startsWith('<!--') && text.endsWith('-->');
  const isCdata = text.startsWith('<![CDATA[') && text.endsWith(']]>');
  if (isComment || isCdata) {
    // Ownership is already established. Normalize only the owned payload to
    // distinguish a recognition-empty gap from an occupied value.
    const payload = text.slice(isComment ? 4 : 9, -3);
    return installationView(publicationText(payload), false).text.trim().length === 0;
  }
  const match = /^<\/?([A-Za-z][\w:-]*)(?=\s|>|\/)/.exec(text);
  if (!match) return false;
  if (/^(?:br|wbr)$/i.test(match[1]!)) return true;
  return !/^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/i.test(
    match[1]!,
  );
}

/** Only actual owned content contributes recognition evidence; never publish it. */
function removedPublication(
  marker: string,
  owned: string | PublicationText,
  payloads?: readonly string[],
  explicitSources?: readonly PublicationSourceRange[],
  explicitContext?: RawContext,
  blockBoundary = false,
): PublicationText {
  const value = publicationText(marker, !blockBoundary);
  const owner = {};
  const text = typeof owned === 'string' ? owned : owned.text;
  const seeds: RecognitionSeed[] = [];
  const headers = new Set<string>();
  const sources: PublicationSourceRange[] = [...(explicitSources ?? [])];
  if (typeof owned !== 'string') {
    if (owned.sourceStarts && owned.sourceEnds) {
      let first = Infinity;
      let last = -1;
      for (let index = 0; index < owned.text.length; index++)
        if (owned.sourceStarts[index]! >= 0) {
          first = Math.min(first, owned.sourceStarts[index]!);
          last = Math.max(last, owned.sourceEnds[index]!);
        }
      if (last >= 0) sources.push({ start: first, end: last });
    }
    for (const old of owned.removed) {
      sources.push(...old.sources);
      for (const header of old.headers) headers.add(header);
    }
  }
  const mergedSources: { start: number; end: number }[] = [];
  for (const source of sources.sort((left, right) => left.start - right.start)) {
    const old = mergedSources.at(-1);
    if (old && source.start <= old.end) old.end = Math.max(old.end, source.end);
    else mergedSources.push({ ...source });
  }
  // Keep only bounded recognition summaries, including partial prefix splits.
  // Representation decoding cannot create ownership: this content is already owned.
  for (const omitRepresentation of blockBoundary ? [] : [false, true]) {
    const decoded = installationView(publicationText(text), false, omitRepresentation).text;
    for (const match of decoded.matchAll(
      /ghs_[A-Za-z0-9._-]*|ghs(?![A-Za-z0-9_])|gh(?![A-Za-z0-9_])|g(?![A-Za-z0-9_])|hs(?![A-Za-z0-9_])|h(?![A-Za-z0-9_])|s(?![A-Za-z0-9_])|hs_[A-Za-z0-9._-]*|s_[A-Za-z0-9._-]*|_[A-Za-z0-9._-]*/gi,
    )) {
      const underscore = match[0].indexOf('_');
      seeds.push({
        kind: 'installation',
        owner,
        at: marker.length,
        prefix: underscore < 0 ? match[0] : match[0].slice(0, underscore + 1),
        body: underscore < 0 ? '' : match[0].slice(underscore + 1, underscore + 21),
      });
    }
  }
  const semanticPayloads =
    payloads ?? (marker.includes('html removed') ? htmlPayloads(text) : [text]);
  for (const payload of semanticPayloads) {
    const prefix = installationView(publicationText(payload), false, false, false, true).text;
    if (!blockBoundary) {
      let longest = '';
      for (const match of prefix.matchAll(/[A-Za-z0-9._-]+/g))
        if (match[0].length > longest.length) longest = match[0];
      if (longest)
        seeds.push({
          kind: 'installation',
          owner,
          at: marker.length,
          prefix: '',
          body: longest.slice(0, 20),
        });
    }
    // Parser-accepted fields can already be decoded. Observe their original
    // spelling as well as the additional representation view before either
    // can suppress independent pending quoted-value state.
    for (const observed of new Set([
      payload,
      prefix,
      normalizeOverlongCredentialKeys(payload),
      normalizeOverlongCredentialKeys(prefix),
    ])) {
      const payloadHeaders = new Set<string>();
      const pending = pendingGeneric(observed, '', payloadHeaders);
      const completeHeader = new RegExp(`(?:${COMPOSITE_ASSIGNMENT_PATTERN.source})$`, 'i');
      const occupied =
        wholePrivateURL(observed) && completeHeader.test(observed) ? observed + 'A' : observed;
      const continuation = occupied + (blockBoundary ? '\n' : '');
      if (pending && (!blockBoundary || pendingGeneric(continuation))) {
        for (const header of payloadHeaders) headers.add(header);
        seeds.push({ kind: 'generic', owner, at: marker.length, prefix: continuation });
      }
      // A complete credential-shaped key can end inside an actual owner while
      // its assignment delimiter remains visible outside it. Only replay this
      // state when that delimiter really follows the owner.
      if (!pending && !blockBoundary) {
        if (CREDENTIAL_KEY_PRESENT.test(observed)) {
          const withDelimiter = normalizeOverlongCredentialKeys(observed + '=');
          if (pendingGeneric(withDelimiter))
            seeds.push({
              kind: 'generic',
              owner,
              at: marker.length,
              prefix: withDelimiter.slice(0, -1),
              requiresDelimiter: true,
            });
        }
      }
    }
  }
  const formattingGap = marker.includes('html removed') && isHtmlFormattingGap(text);
  // A parser-owned container with only presentation attributes is also a
  // formatting gap; substantive attributes can represent a removed value.
  const presentationOnly =
    /^<\/?[A-Za-z][\w:-]*(?:\s+(?:class|id|style)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*\s*\/?>$/i.test(
      text,
    );
  const emptyFormattingGap =
    formattingGap &&
    (presentationOnly ||
      semanticPayloads.every(
        (payload) => installationView(publicationText(payload), false).text.trim().length === 0,
      ));
  const unique = new Map<string, RecognitionSeed>();
  for (const seed of seeds) unique.set(seedKey(seed), seed);
  return {
    ...value,
    removed: [
      {
        id: owner,
        start: 0,
        end: marker.length,
        sources: mergedSources,
        headers,
        blockBoundary,
        wholeValue: payloads?.length === 0,
        formattingGap,
        emptyFormattingGap,
      },
    ],
    rawContext: explicitContext ?? (typeof owned === 'string' ? undefined : owned.rawContext),
    seeds: [...unique.values()],
  };
}

function publicationSlice(
  value: PublicationText,
  start: number,
  end = value.text.length,
): PublicationText {
  let low = 0;
  let high = value.removed.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (value.removed[middle]!.end <= start) low = middle + 1;
    else high = middle;
  }
  const removed: RemovedOwner[] = [];
  for (
    let index = low;
    start < end && index < value.removed.length && value.removed[index]!.start < end;
    index++
  ) {
    const owner = value.removed[index]!;
    removed.push({
      ...owner,
      start: Math.max(start, owner.start) - start,
      end: Math.min(end, owner.end) - start,
    });
  }
  low = 0;
  high = value.seeds.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (value.seeds[middle]!.at < start) low = middle + 1;
    else high = middle;
  }
  const seeds: RecognitionSeed[] = [];
  for (let index = low; index < value.seeds.length; index++) {
    const seed = value.seeds[index]!;
    if (seed.at > end || (seed.at === end && end !== value.text.length)) break;
    seeds.push({ ...seed, at: seed.at - start });
  }
  return {
    text: value.text.slice(start, end),
    sensitive: value.sensitive.slice(start, end),
    origins: value.origins?.slice(start, end),
    protectedOrigins: value.protectedOrigins,
    sourceStarts: value.sourceStarts?.slice(start, end),
    sourceEnds: value.sourceEnds?.slice(start, end),
    rawContext: value.rawContext,
    removed,
    seeds,
    hidden: value.hidden.slice(start, end),
    literal: value.literal.slice(start, end),
  };
}

function publicationJoin(values: readonly PublicationText[]): PublicationText {
  let offset = 0;
  const removed: RemovedOwner[] = [];
  const seeds: RecognitionSeed[] = [];
  for (const value of values) {
    for (const owner of value.removed)
      removed.push({ ...owner, start: owner.start + offset, end: owner.end + offset });
    for (const seed of value.seeds) seeds.push({ ...seed, at: seed.at + offset });
    offset += value.text.length;
  }
  return {
    removed,
    seeds: seeds.sort((left, right) => left.at - right.at),
    text: values.map((value) => value.text).join(''),
    sensitive: values.flatMap((value) => [...value.sensitive]),
    sourceStarts: values.some((value) => value.sourceStarts)
      ? values.flatMap((value) =>
          value.sourceStarts ? [...value.sourceStarts] : Array<number>(value.text.length).fill(-1),
        )
      : undefined,
    sourceEnds: values.some((value) => value.sourceEnds)
      ? values.flatMap((value) =>
          value.sourceEnds ? [...value.sourceEnds] : Array<number>(value.text.length).fill(-1),
        )
      : undefined,
    rawContext: values.find((value) => value.rawContext)?.rawContext,
    protectedOrigins: values.find((value) => value.protectedOrigins)?.protectedOrigins,
    origins: values.some((value) => value.origins !== undefined)
      ? values.flatMap((value) =>
          value.origins ? [...value.origins] : Array<number>(value.text.length).fill(-1),
        )
      : undefined,
    hidden: values.flatMap((value) => [...value.hidden]),
    literal: values.flatMap((value) => [...value.literal]),
  };
}

function publicationEdits(
  input: PublicationText,
  edits: readonly {
    readonly start: number;
    readonly end: number;
    readonly value: PublicationText;
  }[],
): PublicationText {
  const output: PublicationText[] = [];
  const accepted: (typeof edits)[number][] = [];
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    accepted.push(edit);
    output.push({ ...publicationSlice(input, cursor, edit.start), seeds: [] }, edit.value);
    cursor = edit.end;
  }
  output.push({ ...publicationSlice(input, cursor), seeds: [] });
  const result = publicationJoin(output);
  const surviving = new Set(result.removed.map((owner) => owner.id));
  const transfers = new Map<object, object>();
  let editIndex = 0;
  for (const owner of input.removed) {
    while (accepted[editIndex] && accepted[editIndex]!.end <= owner.start) editIndex++;
    const edit = accepted[editIndex];
    if (edit && edit.start <= owner.start && edit.end >= owner.end && edit.value.removed[0])
      transfers.set(owner.id, edit.value.removed[0].id);
  }
  const shifts: number[] = [];
  let shift = 0;
  for (const edit of accepted) {
    shifts.push(shift);
    shift += edit.value.text.length - (edit.end - edit.start);
  }
  const seeds = [...result.seeds];
  for (const seed of input.seeds) {
    const owner = surviving.has(seed.owner) ? seed.owner : transfers.get(seed.owner);
    if (!owner) continue; // Credential redaction retires recognition evidence.
    let low = 0;
    let high = accepted.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (accepted[middle]!.end <= seed.at) low = middle + 1;
      else high = middle;
    }
    const edit = accepted[low];
    const delta = shifts[low] ?? shift;
    const at = edit && seed.at >= edit.start ? edit.start + delta : seed.at + delta;
    seeds.push({ ...seed, owner, at });
  }
  const seen = new Map<object, Set<string>>();
  return {
    ...result,
    seeds: seeds
      .sort((left, right) => left.at - right.at)
      .filter((seed) => {
        const key = `${seed.at}:${seedKey(seed)}`;
        const keys = seen.get(seed.owner) ?? new Set<string>();
        seen.set(seed.owner, keys);
        if (keys.has(key)) return false;
        keys.add(key);
        return true;
      }),
  };
}

function publicationReplace(
  input: PublicationText,
  pattern: RegExp,
  replacement: (match: RegExpExecArray) => PublicationText,
): PublicationText {
  return publicationEdits(
    input,
    [...input.text.matchAll(pattern)].map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
      value: replacement(match),
    })),
  );
}

/** Keep parser-decoded punctuation opaque to fallback syntax recognition. */
function publicationSyntaxReplace(
  input: PublicationText,
  pattern: RegExp,
  replacement: (match: RegExpExecArray) => PublicationText,
): PublicationText {
  const syntax = input.text
    .split('')
    .map((character, index) => (input.literal[index] ? '\uFFFD' : character))
    .join('');
  return publicationEdits(
    input,
    [...syntax.matchAll(pattern)].map((match) => ({
      start: match.index,
      end: match.index + match[0].length,
      value: replacement(match),
    })),
  );
}

/** Decode representation only; this does not guess ownership of HTML, images or links. */
function installationView(
  input: PublicationText,
  omitHidden: boolean,
  omitRepresentation = false,
  preserveGenericSyntax = false,
  preserveEscapedQuote = false,
  omitGeneratedOwners = false,
): {
  readonly text: string;
  readonly starts: readonly number[];
  readonly ends: readonly number[];
} {
  const visible: string[] = [];
  const original: number[] = [];
  let ownerIndex = 0;
  for (let index = 0; index < input.text.length; index++) {
    if (omitGeneratedOwners) {
      while (input.removed[ownerIndex] && input.removed[ownerIndex]!.end <= index) ownerIndex++;
      const owner = input.removed[ownerIndex];
      if (owner && owner.start <= index && input.hidden[index]) continue;
    }
    // A conservative representation view also detects visibly spelled-out
    // emphasis/code delimiters; it never assigns ownership to HTML or links.
    if (omitRepresentation && !input.literal[index] && /[*`~]/.test(input.text[index]!)) continue;
    if (!omitHidden || !input.hidden[index]) {
      visible.push(input.text[index]!);
      original.push(index);
    }
  }
  const text = visible.join('');
  // Printable ASCII without escape introducers cannot decode or lose private
  // units, so source offsets already describe the final recognition view.
  let plainAscii = true;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if ((code < 32 && code !== 9 && code !== 10) || code > 126 || code === 38 || code === 92) {
      plainAscii = false;
      break;
    }
  }
  if (plainAscii) return { text, starts: original, ends: original.map((index) => index + 1) };
  const chunks: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let cursor = 0;
  const append = (start: number, end: number, decoded: string): void => {
    chunks.push(decoded);
    for (let index = 0; index < decoded.length; index++) {
      starts.push(original[start]!);
      ends.push(original[end - 1]! + 1);
    }
  };
  for (const match of text.matchAll(
    /\\[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]|&[a-z#][a-z0-9]{1,31};/gi,
  )) {
    for (; cursor < match.index; cursor++) append(cursor, cursor + 1, text[cursor]!);
    const decoded = markdown.utils.unescapeAll(match[0]);
    if (
      (preserveGenericSyntax && /["'\\{}[\]]/.test(decoded)) ||
      (preserveEscapedQuote && match[0].startsWith('\\') && /["'\\]/.test(decoded))
    ) {
      for (let index = match.index; index < match.index + match[0].length; index++)
        append(index, index + 1, text[index]!);
    } else append(match.index, match.index + match[0].length, decoded);
    cursor = match.index + match[0].length;
  }
  for (; cursor < text.length; cursor++) append(cursor, cursor + 1, text[cursor]!);
  const decoded = chunks.join('');
  const removals = privateTextRemovalSpans(decoded);
  const cleaned: string[] = [];
  const cleanStarts: number[] = [];
  const cleanEnds: number[] = [];
  let removal = 0;
  for (let index = 0; index < decoded.length; index++) {
    while (removals[removal] && removals[removal]!.end <= index) removal++;
    if (removals[removal] && removals[removal]!.start <= index) continue;
    // Preserve the existing representation policy for C0 controls (spaces),
    // after whole internal markers and removable controls have been discarded.
    cleaned.push(stripControlCharacters(decoded[index]!));
    cleanStarts.push(starts[index]!);
    cleanEnds.push(ends[index]!);
  }
  return { text: cleaned.join(''), starts: cleanStarts, ends: cleanEnds };
}

/**
 * Compact credential bodies without destroying their prefix or Markdown syntax.
 * Each replacement is a distinct single alphanumeric absent from the original
 * input. Runs potentially inside brackets remain unchanged: reference labels use
 * raw spelling and have a length limit, neither preserved by decoded compaction.
 * If no safe character remains, the normal parser bound applies.
 */
function compactInstallationRuns(
  input: string,
  sensitivity: readonly boolean[],
  rawContext: RawContext,
): {
  readonly text: string;
  readonly atoms: readonly string[];
  readonly sensitive: readonly boolean[];
  readonly publication: PublicationText;
} {
  const view = installationView(publicationText(input), false);
  const reserved = (
    input +
    view.text +
    '[REDACTED][html removed][image removed][link removed][content omitted]'
  )
    .toLowerCase()
    .toUpperCase();
  // Publication can synthesize list numbers, but never fresh ASCII letters other
  // than its fixed marker words. Reserve those words and use letters only.
  const available = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].filter(
    (character) => !reserved.includes(character),
  );
  // Conservatively protect everything between any opening and later closing
  // bracket, including escaped or nested brackets. This also protects definitions
  // and explicit labels without trying to duplicate the parser's grammar.
  const firstBracket = input.indexOf('[');
  const lastBracket = input.lastIndexOf(']');
  const atoms = new Map<string, string>();
  const edits: { start: number; end: number; value: PublicationText }[] = [];
  for (const candidate of view.text.matchAll(/ghs_[A-Za-z0-9._-]{20,}/gi)) {
    const bodyStart = candidate.index + 4;
    const body = candidate[0].slice(4);
    for (const run of body.matchAll(/[A-Za-z0-9]+/g)) {
      const start = bodyStart + run.index;
      const sourceStart = view.starts[start]!;
      const sourceEnd = view.ends[start + run[0].length - 1]!;
      if (firstBracket >= 0 && sourceStart > firstBracket && sourceEnd <= lastBracket) continue;
      const key = run[0].toUpperCase();
      let atom = atoms.get(key);
      if (atom === undefined) {
        atom = available.shift();
        if (atom === undefined) continue;
        atoms.set(key, atom);
      }
      edits.push({
        start: view.starts[start]!,
        end: view.ends[start + run[0].length - 1]!,
        value: {
          ...publicationText(atom),
          sourceStarts: [view.starts[start]!],
          sourceEnds: [view.ends[start + run[0].length - 1]!],
          rawContext,
          sensitive: [
            sensitivity
              .slice(view.starts[start]!, view.ends[start + run[0].length - 1]!)
              .some(Boolean),
          ],
        },
      });
    }
  }
  const compacted = publicationEdits(
    {
      ...publicationText(input),
      sensitive: sensitivity,
      sourceStarts: Array.from({ length: input.length }, (_, index) => index),
      sourceEnds: Array.from({ length: input.length }, (_, index) => index + 1),
      rawContext,
    },
    edits,
  );
  return {
    text: compacted.text,
    sensitive: compacted.sensitive,
    atoms: [...atoms.values()],
    publication: compacted,
  };
}

/** Match all immutable canonical views before replacing any credential prefix. */
function redactInstallationTokens(
  input: PublicationText,
  includeFragments: boolean,
  compactedAtoms: readonly string[],
): PublicationText {
  const spans: RedactionSpan[] = [];
  for (const [omitHidden, omitRepresentation, omitGeneratedOwners] of [
    [false, false, false],
    [true, false, false],
    [false, true, false],
    [true, true, false],
    [false, false, true],
    [false, true, true],
  ] as const) {
    const view = installationView(
      input,
      omitHidden,
      omitRepresentation,
      false,
      false,
      omitGeneratedOwners,
    );
    const owners = new Set(input.removed.map((owner) => owner.id));
    const runEnds = new Uint32Array(view.text.length + 1);
    for (let index = view.text.length - 1; index >= 0; index--)
      runEnds[index] = /[A-Za-z0-9._-]/.test(view.text[index]!) ? runEnds[index + 1]! + 1 : 0;
    let previousBoundary = -1;
    const fragments = new Map<string, object>();
    const bodyOwners = new Set<object>();
    let removedBody = '';
    const bodyEvidence: { boundary: number; owner: object; length: number }[] = [];
    for (const seed of input.seeds) {
      if (seed.kind !== 'installation' || !owners.has(seed.owner)) continue;
      let low = 0;
      let high = view.starts.length;
      while (low < high) {
        const middle = (low + high) >>> 1;
        if (view.starts[middle]! < seed.at) low = middle + 1;
        else high = middle;
      }
      const boundary = low;
      if (!seed.prefix && seed.body)
        bodyEvidence.push({ boundary, owner: seed.owner, length: seed.body.length });
      if (boundary !== previousBoundary) {
        fragments.clear();
        bodyOwners.clear();
        removedBody = '';
      }
      previousBoundary = boundary;
      if (!seed.prefix && seed.body && !bodyOwners.has(seed.owner)) {
        bodyOwners.add(seed.owner);
        removedBody = (removedBody + seed.body).slice(0, 20);
      }
      const ownerBody = !seed.prefix && seed.body ? removedBody : seed.body;
      const prefixes = [seed.prefix];
      // Adjacent actual removals can each own a different prefix fragment.
      // There are only ten nonempty substrings of ghs_, so this state is fixed.
      for (const [prefix, owner] of fragments) {
        const combined = prefix + seed.prefix.toLowerCase();
        if (owner !== seed.owner && 'ghs_'.includes(combined)) prefixes.push(combined);
      }
      if (!seed.body)
        for (const prefix of prefixes) fragments.set(prefix.toLowerCase(), seed.owner);
      const before = view.text.slice(Math.max(0, boundary - 24), boundary);
      const followingLength = runEnds[boundary]!;
      const following = view.text.slice(boundary, boundary + Math.min(24, followingLength));
      for (const prefix of prefixes) {
        const evidence = before + prefix + ownerBody + following;
        for (const match of evidence.matchAll(/ghs_[A-Za-z0-9._-]*/gi)) {
          const hiddenStart = before.length;
          const hiddenEnd = hiddenStart + prefix.length + ownerBody.length;
          const matchEnd = match.index + match[0].length;
          if (match.index >= hiddenEnd || matchEnd <= hiddenStart) continue;
          const body = match[0].slice(4);
          if (
            body.length < 20 &&
            !includeFragments &&
            !compactedAtoms.some((atom) => body.toUpperCase().includes(atom))
          )
            continue;
          // Keep exact disjoint visible intervals. A href owner is after its label;
          // taking a min/max through it would erase unrelated label evidence.
          const precedingStart = boundary - before.length + match.index;
          if (match.index < hiddenStart) {
            for (let index = precedingStart; index < boundary; index++)
              spans.push({ start: view.starts[index]!, end: view.ends[index]! });
          }
          const continuationLength =
            matchEnd === evidence.length ? followingLength : Math.max(0, matchEnd - hiddenEnd);
          if (continuationLength)
            spans.push({
              start: view.starts[boundary]!,
              end: view.ends[boundary + continuationLength - 1]!,
            });
        }
      }
    }
    const pattern = /ghs_[A-Za-z0-9._-]*/gi;
    let evidenceIndex = 0;
    for (const match of view.text.matchAll(pattern)) {
      const body = match[0].slice(4);
      const end = match.index + match[0].length;
      while (bodyEvidence[evidenceIndex] && bodyEvidence[evidenceIndex]!.boundary < match.index + 4)
        evidenceIndex++;
      let hiddenLength = 0;
      const counted = new Set<object>();
      while (bodyEvidence[evidenceIndex] && bodyEvidence[evidenceIndex]!.boundary <= end) {
        const evidence = bodyEvidence[evidenceIndex++]!;
        if (!counted.has(evidence.owner)) {
          counted.add(evidence.owner);
          hiddenLength = Math.min(20, hiddenLength + evidence.length);
        }
      }
      const compacted = compactedAtoms.some((atom) => body.toUpperCase().includes(atom));
      if (body.length + hiddenLength < 20 && !includeFragments && !compacted) continue;
      spans.push({
        start: view.starts[match.index]!,
        end: view.ends[match.index + match[0].length - 1]!,
      });
    }
  }
  spans.sort((left, right) => left.start - right.start || right.end - left.end);
  const merged: { start: number; end: number }[] = [];
  for (const span of spans) {
    const previous = merged.at(-1);
    if (previous && span.start <= previous.end) previous.end = Math.max(previous.end, span.end);
    else merged.push({ ...span });
  }
  const redacted = publicationEdits(
    input,
    merged.map((span) => ({ ...span, value: publicationText(REDACTED) })),
  );
  return { ...redacted, seeds: redacted.seeds.filter((seed) => seed.kind === 'generic') };
}

type SensitiveObserver = (input: PublicationText, start: number, end: number) => void;

function assignmentValueOffset(match: RegExpExecArray): number {
  return match[1]!.length + /^\s*[:=]\s*/.exec(match[0].slice(match[1]!.length))![0].length;
}
function quotedValueOffset(match: RegExpExecArray): number {
  const prefix = match[1]!.length + match[3]!.length;
  return prefix + /^\s*/.exec(match[0].slice(prefix))![0].length;
}

/** Shared raw/plain staged grammar, with source origins allocated only for observation. */
function redactCredentials(
  input: string,
  observe?: (origin: number) => void,
  observeCause?: (cause: RawCause) => void,
): string {
  let text = input;
  const protectedOrigins = new Map<number, readonly number[]>();
  let protection = -2;
  const expanded = (origin: number): readonly number[] =>
    origin >= 0 ? [origin] : (protectedOrigins.get(origin) ?? []);
  let origins: number[] | undefined;
  const edits = (
    spans: readonly {
      start: number;
      end: number;
      value: string;
      sensitiveStart: number;
      headerStart?: number;
    }[],
  ): void => {
    if (!spans.length) return;
    if (!origins && (observe || observeCause))
      origins = Array.from({ length: input.length }, (_, index) => index);
    const chunks: string[] = [];
    const mapped: number[] | undefined = origins ? [] : undefined;
    let cursor = 0;
    for (const span of spans) {
      if (origins && observe)
        for (let index = span.sensitiveStart; index < span.end; index++) {
          for (const origin of expanded(origins[index]!)) observe(origin);
        }
      if (origins && observeCause) {
        const mappedSpans = (first: number, last: number): RedactionSpan[] => {
          const unique = new Set<number>();
          for (let index = first; index < last; index++)
            for (const origin of expanded(origins![index]!)) unique.add(origin);
          const ranges: { start: number; end: number }[] = [];
          for (const origin of [...unique].sort((left, right) => left - right)) {
            const old = ranges.at(-1);
            if (old && old.end === origin) old.end++;
            else ranges.push({ start: origin, end: origin + 1 });
          }
          return ranges;
        };
        const values = mappedSpans(span.sensitiveStart, span.end);
        const headerStart = span.headerStart ?? span.start;
        const header = mappedSpans(headerStart, span.sensitiveStart);
        if (values.length)
          observeCause({
            header: header.length
              ? { start: header[0]!.start, end: header.at(-1)!.end }
              : undefined,
            headerText: normalizedHeader(text.slice(headerStart, span.sensitiveStart)),
            values,
            escapedQuote: /(?:^|[^\\])(?:\\\\)*\\["']/.test(
              text.slice(span.sensitiveStart, span.end),
            ),
          });
      }
      chunks.push(text.slice(cursor, span.start), span.value);
      if (mapped && origins) {
        for (let index = cursor; index < span.start; index++) mapped.push(origins[index]!);
        const footprint = new Set<number>();
        for (let index = span.start; index < span.end; index++)
          for (const origin of expanded(origins[index]!)) footprint.add(origin);
        const identity = footprint.size ? protection-- : -1;
        if (footprint.size) protectedOrigins.set(identity, [...footprint]);
        for (let index = 0; index < span.value.length; index++) mapped.push(identity);
      }
      cursor = span.end;
    }
    chunks.push(text.slice(cursor));
    if (mapped && origins)
      for (let index = cursor; index < text.length; index++) mapped.push(origins[index]!);
    text = chunks.join('');
    origins = mapped;
  };
  const replace = (
    pattern: RegExp,
    replacement: (match: RegExpExecArray) => string,
    offset: (match: RegExpExecArray) => number = () => 0,
  ): void => {
    edits(
      [...text.matchAll(pattern)].map((match) => ({
        start: match.index,
        end: match.index + match[0].length,
        value: replacement(match),
        sensitiveStart: match.index + offset(match),
      })),
    );
  };
  for (const [pattern, replacement] of PRE_PATTERNS)
    replace(
      pattern,
      () => replacement,
      (match) => (pattern.source.includes('Bearer') ? /^Bearer\s+/i.exec(match[0])![0].length : 0),
    );
  // Every remaining credential pattern requires one of these key spellings.
  // Check after the preceding replacements, which can change the scanned text.
  if (!CREDENTIAL_KEY_PRESENT.test(text)) return text;
  edits(
    compositeValueSpans(text).map((span) => ({
      ...span,
      value: REDACTED,
      sensitiveStart: span.start,
    })),
  );
  const saved: string[] = [];
  for (const pattern of QUOTED_KEY_PATTERNS)
    replace(
      pattern,
      (match) => {
        const index = saved.length;
        saved.push(`${match[1]!}${match[3]!} ${REDACTED}`);
        return `\uE000CTRQK${index}\uE001`;
      },
      quotedValueOffset,
    );
  replace(assignmentPatternFor(text), (match) => `${match[1]!}=${REDACTED}`, assignmentValueOffset);
  return text.replace(
    /\uE000CTRQK(\d+)\uE001/g,
    (_match, index: string) => saved[Number(index)] ?? _match,
  );
}

/** Find credential-shaped assignment keys beyond the normal 500-unit grammar. */
function overlongCredentialKeys(input: string): RedactionSpan[] {
  if (input.length <= 500 || !CREDENTIAL_KEY_PRESENT.test(input)) return [];
  if (!/["']/.test(input) && !/[A-Za-z0-9_.-]{501}/.test(input)) return [];
  const spans: RedactionSpan[] = [];
  for (const match of input.matchAll(/[A-Za-z0-9_.-]+/g)) {
    const key = match[0];
    const credential = CREDENTIAL_KEY_PRESENT.exec(key);
    if (!credential) continue;
    let start = match.index;
    let end = start + key.length;
    let separator = end;
    while (separator < input.length && /\s/.test(input[separator]!)) separator++;
    const quote = input[separator];
    if (quote === '"' || quote === "'") {
      let opener = start - 1;
      while (opener >= 0 && /\s/.test(input[opener]!)) opener--;
      if (input[opener] === quote) {
        // Include padding inside the quotes in the private replacement span.
        start = opener + 1;
        end = separator++;
        while (separator < input.length && /\s/.test(input[separator]!)) separator++;
      }
    }
    const credentialStart = match.index + credential.index;
    const credentialEnd = credentialStart + credential[0].length;
    if (credentialStart - start <= 500 && end - credentialEnd <= 500) continue;
    if (input[separator] === ':' || input[separator] === '=') spans.push({ start, end });
  }
  return spans;
}

/** Shorten only overlong keys in a private recognition string. */
function normalizeOverlongCredentialKeys(input: string): string {
  const spans = overlongCredentialKeys(input);
  if (!spans.length) return input;
  const chunks: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    chunks.push(input.slice(cursor, span.start), 'password');
    cursor = span.end;
  }
  chunks.push(input.slice(cursor));
  return chunks.join('');
}

/** Add one decoded recognition view without changing raw parser bytes. */
function rawGenericSensitivity(
  input: string,
  rawOverlong: readonly RedactionSpan[],
): {
  readonly sensitive: readonly boolean[];
  readonly context: RawContext;
} {
  const causes: RawCause[] = [];
  redactCredentials(input, undefined, (cause) => causes.push(cause));
  const view = installationView(publicationText(input), false, false, true);
  if (view.text !== input)
    redactCredentials(view.text, undefined, (cause) => {
      const mapped = (span: RedactionSpan): RedactionSpan => ({
        start: view.starts[span.start]!,
        end: view.ends[span.end - 1]!,
      });
      causes.push({
        ...cause,
        header: cause.header ? mapped(cause.header) : undefined,
        values: cause.values.map(mapped),
      });
    });
  // Normalize overlong credential-shaped keys only in a private recognition
  // view. Observe values before ordinary redaction can consume their headers.
  // These raw causes are not retired by ownership of an unrelated header.
  const observeOverlong = (
    source: string,
    spans: readonly RedactionSpan[],
    sourceStart: (index: number) => number,
    sourceEnd: (index: number) => number,
  ): void => {
    if (!spans.length) return;
    const chunks: string[] = [];
    const origins: number[] = [];
    let cursor = 0;
    for (const span of spans) {
      chunks.push(source.slice(cursor, span.start), 'password');
      for (let index = cursor; index < span.start; index++) origins.push(index);
      for (let index = 0; index < 'password'.length; index++) origins.push(-1);
      cursor = span.end;
    }
    chunks.push(source.slice(cursor));
    for (let index = cursor; index < source.length; index++) origins.push(index);
    const observed = Array<boolean>(input.length).fill(false);
    redactCredentials(chunks.join(''), (index) => {
      const origin = origins[index] ?? -1;
      if (origin >= 0) observed.fill(true, sourceStart(origin), sourceEnd(origin));
    });
    const values: RedactionSpan[] = [];
    for (let index = 0; index < observed.length;) {
      if (!observed[index]) {
        index++;
        continue;
      }
      const start = index++;
      while (observed[index]) index++;
      values.push({ start, end: index });
    }
    if (values.length) causes.push({ headerText: '', values });
  };
  observeOverlong(
    input,
    rawOverlong,
    (index) => index,
    (index) => index + 1,
  );
  if (view.text !== input)
    observeOverlong(
      view.text,
      overlongCredentialKeys(view.text),
      (index) => view.starts[index]!,
      (index) => view.ends[index]!,
    );
  const sensitive = Array<boolean>(input.length).fill(false);
  for (const cause of causes)
    for (const span of cause.values) sensitive.fill(true, span.start, span.end);
  return { sensitive, context: { length: input.length, causes } };
}

/** These are payloads of an already parser-owned HTML node, never ownership guesses. */
function htmlPayloads(text: string): readonly string[] {
  if (text.startsWith('<!--')) return [text.slice(4, text.endsWith('-->') ? -3 : undefined)];
  if (text.startsWith('<![CDATA[')) return [text.slice(9, text.endsWith(']]>') ? -3 : undefined)];
  const tag = /^<\/?[A-Za-z][\w:-]*/.exec(text);
  if (!tag) return [text];
  const payloads: string[] = [];
  let cursor = tag[0].length;
  while (cursor < text.length) {
    while (/\s/.test(text[cursor] ?? '') && cursor < text.length) cursor++;
    if (text[cursor] === '>' || text[cursor] === '/') break;
    const name = /^[A-Za-z_:][\w:.-]*/.exec(text.slice(cursor));
    if (!name) break;
    cursor += name[0].length;
    while (/\s/.test(text[cursor] ?? '') && cursor < text.length) cursor++;
    if (text[cursor] !== '=') continue;
    cursor++;
    while (/\s/.test(text[cursor] ?? '') && cursor < text.length) cursor++;
    const quote = text[cursor];
    const first = cursor + (quote === '"' || quote === "'" ? 1 : 0);
    cursor = first;
    if (quote === '"' || quote === "'")
      while (cursor < text.length && text[cursor] !== quote) cursor++;
    else while (cursor < text.length && !/[\s>]/.test(text[cursor]!)) cursor++;
    const value = text.slice(first, cursor);
    payloads.push(value);
    // The real closing delimiter completes the attribute value, regardless
    // of its contents. Its payload can still contain an independent header.
    const closedQuoted = (quote === '"' || quote === "'") && text[cursor] === quote;
    if (!closedQuoted && pendingGeneric(`${name[0]}=`)) payloads.push(`${name[0]}=${value}`);
    if (quote === '"' || quote === "'") cursor++;
  }
  return payloads;
}

/** Complete-grammar probes select only owners that can still affect a continuation. */
function pendingGeneric(prefix: string, gap = '', headers?: Set<string>): boolean {
  if (!prefix) return false;
  let pending = false;
  const probe = (candidate: string, start: number, end: number): void => {
    const sensitive = Array<boolean>(candidate.length).fill(false);
    redactCredentials(
      candidate,
      (origin) => {
        sensitive[origin] = true;
      },
      headers
        ? (cause) => {
            if (cause.headerText) headers.add(cause.headerText);
          }
        : undefined,
    );
    if (sensitive.slice(start, end).some(Boolean)) pending = true;
  };
  const canCloseQuote = gap !== '' || /["']/.test(prefix);
  for (let length = 1; length <= 20; length++) {
    const candidate = prefix + gap + 'Q'.repeat(length);
    probe(candidate, prefix.length + gap.length, candidate.length);
    // An unfinished quoted value may already contain whitespace inside the
    // owned prefix. It can match only after a later closing delimiter appears.
    if (!pending && canCloseQuote) {
      for (const quote of ['"', "'"])
        probe(candidate + quote, prefix.length + gap.length, candidate.length);
    }
    if (pending && !headers) return true;
  }
  const suffix = '\nQQ\n-----END PRIVATE KEY-----';
  probe(prefix + gap + suffix, prefix.length + gap.length + 1, prefix.length + gap.length + 3);
  return pending;
}

const MAX_PENDING_GENERIC_WORK = 262_144;
function redactOwnedGeneric(input: PublicationText, preserveSensitivity = false): PublicationText {
  let sensitive = [...input.sensitive];
  let work = 0;
  if (input.rawContext && input.sourceStarts && input.sourceEnds) {
    const protections = new Map<string, { start: number; end: number }[]>();
    for (const owner of input.removed)
      for (const header of owner.headers)
        for (const source of owner.sources) {
          if (++work > MAX_PENDING_GENERIC_WORK) return publicationText('[content omitted]', true);
          const ranges = protections.get(header) ?? [];
          ranges.push({ ...source });
          protections.set(header, ranges);
        }
    for (const [header, ranges] of protections) {
      const merged: { start: number; end: number }[] = [];
      for (const range of ranges.sort((left, right) => left.start - right.start)) {
        const old = merged.at(-1);
        if (old && range.start <= old.end) old.end = Math.max(old.end, range.end);
        else merged.push(range);
      }
      protections.set(header, merged);
    }
    const excluded = new Set<RawCause>();
    for (const cause of input.rawContext.causes)
      if (cause.header) {
        const ranges = protections.get(cause.headerText) ?? [];
        let low = 0;
        let high = ranges.length;
        while (low < high) {
          const middle = (low + high) >>> 1;
          if (ranges[middle]!.start <= cause.header.start) low = middle + 1;
          else high = middle;
        }
        // A decoded escaped quote can close the semantic value early. Keep the
        // independent raw cause when its value continues beyond this owner.
        if (
          low &&
          ranges[low - 1]!.end >= cause.header.end &&
          (!cause.escapedQuote || cause.values.every((value) => value.end <= ranges[low - 1]!.end))
        )
          excluded.add(cause);
      }
    if (excluded.size) {
      const raw = Array<boolean>(input.rawContext.length).fill(false);
      for (const cause of input.rawContext.causes)
        if (!excluded.has(cause))
          for (const span of cause.values) raw.fill(true, span.start, span.end);
      sensitive = input.sourceStarts.map(
        (start, index) =>
          (preserveSensitivity && sensitive[index]) ||
          (start >= 0 && raw.slice(start, input.sourceEnds![index]!).some(Boolean)),
      );
    }
  }
  const view = credentialView(input, true);
  const owners = new Map(input.removed.map((owner) => [owner.id, owner]));
  const whitespace = new Uint32Array(view.text.length + 1);
  for (let index = view.text.length - 1; index >= 0; index--)
    whitespace[index] = /\s/.test(view.text[index]!) ? whitespace[index + 1]! + 1 : 0;
  for (const seed of input.seeds) {
    if (seed.kind !== 'generic') continue;
    const owner = owners.get(seed.owner);
    if (!owner) continue;
    let low = 0;
    let high = view.positions.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (view.positions[middle]! < seed.at) low = middle + 1;
      else high = middle;
    }
    if (seed.requiresDelimiter) {
      const delimiter = view.text[low + whitespace[low]!];
      if (delimiter !== ':' && delimiter !== '=') continue;
    } else if (whitespace[low] && !pendingGeneric(seed.prefix, ' ')) continue;
    const cost = seed.prefix.length + input.text.length;
    if (work + cost > MAX_PENDING_GENERIC_WORK) return publicationText('[content omitted]', true);
    work += cost;
    const shadow = publicationJoin([
      {
        ...publicationSlice(input, 0, seed.at),
        origins: Array.from({ length: seed.at }, (_, index) => (input.hidden[index] ? -1 : index)),
      },
      // The owner is an independent field; its source boundary must not be
      // joined to the preceding visible key or word in the private replay.
      publicationText(` ${seed.prefix}`),
      {
        ...publicationSlice(input, seed.at),
        origins: Array.from({ length: input.text.length - seed.at }, (_, index) =>
          input.hidden[index + seed.at] ? -1 : index + seed.at,
        ),
      },
    ]);
    // A pending owned header can span a further removal and whitespace before
    // a quoted/composite value. Keep this alternate recognition contextual to
    // that replay; ordinary complete removed values retain occupancy.
    const nextMeaningful = new Int32Array(shadow.text.length + 1);
    let nextIndex = shadow.text.length;
    for (let index = shadow.text.length - 1; index >= 0; index--) {
      if (!shadow.hidden[index] && !/\s/.test(shadow.text[index]!)) nextIndex = index;
      nextMeaningful[index] = nextIndex;
    }
    const replay = {
      ...shadow,
      sourceStarts: undefined,
      sourceEnds: undefined,
      rawContext: undefined,
      removed: shadow.removed.filter((candidate) => {
        if (candidate.id === seed.owner) return false;
        if (candidate.wholeValue) return true;
        if (candidate.start < seed.at + seed.prefix.length + 1) return true;
        if (candidate.formattingGap) return false;
        const next = nextMeaningful[candidate.end]!;
        if (next >= shadow.text.length) return true;
        const source = shadow.text.slice(next, next + 34);
        const entity = /^&[a-z#][a-z0-9]{1,31};/i.exec(source);
        const opener = entity ? markdown.utils.unescapeAll(entity[0]) : source[0]!;
        return !`"'[{`.includes(opener);
      }),
      seeds: [],
    };
    redactPublicationCredentials(replay, (value, start, end) => {
      sensitiveOrigins(value, start, end, (origin) => {
        sensitive[origin] = true;
      });
    });
    // Decode delimiter representations only in a private recognition view.
    // Preserve original origins so observations mask the original source.
    const decodedEdits = [...replay.text.matchAll(/&[a-z#][a-z0-9]{1,31};/gi)]
      .filter((match) =>
        [...markdown.utils.unescapeAll(match[0])].some((char) => `"'{}[]`.includes(char)),
      )
      .map((match) => ({
        start: match.index,
        end: match.index + match[0].length,
        value: protectedGenericReplacement(
          replay,
          match.index,
          match.index + match[0].length,
          publicationText(markdown.utils.unescapeAll(match[0])),
        ),
      }));
    if (decodedEdits.length) {
      const decoded = publicationEdits(replay, decodedEdits);
      redactPublicationCredentials(decoded, (value, start, end) => {
        sensitiveOrigins(value, start, end, (origin) => {
          sensitive[origin] = true;
        });
      });
    }
  }
  // Recognize canonical values against the same immutable input: raw masking
  // must not remove a Bearer/token prefix before a longer joined value matches.
  const canonical = {
    ...input,
    origins: Array.from({ length: input.text.length }, (_, index) => index),
  };
  const observeCanonical: SensitiveObserver = (value, start, end) => {
    sensitiveOrigins(value, start, end, (origin) => {
      sensitive[origin] = true;
    });
  };
  redactPublicationCredentials(canonical, observeCanonical);
  // A key can become overlong only after parser-owned formatting is removed.
  // Normalize it in an immutable projected shadow and carry value origins back.
  const canonicalView = credentialView(canonical, true);
  const overlong = overlongCredentialKeys(canonicalView.text);
  if (overlong.length) {
    const shadow = publicationEdits(
      canonical,
      overlong.map((span) => ({
        start: canonicalView.positions[span.start]!,
        end: canonicalView.ends[span.end - 1]!,
        value: publicationText('password'),
      })),
    );
    redactPublicationCredentials(shadow, observeCanonical);
  }
  return { ...input, sensitive, seeds: input.seeds.filter((seed) => seed.kind === 'installation') };
}

function redactSensitivePublication(input: PublicationText): PublicationText {
  const spans: RedactionSpan[] = [];
  for (let index = 0; index < input.text.length;) {
    if (!input.sensitive[index]) {
      index++;
      continue;
    }
    const start = index++;
    while (input.sensitive[index]) index++;
    spans.push({ start, end: index });
  }
  return publicationEdits(
    input,
    spans.map((span) => ({ ...span, value: publicationText(REDACTED) })),
  );
}

/** Direct canonical projection: only parser-owned hidden bytes are omitted. */
function credentialView(
  input: PublicationText,
  occupancy = false,
): {
  readonly text: string;
  readonly positions: readonly number[];
  readonly ends: readonly number[];
  readonly virtual: readonly boolean[];
} {
  const characters: string[] = [];
  const positions: number[] = [];
  const ends: number[] = [];
  const virtual: boolean[] = [];
  const owners = new Map(input.removed.map((owner) => [owner.start, owner]));
  const header = new RegExp(`(?:${COMPOSITE_ASSIGNMENT_PATTERN.source}|\\bBearer\\s+)$`, 'i');
  let lastSignificant = -1;
  let previousSignificant = -1;
  // Hidden owners do not change the projected characters. Reuse the grammar
  // result until the projection grows, including for whitespace and occupancy.
  let cachedHeaderLength = -1;
  let cachedHeader = false;
  const completeHeader = (): boolean => {
    if (cachedHeaderLength === characters.length) return cachedHeader;
    cachedHeaderLength = characters.length;
    if (lastSignificant < 0) {
      cachedHeader = false;
      return false;
    }
    const delimiter = characters[lastSignificant]!;
    let suffix: string;
    if (delimiter === ':' || delimiter === '=') {
      const keyEnd = previousSignificant + 1;
      suffix =
        characters.slice(Math.max(0, keyEnd - 2200), keyEnd).join('') +
        (keyEnd < lastSignificant ? ' ' : '') +
        delimiter;
    } else
      suffix = characters
        .slice(Math.max(0, lastSignificant + 1 - 2200), lastSignificant + 1)
        .join('');
    if (lastSignificant + 1 < characters.length) suffix += ' ';
    cachedHeader = header.test(suffix);
    return cachedHeader;
  };
  const nextVisible = new Int32Array(input.text.length + 1);
  let next = input.text.length;
  for (let index = input.text.length - 1; index >= 0; index--) {
    if (!input.hidden[index]) next = index;
    nextVisible[index] = next;
  }
  let occupied = false;
  for (let index = 0; index < input.text.length; index++) {
    const owner = owners.get(index);
    const continuation = owner ? nextVisible[owner.end]! : input.text.length;
    const opensValue =
      continuation < input.text.length && `"'[{`.includes(input.text[continuation]!);
    // Visible headers skip only recognition-empty gaps. An attributed
    // removed node can still represent a complete value in this projection.
    if (
      occupancy &&
      owner &&
      !owner.emptyFormattingGap &&
      !opensValue &&
      (occupied || completeHeader())
    ) {
      if (occupied) ends[ends.length - 1] = owner.blockBoundary ? owner.start : owner.end;
      else {
        characters.push('A');
        virtual.push(true);
        positions.push(owner.start);
        ends.push(owner.blockBoundary ? owner.start : owner.end);
        previousSignificant = lastSignificant;
        lastSignificant = characters.length - 1;
      }
      occupied = true;
    }
    if (input.hidden[index]) continue;
    occupied = false;
    characters.push(input.text[index]!);
    virtual.push(false);
    positions.push(index);
    ends.push(index + 1);
    if (!/\s/.test(input.text[index]!)) {
      previousSignificant = lastSignificant;
      lastSignificant = characters.length - 1;
    }
  }
  return { text: characters.join(''), positions, ends, virtual };
}

function sensitiveOrigins(
  input: PublicationText,
  start: number,
  end: number,
  visit: (origin: number) => void,
): void {
  const expanded = new Set<number>();
  for (let index = start; index < end; index++) {
    const origin = input.origins?.[index] ?? -1;
    if (origin >= 0) visit(origin);
    else if (origin < -1 && !expanded.has(origin)) {
      expanded.add(origin);
      for (const item of input.protectedOrigins?.get(origin) ?? []) visit(item);
    }
  }
}
function protectedGenericReplacement(
  input: PublicationText,
  start: number,
  end: number,
  replacement: PublicationText,
): PublicationText {
  if (!input.origins) return replacement;
  const footprint = new Set<number>();
  sensitiveOrigins(input, start, end, (origin) => footprint.add(origin));
  if (!footprint.size) return replacement;
  const protections = input.protectedOrigins ?? new Map<number, readonly number[]>();
  const identity = -2 - protections.size;
  protections.set(identity, [...footprint]);
  const origins = replacement.origins
    ? replacement.origins.map((origin) => (origin === -1 ? identity : origin))
    : Array<number>(replacement.text.length).fill(identity);
  return { ...replacement, protectedOrigins: protections, origins };
}

function projectedCredentialReplace(
  input: PublicationText,
  pattern: RegExp | ((text: string) => RegExp),
  replacement: (
    match: RegExpExecArray,
    retain: (prefix: string, offset: number, suffix: string) => PublicationText,
  ) => PublicationText,
  occupancy = false,
  observer?: SensitiveObserver,
  sensitiveOffset: (match: RegExpExecArray) => number = () => 0,
): PublicationText {
  const view = credentialView(input, occupancy);
  const selectedPattern = typeof pattern === 'function' ? pattern(view.text) : pattern;
  return publicationEdits(
    input,
    [...view.text.matchAll(selectedPattern)].map((match) => {
      const sensitiveStart = match.index + sensitiveOffset(match);
      if (sensitiveStart < match.index + match[0].length)
        observer?.(
          input,
          view.positions[sensitiveStart]!,
          view.ends[match.index + match[0].length - 1]!,
        );
      const retain = (prefix: string, offset: number, suffix: string): PublicationText => {
        const indices = Array.from({ length: prefix.length }, (_, index) => index).filter(
          (index) => !view.virtual[match.index + offset + index],
        );
        const positions = indices.map((index) => view.positions[match.index + offset + index]!);
        const retained = indices.map((index) => prefix[index]!).join('');
        return {
          ...publicationText(retained + suffix),
          sensitive: [
            ...positions.map((position) => input.sensitive[position] ?? false),
            ...Array<boolean>(suffix.length).fill(false),
          ],
          literal: [
            ...positions.map((position) => input.literal[position] ?? false),
            ...Array<boolean>(suffix.length).fill(false),
          ],
          origins: input.origins
            ? [
                ...positions.map((position) => input.origins![position] ?? -1),
                ...Array<number>(suffix.length).fill(-1),
              ]
            : undefined,
        };
      };
      return {
        start: view.positions[match.index]!,
        end: view.ends[match.index + match[0].length - 1]!,
        value: protectedGenericReplacement(
          input,
          view.positions[match.index]!,
          view.ends[match.index + match[0].length - 1]!,
          replacement(match, retain),
        ),
      };
    }),
  );
}

/**
 * Preserve canonical offsets through the established generic redaction stages.
 * A generated removal marker cannot introduce a false whitespace boundary inside
 * a credential. Literal code and real whitespace remain part of the direct view.
 */
function redactPublicationCredentials(
  input: PublicationText,
  observer?: SensitiveObserver,
): PublicationText {
  let value = input.origins
    ? { ...input, protectedOrigins: input.protectedOrigins ?? new Map<number, readonly number[]>() }
    : input;
  for (const [pattern, replacement] of PRE_PATTERNS) {
    value = projectedCredentialReplace(
      value,
      pattern,
      (match, retain) =>
        pattern.source.includes('Bearer')
          ? retain('Bearer', 0, ` ${REDACTED}`)
          : publicationText(replacement),
      pattern.source.includes('Bearer'),
      observer,
      (match) => (pattern.source.includes('Bearer') ? /^Bearer\s+/i.exec(match[0])![0].length : 0),
    );
  }
  const composite = credentialView(value, true);
  value = publicationEdits(
    value,
    compositeValueSpans(composite.text).map((span) => {
      observer?.(value, composite.positions[span.start]!, composite.ends[span.end - 1]!);
      return {
        start: composite.positions[span.start]!,
        end: composite.ends[span.end - 1]!,
        value: protectedGenericReplacement(
          value,
          composite.positions[span.start]!,
          composite.ends[span.end - 1]!,
          publicationText(REDACTED),
        ),
      };
    }),
  );
  // Protect quoted keys until scalar matching is complete, as in the plain-text
  // path. Otherwise a scalar match inside a quoted key can corrupt its boundary.
  const saved: PublicationText[] = [];
  for (const pattern of QUOTED_KEY_PATTERNS) {
    value = projectedCredentialReplace(
      value,
      pattern,
      (match, retain) => {
        const index = saved.length;
        saved.push(retain(`${match[1]!}${match[3]!}`, 0, ` ${REDACTED}`));
        return publicationText(`\uE000CTRQK${index}\uE001`);
      },
      true,
      observer,
      quotedValueOffset,
    );
  }
  value = projectedCredentialReplace(
    value,
    assignmentPatternFor,
    (match, retain) => retain(match[1]!, 0, `=${REDACTED}`),
    true,
    observer,
    assignmentValueOffset,
  );
  return publicationReplace(value, /\uE000CTRQK(\d+)\uE001/g, (match) => saved[Number(match[1])]!);
}

// Parse bounded input locally. Never render parser output as HTML.
const markdown = new MarkdownIt({ html: true, linkify: false, typographer: false, maxNesting: 20 });
// Retain the parser's escape/entity provenance before its normal text coalescing.
// Decoded punctuation must not acquire fresh image or reference ownership.
markdown.core.ruler.disable('text_join');
const publicationParser = mappedPublicationParser(markdown);

// Used only for parser-confirmed HTML blocks, never for literal code contents.
function removeBlockHtml(raw: PublicationText): PublicationText {
  const input = raw.text;
  const output: PublicationText[] = [];
  let cursor = 0;
  while (cursor < input.length) {
    const start = input.indexOf('<', cursor);
    if (start < 0) {
      output.push(publicationSlice(raw, cursor));
      return publicationJoin(output);
    }
    output.push(publicationSlice(raw, cursor, start));
    if (input.startsWith('<!--', start)) {
      const end = input.indexOf('-->', start + 2);
      cursor = end < 0 ? input.length : end + 3;
      output.push(removedPublication('[html removed]', publicationSlice(raw, start, cursor)));
      continue;
    }
    const terminator = input.startsWith('<![CDATA[', start)
      ? ']]>'
      : input.startsWith('<?', start)
        ? '?>'
        : /^<![A-Za-z]/.test(input.slice(start, start + 3))
          ? '>'
          : '';
    if (terminator) {
      const end = input.indexOf(terminator, start + 2);
      cursor = end < 0 ? input.length : end + terminator.length;
      output.push(removedPublication('[html removed]', publicationSlice(raw, start, cursor)));
      continue;
    }
    if (!/^<\/?[A-Za-z]/.test(input.slice(start, start + 3))) {
      output.push(publicationSlice(raw, start, start + 1));
      cursor = start + 1;
      continue;
    }
    let quote = '';
    let quotedDelimiter = -1;
    let previous = '';
    let end = start + 1;
    for (; end < input.length; end++) {
      const c = input.charAt(end);
      if (quote) {
        if (c === quote) {
          quote = '';
          quotedDelimiter = -1;
        } else if (c === '>' && quotedDelimiter < 0) quotedDelimiter = end;
      } else if ((c === '"' || c === "'") && previous === '=') quote = c;
      else if (c === '>') break;
      if (!/\s/.test(c)) previous = c;
    }
    if (end === input.length) {
      cursor = quotedDelimiter < 0 ? input.length : quotedDelimiter + 1;
      output.push(removedPublication('[html removed]', publicationSlice(raw, start, cursor)));
      continue;
    }
    cursor = end + 1;
    output.push(removedPublication('[html removed]', publicationSlice(raw, start, cursor)));
  }
  return publicationJoin(output);
}

// Inspect prose without formatting delimiters, but keep their original positions
// so removal can span emphasis while unrelated text retains its formatting.
function removeInlineUnfinished(
  plain: string,
  raw: PublicationText,
  positions: number[],
): PublicationText {
  const opener = /<(?:[a-z][\w:-]*|\?[a-z][\w:-]*|![a-z][\w:-]*|!\[CDATA\[)/gi;
  const output: PublicationText[] = [];
  let consumed = 0;
  let match: RegExpExecArray | null;
  while ((match = opener.exec(plain))) {
    const start = match.index;
    let end = opener.lastIndex;
    let recognized = false;
    if (/^<!\[CDATA\[$/i.test(match[0])) {
      end = plain.length;
      recognized = true;
    } else if (/^<![a-z]/i.test(match[0])) {
      const declaration = /^\s+[a-z][\w:-]*\s+(?:SYSTEM|PUBLIC)\s+["']/i.exec(plain.slice(end));
      if (declaration) {
        const quote = declaration[0].at(-1)!;
        const close = plain.indexOf(quote, end + declaration[0].length);
        end = close < 0 ? plain.length : close + 1;
        recognized = true;
      }
    } else {
      while (end < plain.length) {
        const attribute = /^\s+[a-z_:][\w:.-]*\s*=\s*/i.exec(plain.slice(end));
        if (!attribute) break;
        recognized = true;
        end += attribute[0].length;
        const quote = plain.charAt(end);
        if (quote === '"' || quote === "'") {
          const close = plain.indexOf(quote, end + 1);
          end = close < 0 ? plain.length : close + 1;
        } else {
          while (end < plain.length && !/\s/.test(plain.charAt(end))) end++;
        }
      }
    }
    if (!recognized) continue;
    const rawStart = positions[start]!;
    const rawEnd = end < plain.length ? positions[end]! : raw.text.length;
    output.push(
      publicationSlice(raw, consumed, rawStart),
      removedPublication('[html removed]', publicationSlice(raw, rawStart, rawEnd)),
    );
    consumed = rawEnd;
    opener.lastIndex = end;
  }
  output.push(publicationSlice(raw, consumed));
  return publicationJoin(output);
}

// Plain text bypasses the parser, preserving long Unicode while bounding parser work.
// Complex oversized markup is explicitly omitted rather than parsed without a bound.
function removeMarkup(raw: PublicationText): PublicationText {
  const input = raw.text;
  const sensitivity = raw.sensitive;
  if (!/[<[\]`*_!#~>\\&]/.test(input)) return raw;
  const oversized = input.length > 4096;
  const bounded = oversized ? sliceCodeUnits(input, 4096) : input;
  const parsed = publicationParser.parse(
    bounded,
    Array.from({ length: bounded.length }, (_, index) => ({
      sensitive: sensitivity[index]!,
      start: raw.sourceStarts?.[index] ?? -1,
      end: raw.sourceEnds?.[index] ?? -1,
    })),
  );
  const tokens = parsed.tokens;
  // Follow the pinned renderer's image-alt token semantics without recursively
  // traversing the JavaScript stack. All images in a unit share this budget.
  let altWork = 0;
  const imageAlt = (
    children: NonNullable<(typeof tokens)[number]['children']>,
  ): { text: string; fields: string[] } | undefined => {
    const fields: string[] = [];
    const stack: { tokens: typeof children; index: number }[] = [{ tokens: children, index: 0 }];
    const chunks: string[] = [];
    while (stack.length) {
      const frame = stack[stack.length - 1]!;
      if (frame.index === frame.tokens.length) {
        stack.pop();
        continue;
      }
      const child = frame.tokens[frame.index++]!;
      if (++altWork > 32768) return undefined;
      if (child.type === 'image' || child.type === 'link_open') {
        for (const field of parsed.payloads(child)) {
          altWork += field.length;
          if (altWork > 32768) return undefined;
          fields.push(field);
        }
      }
      if (child.type === 'html_inline' || child.type === 'html_block') {
        for (const field of htmlPayloads(child.content)) {
          altWork += field.length;
          if (altWork > 32768) return undefined;
          fields.push(field);
        }
      }
      if (child.type === 'image') {
        if (!child.children) return undefined;
        stack.push({ tokens: child.children, index: 0 });
      } else if (
        ['text', 'text_special', 'code_inline', 'html_inline', 'html_block'].includes(child.type)
      ) {
        altWork += child.content.length;
        if (altWork > 32768) return undefined;
        chunks.push(child.content);
      } else if (child.type === 'softbreak' || child.type === 'hardbreak') chunks.push('\n');
    }
    return { text: chunks.join(''), fields };
  };
  const tokenText = (
    token: (typeof tokens)[number],
    hidden = false,
    literal = false,
    rendered = token.content,
  ): PublicationText => {
    const bits = parsed.sensitivity(token);
    return bits?.length === rendered.length
      ? {
          ...publicationText(rendered, hidden, literal),
          sensitive: bits.map((unit) => unit.sensitive),
          sourceStarts: bits.map((unit) => unit.start),
          sourceEnds: bits.map((unit) => unit.end),
          rawContext: raw.rawContext,
        }
      : publicationText('[content omitted]', true);
  };
  const output: PublicationText[] = [];
  // markdown-it silently drops blocks beyond maxNesting; signal that loss.
  if (
    tokens.some(
      (token) =>
        (token.type === 'blockquote_open' || token.type === 'list_item_open') && token.level >= 19,
    )
  ) {
    output.push(publicationText('[content omitted]', true), publicationText('\n'));
  }
  const lists: Array<number | null> = [];
  const linkMarkers: PublicationText[] = [];
  for (const block of tokens) {
    if (block.type === 'reference_definition') {
      const reference = parsed.reference(block);
      if (reference)
        output.push(
          removedPublication('\n', '', reference.payloads, reference.sources, raw.rawContext, true),
        );
    } else if (block.type === 'html_block') {
      const bits = parsed.sensitivity(block);
      output.push(
        bits?.length === block.content.length
          ? removeBlockHtml(tokenText(block))
          : publicationText('[content omitted]', true),
      );
    } else if (block.type === 'inline' && block.children) {
      for (let i = 0; i < block.children.length; i++) {
        const token = block.children[i]!;
        if (token.type === 'link_open') {
          const removed = removedPublication(
            ' [link removed]',
            (token.attrGet('href') ?? '') + ' ' + (token.attrGet('title') ?? ''),
            [
              ...parsed.payloads(token),
              String(token.attrGet('href') ?? ''),
              String(token.attrGet('title') ?? ''),
            ],
            parsed.ownedSources(token),
            raw.rawContext,
          );
          // Destination precedes retained label semantically; its marker follows it.
          output.push({
            ...publicationText(''),
            seeds: removed.seeds.map((seed) => ({ ...seed, at: 0 })),
          });
          linkMarkers.push({ ...removed, seeds: [] });
          continue;
        }
        if (token.type === 'link_close') {
          output.push(linkMarkers.pop() ?? publicationText(' [link removed]', true));
          continue;
        }
        if (token.type === 'image') {
          const alt = token.children ? imageAlt(token.children) : undefined;
          if (alt === undefined) return publicationText('[content omitted]', true);
          output.push(
            removedPublication(
              '[image removed]',
              token.content + ' ' + token.attrs?.map((attribute) => String(attribute[1])).join(' '),
              [
                // Parsed alt children remove only parser-owned formatting;
                // code and literal punctuation remain in their content.
                alt.text,
                ...alt.fields,
                token.content,
                ...parsed.payloads(token),
                ...(token.attrs?.map((attribute) => String(attribute[1])) ?? []),
              ],
              parsed.ownedSources(token),
              raw.rawContext,
            ),
          );
        } else if (token.type === 'html_inline') {
          if (
            /^<(?:void|string|number|boolean|unknown|never|any)>$/.test(token.content) &&
            /\bPromise$/.test(output.at(-1)?.text ?? '')
          )
            output.push(tokenText(token));
          else output.push(removedPublication('[html removed]', tokenText(token)));
        } else if (token.type === 'text' || token.type === 'text_special') {
          if (!token.content) continue;
          if (parsed.sensitivity(token)?.length !== token.content.length) {
            output.push(publicationText('[content omitted]', true));
            continue;
          }
          const proseParts: PublicationText[] = [];
          let proseLength = 0;
          let plain = '';
          const positions: number[] = [];
          const appendText = (
            value: string,
            literal = false,
            sensitivity: readonly boolean[] = Array<boolean>(value.length).fill(false),
            source?: PublicationText,
          ): void => {
            for (let j = 0; j < value.length; j++) positions.push(proseLength + j);
            proseParts.push({
              ...publicationText(value, false, literal),
              sensitive: sensitivity,
              sourceStarts: source?.sourceStarts,
              sourceEnds: source?.sourceEnds,
              rawContext: source?.rawContext,
            });
            proseLength += value.length;
            // Escapes/entities stay visible, but their decoded bytes cannot
            // become tag openers, attribute delimiters or quote boundaries.
            plain += literal ? '\uFFFD'.repeat(value.length) : value;
          };
          // markdown-it also emits unchanged non-escapes such as \\h as
          // text_special. Only actual decoding grants literal provenance.
          appendText(
            token.content,
            token.type === 'text_special' && token.content !== token.markup,
            tokenText(token).sensitive,
            tokenText(token),
          );
          while (i + 1 < block.children.length) {
            const next = block.children[i + 1]!;
            if (next.type === 'text' || next.type === 'text_special') {
              if (parsed.sensitivity(next)?.length !== next.content.length) break;
              appendText(
                next.content,
                next.type === 'text_special' && next.content !== next.markup,
                tokenText(next).sensitive,
                tokenText(next),
              );
            } else if (next.type === 'softbreak' || next.type === 'hardbreak') {
              const line = tokenText(next, false, false, '\n');
              appendText(line.text, false, line.sensitive, line);
            } else if (/^(?:em|strong|s)_(?:open|close)$/.test(next.type)) {
              const formatting = tokenText(next, true, false, next.markup);
              proseParts.push(formatting);
              proseLength += formatting.text.length;
            } else break;
            i++;
          }
          const prose = removeInlineUnfinished(plain, publicationJoin(proseParts), positions);
          output.push(
            publicationSyntaxReplace(
              prose,
              /(!?)\[([^\]\n]*)\]\(\s*(?:[a-z][a-z0-9+.-]{0,63}:|\/\/)[^\n)]*(?:\)|$)/gi,
              (match) => {
                if (match[1])
                  return removedPublication(
                    '[image removed]',
                    publicationSlice(prose, match.index, match.index + match[0].length),
                  );
                const start = match.index + 1;
                const removed = removedPublication(
                  ' [link removed]',
                  publicationSlice(prose, start + match[2]!.length, match.index + match[0].length),
                );
                return publicationJoin([
                  {
                    ...publicationText(''),
                    seeds: removed.seeds.map((seed) => ({ ...seed, at: 0 })),
                  },
                  publicationSlice(prose, start, start + match[2]!.length),
                  { ...removed, seeds: [] },
                ]);
              },
            ),
          );
        } else if (token.type === 'code_inline') output.push(tokenText(token, false, true));
        else if (token.type === 'softbreak' || token.type === 'hardbreak')
          output.push(tokenText(token, false, false, '\n'));
        else if (token.markup) output.push(tokenText(token, true, false, token.markup));
      }
      output.push(publicationText('\n'));
    } else if (block.type === 'fence' || block.type === 'code_block')
      output.push(tokenText(block, false, true), publicationText('\n'));
    else if (block.type === 'ordered_list_open') lists.push(Number(block.attrGet('start') ?? '1'));
    else if (block.type === 'bullet_list_open') lists.push(null);
    else if (block.type === 'ordered_list_close' || block.type === 'bullet_list_close') lists.pop();
    else if (block.type === 'list_item_open') {
      const index = lists.length - 1;
      const number = lists[index];
      if (number === null || number === undefined) output.push(publicationText('- '));
      else {
        output.push(publicationText(`${number}. `));
        lists[index] = number + 1;
      }
    }
  }
  const result = publicationJoin(output);
  let end = result.text.length;
  let owner = result.removed.length - 1;
  while (
    end &&
    result.text[end - 1] === '\n' &&
    result.removed[owner]?.blockBoundary &&
    result.removed[owner]!.start === end - 1
  ) {
    end--;
    owner--;
  }
  if (end && result.text[end - 1] === '\n') end--;
  return end === result.text.length ? result : publicationSlice(result, 0, end);
}

/** Shared canonical order: remove complete private markers before controls. */
function privateTextRemovalSpans(text: string): RedactionSpan[] {
  // ASCII units are retained (controls become spaces later); private markers
  // require non-ASCII delimiters.
  if (!/[^\p{ASCII}]/u.test(text)) return [];
  const markers = [...text.matchAll(/\uE000CTRQK\d*\uE001/g)].map((match) => ({
    start: match.index,
    end: match.index + match[0].length,
  }));
  const spans: RedactionSpan[] = [...markers];
  let marker = 0;
  let position = 0;
  for (const character of text) {
    while (markers[marker] && markers[marker]!.end <= position) marker++;
    const inMarker = markers[marker] && markers[marker]!.start <= position;
    if (!inMarker && !stripControlCharacters(character))
      spans.push({ start: position, end: position + character.length });
    position += character.length;
  }
  return spans.sort((left, right) => left.start - right.start);
}

/** Global private-marker/control policy; this does not infer syntax ownership. */
function removePrivatePublicationText(input: PublicationText): PublicationText {
  return publicationEdits(
    input,
    privateTextRemovalSpans(input.text).map((span) => ({ ...span, value: publicationText('') })),
  );
}

/** Apply the publication cleanup once, preserving the provenance of generated markers. */
function cleanPublication(input: PublicationText): PublicationText {
  let value = input;
  // Preserve the established conservative malformed-link cleanup: a URL-like
  // reference declaration with extra prose is not a valid CommonMark definition,
  // but must not let a credential suffix escape an explicit reference image.
  // This rule applies only to parser-confirmed prose, never code or an unresolved
  // shortcut without a corresponding URL declaration.
  const references = new Set<string>();
  const referenceInput = value;
  const proseOwned = (start: number, end: number): boolean =>
    !referenceInput.literal.slice(start, end).some(Boolean);
  for (const match of value.text.matchAll(
    /^ {0,3}\[([^\]\n]{1,999})\]:[ \t]+(?:[a-z][a-z0-9+.-]{0,63}:\/\/|www\.)[^\n]*/gim,
  )) {
    if (proseOwned(match.index, match.index + match[0].length)) {
      references.add(match[1]!.trim().replace(/\s+/g, ' ').toLowerCase());
    }
  }
  if (references.size) {
    value = publicationReplace(value, /!\[([^\]\n]{0,999})\]\[([^\]\n]{1,999})\]/g, (match) => {
      const key = match[2]!.trim().replace(/\s+/g, ' ').toLowerCase();
      return proseOwned(match.index, match.index + match[0].length) && references.has(key)
        ? removedPublication(
            '[image removed]',
            publicationSlice(referenceInput, match.index, match.index + match[0].length),
          )
        : publicationSlice(referenceInput, match.index, match.index + match[0].length);
    });
  }
  const hrefInput = value;
  value = publicationSyntaxReplace(value, /\\href\s*\{([^{}\n]*)\}\s*\{([^{}\n]*)\}/gi, (match) => {
    const start = match.index + match[0].length - match[2]!.length - 1;
    // The syntax view masks decoded literal bytes only to decide ownership.
    // Recognition must use original target bytes and surviving metadata.
    const targetStart = match.index + match[0].indexOf('{') + 1;
    const removed = removedPublication(
      ' [link removed]',
      publicationSlice(hrefInput, targetStart, targetStart + match[1]!.length),
    );
    return publicationJoin([
      { ...publicationText(''), seeds: removed.seeds.map((seed) => ({ ...seed, at: 0 })) },
      publicationSlice(hrefInput, start, start + match[2]!.length),
      { ...removed, seeds: [] },
    ]);
  });
  // Resolve ownership before deleting decoded private text: deletion must not
  // join nonadjacent source into a fresh href or reference-image introducer.
  value = removePrivatePublicationText(value);
  // URL/email removal is a global text privacy policy, including literal code;
  // unlike the syntax cleanups above, it does not assert a parsed link exists.
  for (const [index, pattern] of GLOBAL_URL_PATTERNS.entries()) {
    // The scheme pattern requires this delimiter in the canonical text it consumes.
    if (index === 0 && !value.text.includes('://')) continue;
    const source = value;
    value = publicationReplace(value, pattern, (match) =>
      removedPublication(
        '[link removed]',
        publicationSlice(source, match.index, match.index + match[0].length),
        [],
      ),
    );
  }
  if (value.text.includes('@')) {
    const emailInput = value;
    value = publicationReplace(
      value,
      /[A-Z0-9._%+-]{1,256}@[_A-Z0-9.-]{1,253}\.[A-Z0-9_-]+/gi,
      (match) => {
        const domain = match[0].slice(match[0].lastIndexOf('@') + 1, match[0].lastIndexOf('.'));
        return /[a-z_-]/i.test(domain)
          ? removedPublication(
              '[link removed]',
              publicationSlice(emailInput, match.index, match.index + match[0].length),
              [],
            )
          : publicationSlice(emailInput, match.index, match.index + match[0].length);
      },
    );
  }
  return value;
}

/**
 * Sanitize model- or tool-derived text before it is interpolated into a customer-facing
 * review comment or check output.
 *
 * The sanitizer redacts common credential shapes, removes links, images and raw HTML,
 * neutralizes mentions, escapes remaining Markdown, and bounds the result. No link
 * allowlist exists; parsing and truncation are deliberately conservative.
 * Do not call it twice; escaped text is not idempotent.
 */
export function sanitizePublishedText(
  input: string,
  options: SanitizePublishedTextOptions = {},
): string {
  if (typeof input !== 'string') {
    throw new TypeError('published text must be a string');
  }
  const maxLength = options.maxLength ?? DEFAULT_PUBLISHED_TEXT_LIMIT;
  if (!Number.isInteger(maxLength) || maxLength < 1 || maxLength > MAX_PUBLISHED_TEXT_LIMIT) {
    throw new RangeError(`maxLength must be an integer between 1 and ${MAX_PUBLISHED_TEXT_LIMIT}`);
  }

  const rawLimit = Math.min(Math.max(maxLength * 4, 1000), 200_000);
  let text = sliceCodeUnits(input, rawLimit * 2).replace(/\uE000CTRQK\d*\uE001/g, '');
  text = stripControlCharacters(text.replace(/\r\n?/g, '\n'));
  const beforeTruncate = text;
  text = truncate(text, rawLimit);
  const inputWasTruncated = input.length > rawLimit * 2 || text !== beforeTruncate;

  let omitted = false;
  // Without syntax, representation escapes, installation-prefix underscores or
  // URL/email delimiters, canonicalization cannot reveal an installation token.
  // Keep ordinary large scalar credential fields on their existing bounded path.
  const simpleSyntax = !/[<[\]`*_!#~>\\&/@]/.test(text) && !/www\./i.test(text);
  // A colon alone does not create ownership. Keep colon-bearing prose on the
  // plain path only when no URL or credential grammar could need projections.
  const simpleColon =
    !text.includes(':') ||
    (!/(?:mailto|xmpp|ftp|data|javascript):/i.test(text) &&
      !CREDENTIAL_KEY_PRESENT.test(text) &&
      !/\b(?:Bearer\b|gh[pour]_|github_pat_|AKIA|xox[baprs]-|BEGIN\b)/i.test(text));
  const rawOverlong = overlongCredentialKeys(text);
  if (simpleSyntax && simpleColon && rawOverlong.length === 0) {
    text = redactCredentials(text);
  } else if (
    simpleSyntax &&
    rawOverlong.length > 0 &&
    !/(?:mailto|xmpp|ftp|data|javascript):/i.test(text)
  ) {
    // No parser-owned syntax can change the plain text's meaning. Collect all
    // sensitivity before editing, including the private overlong-key view,
    // without running the source-map and ownership projection pipeline.
    const { sensitive } = rawGenericSensitivity(text, rawOverlong);
    const chunks: string[] = [];
    let cursor = 0;
    for (let index = 0; index < text.length;) {
      if (!sensitive[index]) {
        index++;
        continue;
      }
      chunks.push(text.slice(cursor, index), REDACTED);
      while (sensitive[index]) index++;
      cursor = index;
    }
    chunks.push(text.slice(cursor));
    text = redactCredentials(chunks.join(''));
  } else {
    // Preserve the anchor and syntax until the actual publication parser decides
    // ownership. Generic/Bearer redaction must not destroy a partial anchor first.
    const rawSensitivity = rawGenericSensitivity(text, rawOverlong);
    const compacted = compactInstallationRuns(
      text,
      rawSensitivity.sensitive,
      rawSensitivity.context,
    );
    omitted = compacted.text.length > 4096 && /[<[\]`*_!#~>\\&]/.test(compacted.text);
    const publication = cleanPublication(removeMarkup(compacted.publication));
    // Collect generic sensitivity while parser-owned headers still exist.
    // Installation edits can consume those owners and their following value.
    let redacted = redactInstallationTokens(
      redactOwnedGeneric(publication),
      inputWasTruncated || omitted,
      compacted.atoms,
    );
    // These letters were absent from input, its decoded representation and every
    // generated marker. A compacted body must never become publishable merely
    // because a parser transformation removed its original anchor.
    if (compacted.atoms.length) {
      redacted = publicationReplace(redacted, new RegExp(compacted.atoms.join('|'), 'gi'), () =>
        publicationText(REDACTED),
      );
    }
    // Recheck the edited publication without losing the earlier observations.
    text = redactSensitivePublication(
      redactPublicationCredentials(redactOwnedGeneric(redacted, true)),
    ).text;
  }
  text = text.replace(
    /\b[0-9a-f]{7,40}\b/gi,
    (value) => `${value.slice(0, 6)}\u200B${value.slice(6)}`,
  );
  text = text.replace(/#(?=\d)/g, '#\u200B').replace(/\bGH-(?=\d)/gi, 'GH-\u200B');
  text = text.replace(/@(?=[A-Za-z0-9_.-])/g, '@\u200B');
  // Fullwidth dollar remains readable but cannot form GitHub math delimiters.
  text = escapeHtml(text.replace(/\$/g, '＄'));

  text = text.replace(/([\\`*_{}[\]()#!|~])/g, '\\$1');
  text = text.replace(/^([ \t]*)([-+])/gm, '$1\\$2');
  text = text.replace(/^([ \t]*\d+)\./gm, '$1\\.');

  if (options.singleLine === true) {
    text = text.replace(/\n+/g, ' ');
  }

  if (omitted) {
    const marker = ' [content omitted]';
    if (maxLength <= marker.length) return truncate(marker, maxLength);
    return truncate(text, maxLength - marker.length) + marker;
  }
  return truncate(text, maxLength);
}
