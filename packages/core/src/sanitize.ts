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
function redactCompositeValues(text: string): string {
  const pattern = new RegExp(COMPOSITE_ASSIGNMENT_PATTERN.source, 'gi');
  const stringMask = quotedStringMask(text);
  let result = '';
  let cursor = 0;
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
    result += text.slice(cursor, valueStart) + REDACTED;
    cursor = valueEnd;
    pattern.lastIndex = valueEnd;
  }
  return result + text.slice(cursor);
}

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

  let result = text.replace(
    /("([^"\r\n]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^"\r\n]{0,500})"[^"\r\n:=]{0,500}\s*)([:=])\s*(?:"(?:[^"\\]|\\.)*"[^,\s}]*|'(?:[^'\\]|\\.)*'[^,\s}]*|[^,\s}]+)/gi,
    replacer,
  );
  result = result.replace(
    /('([^'\r\n]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^'\r\n]{0,500})'[^'\r\n:=]{0,500}\s*)([:=])\s*(?:"(?:[^"\\]|\\.)*"[^,\s}]*|'(?:[^'\\]|\\.)*'[^,\s}]*|[^,\s}]+)/gi,
    replacer,
  );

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

/**
 * Match on a decoded view while replacing the original source span. Otherwise an
 * early raw-prefix match can remove `ghs_` before a later escaped dot/entity is
 * decoded, leaving a payload/signature that the second pass can no longer identify.
 * This decodes Markdown representation only, never JWT claims or authenticity.
 */
