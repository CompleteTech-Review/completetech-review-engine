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
  [/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, REDACTED],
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

function redactCredentials(input: string): string {
  let text = input;
  for (const [pattern, replacement] of PRE_PATTERNS) text = text.replace(pattern, replacement);
  text = redactCompositeValues(text);
  const quoted = redactQuotedKeyAssignments(text);
  return quoted.restore(quoted.text.replace(ASSIGNMENT_PATTERN[0], ASSIGNMENT_PATTERN[1]));
}

// Parse only bounded, already-redacted text. Never render parser output as HTML.
const markdown = new MarkdownIt({ html: true, linkify: false, typographer: false, maxNesting: 20 });

// Remove tag-shaped text even when it came from a code span or malformed HTML.
function stripRawTags(input: string): string {
  let result = '';
  let inside = false;
  let quote = '';
  for (let i = 0; i < input.length; i++) {
    const c = input.charAt(i);
    if (!inside) {
      if (c === '<' && /[A-Za-z/!?]/.test(input.charAt(i + 1))) inside = true;
      else result += c;
    } else if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '>') inside = false;
  }
  return result;
}

// Remove link-shaped leftovers, including schemes rejected by the Markdown parser.
// A single pairing pass keeps malformed and deeply nested input bounded.
function removeLinkShapes(input: string): string {
  const ends = new Map<number, number>();
  const stack: Array<{ char: string; index: number }> = [];
  for (let i = 0; i < input.length; i++) {
    const c = input[i];
    if (c === '[' || c === '(') stack.push({ char: c, index: i });
    else if (c === ']' || c === ')') {
      const top = stack[stack.length - 1];
      if (top && ((top.char === '[' && c === ']') || (top.char === '(' && c === ')'))) {
        ends.set(top.index, i);
        stack.pop();
      }
    }
  }
  let result = '';
  for (let i = 0; i < input.length; i++) {
    const image = input[i] === '!' && input[i + 1] === '[';
    const start = image ? i + 1 : i;
    if (input[start] === '[') {
      const close = ends.get(start);
      if (close === undefined && image) break;
      if (close !== undefined) {
        const next = input[close + 1];
        if (image || next === '(' || next === '[') {
          i = close;
          if (next === '(' || next === '[') i = ends.get(close + 1) ?? input.length;
          continue;
        }
      }
    }
    result += input[i];
  }
  return result;
}

function removeMarkup(input: string): string {
  // A fixed ceiling limits parser work. The redacted prefix is still useful display text.
  const bounded = input.length > 4096 ? `${sliceCodeUnits(input, 4095)}…` : input;
  const tokens = markdown.parse(bounded, {});
  const output: string[] = [];
  for (const block of tokens) {
    if (block.type === 'html_block') continue;
    if (block.type === 'inline' && block.children) {
      let linkDepth = 0;
      for (const token of block.children) {
        if (token.type === 'link_open') {
          linkDepth++;
          continue;
        }
        if (token.type === 'link_close') {
          linkDepth--;
          continue;
        }
        if (linkDepth > 0 || token.type === 'image' || token.type === 'html_inline') continue;
        if (token.type === 'text' || token.type === 'code_inline') output.push(token.content);
        else if (token.type === 'softbreak' || token.type === 'hardbreak') output.push('\n');
        else if (token.markup) output.push(token.markup);
      }
      output.push('\n');
    } else if (block.type === 'fence' || block.type === 'code_block') {
      output.push(block.content, '\n');
    }
  }
  return removeLinkShapes(stripRawTags(output.join('').replace(/\n$/, '')));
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
  text = truncate(text, rawLimit);

  text = redactCredentials(text);
  // Markdown parsing decodes entities and escapes, which can reveal credential shapes.
  text = redactCredentials(removeMarkup(text));
  text = text.replace(/(?:[a-z][a-z0-9+.-]*:\/\/|www\.|\/\/)[^\s<>()]+/gi, '[link removed]');
  text = text.replace(/(?:mailto:|ftp:|data:|javascript:)[^\s<>()]+/gi, '[link removed]');
  text = text.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[link removed]');
  text = text.replace(/#(?=\d)/g, '#\u200B').replace(/\bGH-(?=\d)/gi, 'GH-\u200B');
  text = text.replace(/@(?=[A-Za-z0-9][A-Za-z0-9_-]*)/g, '@\u200B');
  text = escapeHtml(text);

  text = text.replace(/([\\`*_{}[\]()#!|~])/g, '\\$1');
  text = text.replace(/^([ \t]*)([-+])/gm, '$1\\$2');
  text = text.replace(/^([ \t]*\d+)\./gm, '$1\\.');

  if (options.singleLine === true) {
    text = text.replace(/\n+/g, ' ');
  }

  return truncate(text, maxLength);
}
