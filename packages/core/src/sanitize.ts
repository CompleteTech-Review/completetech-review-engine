import MarkdownIt from 'markdown-it';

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

const CREDENTIAL_KEY_SOURCE =
  'password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url';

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
    spans.push({ start: valueStart, end: valueEnd });
    pattern.lastIndex = valueEnd;
  }
  return spans;
}

function redactCompositeValues(text: string): string {
  let result = '';
  let cursor = 0;
  for (const span of compositeValueSpans(text)) {
    result += text.slice(cursor, span.start) + REDACTED;
    cursor = span.end;
  }
  return result + text.slice(cursor);
}

const QUOTED_KEY_PATTERNS: readonly RegExp[] = [
  /("([^"\r\n]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^"\r\n]{0,500})"[^"\r\n:=]{0,500}\s*)([:=])\s*(?:"(?:[^"\\]|\\.)*"[^,\s}]*|'(?:[^'\\]|\\.)*'[^,\s}]*|[^,\s}]+)/gi,
  /('([^'\r\n]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^'\r\n]{0,500})'[^'\r\n:=]{0,500}\s*)([:=])\s*(?:"(?:[^"\\]|\\.)*"[^,\s}]*|'(?:[^'\\]|\\.)*'[^,\s}]*|[^,\s}]+)/gi,
];

interface QuotedKeyRedaction {
  readonly text: string;
  readonly restore: (value: string) => string;
}

function redactQuotedKeyAssignments(text: string): QuotedKeyRedaction {
  const saved: string[] = [];
  const replacer = (_match: string, prefix: string, _key: string, delimiter: string): string => {
    const index = saved.length;
    saved.push(`${prefix}${delimiter} [REDACTED]`);
    return `\uE000CTRQK${index}\uE001`;
  };

  let result = text;
  for (const pattern of QUOTED_KEY_PATTERNS) result = result.replace(pattern, replacer);

  return {
    text: result,
    restore: (value) =>
      value.replace(
        /\uE000CTRQK(\d+)\uE001/g,
        (_match, index: string) => saved[Number(index)] ?? _match,
      ),
  };
}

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
}

/** Canonical publication bytes and syntax the actual parser removes from visible text. */
interface PublicationText {
  readonly text: string;
  readonly hidden: readonly boolean[];
  readonly literal: readonly boolean[];
}

function publicationText(text: string, hidden = false, literal = false): PublicationText {
  return {
    text,
    hidden: Array<boolean>(text.length).fill(hidden),
    literal: Array<boolean>(text.length).fill(literal),
  };
}

function publicationSlice(
  value: PublicationText,
  start: number,
  end = value.text.length,
): PublicationText {
  return {
    text: value.text.slice(start, end),
    hidden: value.hidden.slice(start, end),
    literal: value.literal.slice(start, end),
  };
}