function redactInstallationTokens(input: string, includeFragments: boolean): string {
  if (!/ghs|[&\\*`~<[]/.test(input)) return input;
  const units: {
    originalStart: number;
    originalEnd: number;
    decodedStart: number;
    decodedEnd: number;
  }[] = [];
  const chunks: string[] = [];
  const htmlSpans: { start: number; end: number }[] = [];
  removeBlockHtml(input, (start, end) => htmlSpans.push({ start, end }));
  let htmlIndex = 0;
  let cursor = 0;
  let decodedLength = 0;
  const appendUnit = (start: number, end: number, decoded: string): void => {
    if (start < cursor) return;
    const plain = input.slice(cursor, start);
    chunks.push(plain);
    decodedLength += plain.length;
    units.push({
      originalStart: start,
      originalEnd: end,
      decodedStart: decodedLength,
      decodedEnd: decodedLength + decoded.length,
    });
    chunks.push(decoded);
    decodedLength += decoded.length;
    cursor = end;
  };
  // Merge two ordered scans; tags use the same quote-aware bounded HTML scanner
  // as publication removal. Formatting/removal markers are invisible only in the
  // matching view, so a token split across formatting cannot lose its anchor.
  for (const match of input.matchAll(
    /\\[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]|&[a-z#][a-z0-9]{1,31};| ?\[link removed\]|\[(?:(?:html|image) removed|content omitted|REDACTED)\]|[*`~]/gi,
  )) {
    while (htmlIndex < htmlSpans.length && htmlSpans[htmlIndex]!.start <= match.index) {
      const span = htmlSpans[htmlIndex++]!;
      appendUnit(span.start, span.end, '');
    }
    const formatting = /^[*`~]$/.test(match[0]) || match[0].trimStart().startsWith('[');
    const decoded = formatting ? '' : stripControlCharacters(markdown.utils.unescapeAll(match[0]));
    appendUnit(match.index, match.index + match[0].length, decoded);
  }
  while (htmlIndex < htmlSpans.length) {
    const span = htmlSpans[htmlIndex++]!;
    appendUnit(span.start, span.end, '');
  }
  chunks.push(input.slice(cursor));
  const view = chunks.join('');
  let unitIndex = 0;
  let offset = 0;
  const originalIndex = (index: number, end: boolean): number => {
    while (unitIndex < units.length && units[unitIndex]!.decodedEnd <= index) {
      const unit = units[unitIndex++]!;
      offset = unit.originalEnd - unit.decodedEnd;
    }
    const unit = units[unitIndex];
    if (unit && index > unit.decodedStart && index < unit.decodedEnd) {
      return end ? unit.originalEnd : unit.originalStart;
    }
    return index + offset;
  };
  // A clipped input/parser prefix can contain fewer than 20 token characters.
  // Conservatively mask recognizable fragments in that case, including ghs_ alone.
  const pattern = includeFragments ? /ghs_[A-Za-z0-9._-]*/g : /ghs_[A-Za-z0-9._-]{20,}/g;
  const output: string[] = [];
  cursor = 0;
  for (const match of view.matchAll(pattern)) {
    const start = originalIndex(match.index, false);
    const end = originalIndex(match.index + match[0].length, true);
    output.push(input.slice(cursor, start), REDACTED);
    cursor = end;
  }
  return cursor === 0 ? input : output.join('') + input.slice(cursor);
}

function redactCredentials(input: string, includeFragments = false): string {
  let text = redactInstallationTokens(input, includeFragments);
  for (const [pattern, replacement] of PRE_PATTERNS) text = text.replace(pattern, replacement);
  text = redactCompositeValues(text);
  const quoted = redactQuotedKeyAssignments(text);
  return quoted.restore(quoted.text.replace(ASSIGNMENT_PATTERN[0], ASSIGNMENT_PATTERN[1]));
}

// Parse only bounded, already-redacted text. Never render parser output as HTML.
const markdown = new MarkdownIt({ html: true, linkify: false, typographer: false, maxNesting: 20 });

// HTML block input is already bounded. Scan once, respecting quotes inside tags.
function removeBlockHtml(input: string, onRemoved?: (start: number, end: number) => void): string {
  let result = '';
  let cursor = 0;
  while (cursor < input.length) {
    const start = input.indexOf('<', cursor);
    if (start < 0) return result + input.slice(cursor);
    result += input.slice(cursor, start);
    if (input.startsWith('<!--', start)) {
      const end = input.indexOf('-->', start + 2);
      result += '[html removed]';
      cursor = end < 0 ? input.length : end + 3;
      onRemoved?.(start, cursor);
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
      result += '[html removed]';
      cursor = end < 0 ? input.length : end + terminator.length;
      onRemoved?.(start, cursor);
      continue;
    }
    if (!/^<\/?[A-Za-z]/.test(input.slice(start, start + 3))) {
      result += '<';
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
      result += '[html removed]';
      cursor = quotedDelimiter < 0 ? input.length : quotedDelimiter + 1;
      onRemoved?.(start, cursor);
      continue;
    }
    result += '[html removed]';
    cursor = end + 1;
    onRemoved?.(start, cursor);
  }
  return result;
}

// Inspect prose without formatting delimiters, but keep their original positions
// so removal can span emphasis while unrelated text retains its formatting.
function removeInlineUnfinished(plain: string, raw: string, positions: number[]): string {
  const opener = /<(?:[a-z][\w:-]*|\?[a-z][\w:-]*|![a-z][\w:-]*|!\[CDATA\[)/gi;
  let output = '';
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
    const rawEnd = end < plain.length ? positions[end]! : raw.length;
    output += raw.slice(consumed, rawStart) + '[html removed]';
    consumed = rawEnd;
    opener.lastIndex = end;
  }
  return output + raw.slice(consumed);
}

// Plain text bypasses the parser, preserving long Unicode while bounding parser work.
// Complex oversized markup is explicitly omitted rather than parsed without a bound.
function removeMarkup(input: string): string {
  if (!/[<[\]`*_!#~>\\&]/.test(input)) return input;
  const oversized = input.length > 4096;
  const bounded = oversized ? sliceCodeUnits(input, 4096) : input;
  const tokens = markdown.parse(bounded, {});
  const output: string[] = [];
  // markdown-it silently drops blocks beyond maxNesting; signal that loss.
  if (
    tokens.some(
      (token) =>
        (token.type === 'blockquote_open' || token.type === 'list_item_open') && token.level >= 19,
    )
  ) {
    output.push('[content omitted]\n');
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
          output.push(' [link removed]');
          continue;
        }
        if (token.type === 'image') output.push('[image removed]');
        else if (token.type === 'html_inline') {
          if (
            /^<(?:void|string|number|boolean|unknown|never|any)>$/.test(token.content) &&
            /\bPromise$/.test(output.at(-1) ?? '')
          )
            output.push(token.content);
          else output.push('[html removed]');
        } else if (token.type === 'text') {
          let prose = '';
          let plain = '';
          const positions: number[] = [];
          const appendText = (value: string): void => {
            for (let j = 0; j < value.length; j++) positions.push(prose.length + j);
            prose += value;
            plain += value;
          };
          appendText(token.content);
          while (i + 1 < block.children.length) {
            const next = block.children[i + 1]!;
            if (next.type === 'text') appendText(next.content);
            else if (next.type === 'softbreak' || next.type === 'hardbreak') appendText('\n');
            else if (/^(?:em|strong|s)_(?:open|close)$/.test(next.type)) prose += next.markup;
            else break;
            i++;
          }
          prose = removeInlineUnfinished(plain, prose, positions);
          output.push(
            prose.replace(
              /(!?)\[([^\]\n]*)\]\(\s*(?:[a-z][a-z0-9+.-]{0,63}:|\/\/)[^\n)]*(?:\)|$)/gi,
              (_match, image: string, label: string) =>
                image ? '[image removed]' : `${label} [link removed]`,
            ),
          );
        } else if (token.type === 'code_inline') output.push(token.content);
        else if (token.type === 'softbreak' || token.type === 'hardbreak') output.push('\n');
        else if (token.markup) output.push(token.markup);
      }
      output.push('\n');
    } else if (block.type === 'fence' || block.type === 'code_block')
      output.push(block.content, '\n');
    else if (block.type === 'ordered_list_open') lists.push(Number(block.attrGet('start') ?? '1'));
    else if (block.type === 'bullet_list_open') lists.push(null);
    else if (block.type === 'ordered_list_close' || block.type === 'bullet_list_close') lists.pop();
    else if (block.type === 'list_item_open') {
      const index = lists.length - 1;
      const number = lists[index];
      if (number === null || number === undefined) output.push('- ');
      else {
        output.push(`${number}. `);
        lists[index] = number + 1;
      }
    }
  }
  return output.join('').replace(/\n$/, '');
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

  text = redactCredentials(text, inputWasTruncated);
  // Markdown parsing decodes entities and escapes, which can reveal credential shapes.
  const omitted = text.length > 4096 && /[<[\]`*_!#~>\\&]/.test(text);
  text = removeMarkup(text);
  text = text.replace(/\uE000CTRQK\d*\uE001/g, '');
  text = redactCredentials(stripControlCharacters(text), inputWasTruncated || omitted);
  text = text.replace(/\\href\s*\{[^{}\n]*\}\s*\{([^{}\n]*)\}/gi, '$1 [link removed]');
  text = text.replace(/(?:[a-z][a-z0-9+.-]{0,63}:\/\/)[^\s<>()]+/gi, '[link removed]');
  text = text.replace(/www\.[^\s<>]*/gi, '[link removed]');
  text = text.replace(/(?:mailto:|xmpp:|ftp:|data:|javascript:)[^\s<>()]+/gi, '[link removed]');
  if (text.includes('@')) {
    text = text.replace(/[A-Z0-9._%+-]{1,256}@[_A-Z0-9.-]{1,253}\.[A-Z0-9_-]+/gi, (value) => {
      const domain = value.slice(value.lastIndexOf('@') + 1, value.lastIndexOf('.'));
      return /[a-z_-]/i.test(domain) ? '[link removed]' : value;
    });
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