function publicationJoin(values: readonly PublicationText[]): PublicationText {
  return {
    text: values.map((value) => value.text).join(''),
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
  let cursor = 0;
  for (const edit of edits) {
    if (edit.start < cursor) continue;
    output.push(publicationSlice(input, cursor, edit.start), edit.value);
    cursor = edit.end;
  }
  output.push(publicationSlice(input, cursor));
  return publicationJoin(output);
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
): {
  readonly text: string;
  readonly starts: readonly number[];
  readonly ends: readonly number[];
} {
  const visible: string[] = [];
  const original: number[] = [];
  for (let index = 0; index < input.text.length; index++) {
    // A conservative representation view also detects visibly spelled-out
    // emphasis/code delimiters; it never assigns ownership to HTML or links.
    if (omitRepresentation && !input.literal[index] && /[*`~]/.test(input.text[index]!)) continue;
    if (!omitHidden || !input.hidden[index]) {
      visible.push(input.text[index]!);
      original.push(index);
    }
  }
  const text = visible.join('');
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
    append(
      match.index,
      match.index + match[0].length,
      stripControlCharacters(markdown.utils.unescapeAll(match[0])),
    );
    cursor = match.index + match[0].length;
  }
  for (; cursor < text.length; cursor++) append(cursor, cursor + 1, text[cursor]!);
  return { text: chunks.join(''), starts, ends };
}

/**
 * Compact credential bodies without destroying their prefix or Markdown syntax.
 * Each replacement is a distinct single alphanumeric absent from the original
 * input. This preserves word flanking and reference-label equality. If no safe
 * character remains, the normal parser bound applies rather than inventing one.
 */
function compactInstallationRuns(input: string): {
  readonly text: string;
  readonly atoms: readonly string[];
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
  const atoms = new Map<string, string>();
  const edits: { start: number; end: number; value: PublicationText }[] = [];
  for (const candidate of view.text.matchAll(/ghs_[A-Za-z0-9._-]{20,}/gi)) {
    const bodyStart = candidate.index + 4;
    const body = candidate[0].slice(4);
    for (const run of body.matchAll(/[A-Za-z0-9]+/g)) {
      const key = run[0].toUpperCase();
      let atom = atoms.get(key);
      if (atom === undefined) {
        atom = available.shift();
        if (atom === undefined) continue;
        atoms.set(key, atom);
      }
      const start = bodyStart + run.index;
      edits.push({
        start: view.starts[start]!,
        end: view.ends[start + run[0].length - 1]!,
        value: publicationText(atom),
      });
    }
  }
  return { text: publicationEdits(publicationText(input), edits).text, atoms: [...atoms.values()] };
}

/** Match all immutable canonical views before replacing any credential prefix. */
function redactInstallationTokens(
  input: PublicationText,
  includeFragments: boolean,
  compactedAtoms: readonly string[],
): PublicationText {
  const spans: RedactionSpan[] = [];
  for (const [omitHidden, omitRepresentation] of [
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ] as const) {
    const view = installationView(input, omitHidden, omitRepresentation);
    const pattern = /ghs_[A-Za-z0-9._-]*/gi;
    for (const match of view.text.matchAll(pattern)) {
      const body = match[0].slice(4);
      const compacted = compactedAtoms.some((atom) => body.toUpperCase().includes(atom));
      if (body.length < 20 && !includeFragments && !compacted) continue;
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
  return publicationEdits(
    input,
    merged.map((span) => ({ ...span, value: publicationText(REDACTED) })),
  );
}

function redactCredentials(input: string): string {
  let text = input;
  for (const [pattern, replacement] of PRE_PATTERNS) text = text.replace(pattern, replacement);
  text = redactCompositeValues(text);
  const quoted = redactQuotedKeyAssignments(text);
  return quoted.restore(quoted.text.replace(ASSIGNMENT_PATTERN[0], ASSIGNMENT_PATTERN[1]));
}

/** Direct canonical projection: only parser-owned hidden bytes are omitted. */
function credentialView(input: PublicationText): {
  readonly text: string;
  readonly positions: readonly number[];
} {
  const characters: string[] = [];
  const positions: number[] = [];
  for (let index = 0; index < input.text.length; index++) {
    if (input.hidden[index]) continue;
    characters.push(input.text[index]!);
    positions.push(index);
  }
  return { text: characters.join(''), positions };
}

function projectedCredentialReplace(
  input: PublicationText,
  pattern: RegExp,
  replacement: (match: RegExpExecArray) => PublicationText,
): PublicationText {
  const view = credentialView(input);
  return publicationEdits(
    input,
    [...view.text.matchAll(pattern)].map((match) => ({
      start: view.positions[match.index]!,
      end: view.positions[match.index + match[0].length - 1]! + 1,
      value: replacement(match),
    })),
  );
}

/**
 * Preserve canonical offsets through the established generic redaction stages.
 * A generated removal marker cannot introduce a false whitespace boundary inside
 * a credential. Literal code and real whitespace remain part of the direct view.
 */
function redactPublicationCredentials(input: PublicationText): PublicationText {
  let value = input;
  for (const [pattern, replacement] of PRE_PATTERNS) {
    value = projectedCredentialReplace(value, pattern, () => publicationText(replacement));
  }
  const composite = credentialView(value);
  value = publicationEdits(
    value,
    compositeValueSpans(composite.text).map((span) => ({
      start: composite.positions[span.start]!,
      end: composite.positions[span.end - 1]! + 1,
      value: publicationText(REDACTED),
    })),
  );
  // Protect quoted keys until scalar matching is complete, as in the plain-text
  // path. Otherwise a scalar match inside a quoted key can corrupt its boundary.
  const saved: PublicationText[] = [];
  for (const pattern of QUOTED_KEY_PATTERNS) {
    value = projectedCredentialReplace(value, pattern, (match) => {
      const index = saved.length;
      saved.push(publicationText(`${match[1]!}${match[3]!} ${REDACTED}`));
      return publicationText(`\uE000CTRQK${index}\uE001`);
    });
  }
  value = projectedCredentialReplace(value, ASSIGNMENT_PATTERN[0], (match) =>
    publicationText(`${match[1]!}=${REDACTED}`),
  );
  return publicationReplace(value, /\uE000CTRQK(\d+)\uE001/g, (match) => saved[Number(match[1])]!);
}

// Parse bounded input locally. Never render parser output as HTML.
const markdown = new MarkdownIt({ html: true, linkify: false, typographer: false, maxNesting: 20 });
// Retain the parser's escape/entity provenance before its normal text coalescing.
// Decoded punctuation must not acquire fresh image or reference ownership.
markdown.core.ruler.disable('text_join');

// Used only for parser-confirmed HTML blocks, never for literal code contents.
function removeBlockHtml(input: string): PublicationText {
  const output: PublicationText[] = [];
  let cursor = 0;
  while (cursor < input.length) {
    const start = input.indexOf('<', cursor);
    if (start < 0) {
      output.push(publicationText(input.slice(cursor)));
      return publicationJoin(output);
    }
    output.push(publicationText(input.slice(cursor, start)));
    if (input.startsWith('<!--', start)) {
      const end = input.indexOf('-->', start + 2);
      output.push(publicationText('[html removed]', true));
      cursor = end < 0 ? input.length : end + 3;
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
      output.push(publicationText('[html removed]', true));
      cursor = end < 0 ? input.length : end + terminator.length;
      continue;
    }
    if (!/^<\/?[A-Za-z]/.test(input.slice(start, start + 3))) {
      output.push(publicationText('<'));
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
      output.push(publicationText('[html removed]', true));
      cursor = quotedDelimiter < 0 ? input.length : quotedDelimiter + 1;
      continue;
    }
    output.push(publicationText('[html removed]', true));
    cursor = end + 1;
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
    output.push(publicationSlice(raw, consumed, rawStart), publicationText('[html removed]', true));
    consumed = rawEnd;
    opener.lastIndex = end;
  }
  output.push(publicationSlice(raw, consumed));
  return publicationJoin(output);
}

// Plain text bypasses the parser, preserving long Unicode while bounding parser work.
// Complex oversized markup is explicitly omitted rather than parsed without a bound.
function removeMarkup(input: string): PublicationText {
  if (!/[<[\]`*_!#~>\\&]/.test(input)) return publicationText(input);
  const oversized = input.length > 4096;
  const bounded = oversized ? sliceCodeUnits(input, 4096) : input;
  const tokens = markdown.parse(bounded, {});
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
  for (const block of tokens) {
    if (block.type === 'html_block') {
      output.push(removeBlockHtml(block.content));
    } else if (block.type === 'inline' && block.children) {
      for (let i = 0; i < block.children.length; i++) {
        const token = block.children[i]!;
        if (token.type === 'link_open') continue;
        if (token.type === 'link_close') {
          output.push(publicationText(' [link removed]', true));
          continue;
        }
        if (token.type === 'image') output.push(publicationText('[image removed]', true));
        else if (token.type === 'html_inline') {
          if (
            /^<(?:void|string|number|boolean|unknown|never|any)>$/.test(token.content) &&
            /\bPromise$/.test(output.at(-1)?.text ?? '')
          )
            output.push(publicationText(token.content));
          else output.push(publicationText('[html removed]', true));
        } else if (token.type === 'text' || token.type === 'text_special') {
          const proseParts: PublicationText[] = [];
          let proseLength = 0;
          let plain = '';
          const positions: number[] = [];
          const appendText = (value: string, literal = false): void => {
            for (let j = 0; j < value.length; j++) positions.push(proseLength + j);
            proseParts.push(publicationText(value, false, literal));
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
          );
          while (i + 1 < block.children.length) {
            const next = block.children[i + 1]!;
            if (next.type === 'text' || next.type === 'text_special') {
              appendText(
                next.content,
                next.type === 'text_special' && next.content !== next.markup,
              );
            } else if (next.type === 'softbreak' || next.type === 'hardbreak') appendText('\n');
            else if (/^(?:em|strong|s)_(?:open|close)$/.test(next.type)) {
              proseParts.push(publicationText(next.markup, true));
              proseLength += next.markup.length;
            } else break;
            i++;
          }
          const prose = removeInlineUnfinished(plain, publicationJoin(proseParts), positions);
          output.push(
            publicationSyntaxReplace(
              prose,
              /(!?)\[([^\]\n]*)\]\(\s*(?:[a-z][a-z0-9+.-]{0,63}:|\/\/)[^\n)]*(?:\)|$)/gi,
              (match) => {
                if (match[1]) return publicationText('[image removed]', true);
                const start = match.index + 1;
                return publicationJoin([
                  publicationSlice(prose, start, start + match[2]!.length),
                  publicationText(' [link removed]', true),
                ]);
              },
            ),
          );
        } else if (token.type === 'code_inline')
          output.push(publicationText(token.content, false, true));
        else if (token.type === 'softbreak' || token.type === 'hardbreak')
          output.push(publicationText('\n'));
        else if (token.markup) output.push(publicationText(token.markup, true));
      }
      output.push(publicationText('\n'));
    } else if (block.type === 'fence' || block.type === 'code_block')
      output.push(publicationText(block.content, false, true), publicationText('\n'));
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
  return result.text.endsWith('\n') ? publicationSlice(result, 0, result.text.length - 1) : result;
}

/** Global private-marker/control policy; this does not infer syntax ownership. */
function removePrivatePublicationText(input: PublicationText): PublicationText {
  const value = publicationReplace(input, /\uE000CTRQK\d*\uE001/g, () => publicationText(''));
  const controls: { start: number; end: number; value: PublicationText }[] = [];
  let position = 0;
  for (const character of value.text) {
    if (!stripControlCharacters(character)) {
      controls.push({
        start: position,
        end: position + character.length,
        value: publicationText(''),
      });
    }
    position += character.length;
  }
  return publicationEdits(value, controls);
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
        ? publicationText('[image removed]', true)
        : publicationSlice(referenceInput, match.index, match.index + match[0].length);
    });
  }
  const hrefInput = value;
  value = publicationSyntaxReplace(value, /\\href\s*\{[^{}\n]*\}\s*\{([^{}\n]*)\}/gi, (match) => {
    const start = match.index + match[0].length - match[1]!.length - 1;
    return publicationJoin([
      publicationSlice(hrefInput, start, start + match[1]!.length),
      publicationText(' [link removed]', true),
    ]);
  });
  // Resolve ownership before deleting decoded private text: deletion must not
  // join nonadjacent source into a fresh href or reference-image introducer.
  value = removePrivatePublicationText(value);
  // URL/email removal is a global text privacy policy, including literal code;
  // unlike the syntax cleanups above, it does not assert a parsed link exists.
  for (const pattern of [
    /(?:[a-z][a-z0-9+.-]{0,63}:\/\/)[^\s<>()]+/gi,
    /www\.[^\s<>]*/gi,
    /(?:mailto:|xmpp:|ftp:|data:|javascript:)[^\s<>()]+/gi,
  ]) {
    value = publicationReplace(value, pattern, () => publicationText('[link removed]', true));
  }
  if (value.text.includes('@')) {
    const emailInput = value;
    value = publicationReplace(
      value,
      /[A-Z0-9._%+-]{1,256}@[_A-Z0-9.-]{1,253}\.[A-Z0-9_-]+/gi,
      (match) => {
        const domain = match[0].slice(match[0].lastIndexOf('@') + 1, match[0].lastIndexOf('.'));
        return /[a-z_-]/i.test(domain)
          ? publicationText('[link removed]', true)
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
  if (!/[<[\]`*_!#~>\\&:/@]/.test(text) && !/www\./i.test(text)) {
    text = redactCredentials(text);
  } else {
    // Preserve the anchor and syntax until the actual publication parser decides
    // ownership. Generic/Bearer redaction must not destroy a partial anchor first.
    const compacted = compactInstallationRuns(text);
    omitted = compacted.text.length > 4096 && /[<[\]`*_!#~>\\&]/.test(compacted.text);
    const publication = cleanPublication(removeMarkup(compacted.text));
    let redacted = redactInstallationTokens(
      publication,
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
    text = redactPublicationCredentials(redacted).text;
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
