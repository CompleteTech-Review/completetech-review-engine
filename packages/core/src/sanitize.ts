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

/**
 * Read a complete installation-token shape before either raw redaction or Markdown
 * decoding can erase its prefix and leave a suffix. This is character recognition,
 * not JWT parsing. Encoded/escaped token characters and complete inline formatting
 * spans remain associated with that prefix; whitespace and unrelated fields stop it.
 */
function redactInstallationTokens(text: string, cutAt?: number): string {
  const prefixes = /\bghs(?=_|\\_|&)/g;
  const entity = /&(?:[A-Za-z][A-Za-z0-9]{1,31}|#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6});/y;
  const formatting = /(?:\*{1,3}|~{2}|`+)/y;
  // Index runs once so padded code spans find their exact-width closer without
  // rescanning the remaining input for each token candidate.
  let codeClosers: Map<number, number> | undefined;
  const codeCloseAt = (opening: number): number | undefined => {
    if (!codeClosers) {
      codeClosers = new Map();
      const previous = new Map<number, number>();
      const runs = /`+/g;
      let run: RegExpExecArray | null;
      while ((run = runs.exec(text)) !== null) {
        const prior = previous.get(run[0].length);
        if (prior !== undefined) codeClosers.set(prior, run.index);
        previous.set(run[0].length, run.index);
      }
    }
    return codeClosers.get(opening);
  };
  const rawUnitAt = (index: number): { value: string; length: number } | undefined => {
    const character = text.charAt(index);
    if (/[A-Za-z0-9_.-]/.test(character)) return { value: character, length: 1 };
    if (character === '\\') return { value: character, length: 1 };
    if (character === '&') {
      entity.lastIndex = index;
      const match = entity.exec(text);
      if (match) {
        // Later publication normalization removes these controls. Keep their raw
        // spans attached to the token without counting them as body characters.
        const value = stripControlCharacters(markdown.utils.unescapeAll(match[0]));
        if (value === '' || value === '\\' || /^[A-Za-z0-9_.-]$/.test(value)) {
          return { value, length: match[0].length };
        }
      }
    }
    return undefined;
  };
  const partialEntityAtCut = (index: number): boolean =>
    cutAt !== undefined &&
    index < cutAt &&
    /^&(?:#(?:[xX][0-9a-fA-F]{0,6}|[0-9]{0,7})?|[A-Za-z][A-Za-z0-9]{0,31})?$/.test(
      text.slice(index, cutAt),
    );
  const unitAt = (index: number): { value: string; length: number } | undefined => {
    const unit = rawUnitAt(index);
    if (!unit && partialEntityAtCut(index)) return { value: '', length: cutAt! - index };
    if (unit?.value !== '\\') return unit;
    // Entity decoding can introduce the same escape that the next pass accepts.
    // Removed controls between the escape and punctuation are transparent there.
    let end = index + unit.length;
    let escaped = rawUnitAt(end);
    while (escaped?.value === '') {
      end += escaped.length;
      escaped = rawUnitAt(end);
    }
    // A proven cut can remove the escaped punctuation after a complete escape
    // introducer (and controls), or split its entity. Retain this as one unit.
    if (cutAt !== undefined && (end === cutAt || partialEntityAtCut(end))) {
      return { value: '', length: cutAt - index };
    }
    return escaped && /^[_.-]$/.test(escaped.value)
      ? { value: escaped.value, length: end - index + escaped.length }
      : undefined;
  };
  let result = '';
  let cursor = 0;
  let prefix: RegExpExecArray | null;
  while ((prefix = prefixes.exec(text)) !== null) {
    const separator = unitAt(prefixes.lastIndex);
    if (separator?.value !== '_') continue;
    let end = prefixes.lastIndex + separator.length;
    let characters = 0;
    while (end < text.length) {
      const unit = unitAt(end);
      if (unit) {
        characters += unit.value.length;
        end += unit.length;
        continue;
      }
      formatting.lastIndex = end;
      const marker = formatting.exec(text)?.[0];
      if (!marker) {
        // One tilde can be the retained prefix of the supported two-tilde marker.
        if (cutAt !== undefined && text.slice(end, cutAt) === '~') end = cutAt;
        break;
      }
      let close = end + marker.length;
      let trimmedEnd: number | undefined;
      let codeClose: number | undefined;
      if (marker.charAt(0) === '`' && /[ \n]/.test(text.charAt(close))) {
        codeClose = codeCloseAt(end);
        const padded = codeClose !== undefined && /[ \n]/.test(text.charAt(codeClose - 1));
        // CommonMark turns newlines into spaces and trims one space at each edge.
        // A known cut may have removed the closer and its trailing padding.
        if (padded || (codeClose === undefined && cutAt !== undefined)) {
          close++;
          if (padded) trimmedEnd = codeClose! - 1;
        }
      }
      const contentStart = close;
      let formattedCharacters = 0;
      while (close < text.length && close !== trimmedEnd && !text.startsWith(marker, close)) {
        const inner = unitAt(close);
        if (!inner) break;
        formattedCharacters += inner.value.length;
        close += inner.length;
      }
      // A span containing only removable controls becomes transparent. Its raw
      // input still advances the scan, but it contributes no token characters.
      if (close === contentStart) {
        // The cut may retain an opening marker (and normalized code padding),
        // while removing every body character that would follow it.
        if (cutAt !== undefined && close === cutAt) end = cutAt;
        break;
      }
      // Extra closing ticks may belong to the enclosing presentation surface.
      const normalizedClose = trimmedEnd !== undefined && close === trimmedEnd;
      const closed = normalizedClose || text.startsWith(marker, close);
      // A known raw-input cut can remove the closing formatting marker. Keep its
      // contiguous token characters private; do not extend past whitespace/prose.
      const partial = cutAt === undefined ? undefined : text.slice(close, cutAt);
      const cut =
        partial !== undefined &&
        (marker.startsWith(partial) ||
          partial === '\\' ||
          /^&(?:#(?:[xX][0-9a-fA-F]{0,6}|[0-9]{0,7})?|[A-Za-z][A-Za-z0-9]{0,31})?$/.test(partial));
      const boundary = markdown.utils.unescapeAll(text.slice(close, close + 34)).charAt(0);
      const separated = boundary !== '' && !/^[A-Za-z0-9_.-]$/.test(boundary);
      if (!closed && !cut && !separated) break;
      characters += formattedCharacters;
      end = normalizedClose
        ? codeClose! + marker.length
        : closed
          ? close + marker.length
          : cut
            ? cutAt!
            : close;
    }
    // A real input bound may remove the minimum-length suffix. Partial units and
    // opening markers above retain that provenance without inventing a boundary.
    if (characters < 20 && (cutAt === undefined || end < cutAt)) continue;
    result += text.slice(cursor, prefix.index) + REDACTED;
    cursor = end;
    prefixes.lastIndex = end;
  }
  return result + text.slice(cursor);
}

const CREDENTIAL_KEY_SOURCE =
  'password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url';

const CREDENTIAL_KEY_PATTERN = new RegExp(CREDENTIAL_KEY_SOURCE, 'i');

/**
 * Give overlong credential names a short, private alias before the bounded grammar
 * runs. Otherwise the preceding scalar can consume their name while leaving a
 * whitespace-separated value visible. Scan whole names once; do not enlarge regex
 * repetition limits. Restore the original names after all assignment passes.
 * Input private-use characters have already been removed before either invocation.
 */
function aliasOverlongCredentialKeys(text: string): {
  readonly text: string;
  readonly restore: (value: string) => string;
} {
  const names: string[] = [];
  const candidate = (name: string): boolean => {
    if (name.length <= 500 && !/[&\\]/.test(name)) return false;
    if (!/[&\\]/.test(name)) return CREDENTIAL_KEY_PATTERN.test(name);
    const decoded = stripControlCharacters(markdown.utils.unescapeAll(name));
    return (name.length > 500 || decoded !== name) && CREDENTIAL_KEY_PATTERN.test(decoded);
  };
  const alias = (name: string): string => {
    // Raw key text must not reintroduce assignments after the redaction passes.
    // Names without delimiter syntax remain intact; unsafe names are withheld.
    const decoded = /[&\\]/.test(name)
      ? stripControlCharacters(markdown.utils.unescapeAll(name))
      : name;
    const delimiter = Math.max(decoded.lastIndexOf(':'), decoded.lastIndexOf('='));
    const unsafe = delimiter >= 0 && CREDENTIAL_KEY_PATTERN.test(decoded.slice(0, delimiter));
    names.push(unsafe ? REDACTED : name);
    return `\uE000CTRNAME${names.length - 1}\uE001secret`;
  };
  const delimiter = /(?:[:=]|\\[:=]|&(?:#(?:0*58|0*61|x0*3[ad])|colon|equals);)/iy;
  const assignmentTail = (source: string, start: number, quote?: string): boolean => {
    let whitespaceOnly = quote === undefined;
    for (let index = start; index < source.length; index += 1) {
      const character = source.charAt(index);
      if (character === ':' || character === '=' || character === '&' || character === '\\') {
        delimiter.lastIndex = index;
        if (delimiter.test(source)) return true;
      }
      if (character === quote) return false;
      if (character === '\r' || character === '\n') whitespaceOnly = true;
      // The quoted-key grammar permits at most 500 suffix characters followed
      // by arbitrary whitespace. Scan that whitespace once instead of retrying
      // a greedy prefix at every possible split point.
      if (!/\s/.test(character) && (whitespaceOnly || index - start >= 500)) return false;
    }
    return false;
  };
  // Only alias assignment candidates. A long keyword-bearing value continuation
  // without a delimiter must remain part of the preceding value and be redacted.
  const quoted = text.replace(/"[^"\r\n]*"|'[^'\r\n]*'/g, (name, offset: number) => {
    const quote = name.charAt(0) as '"' | "'";
    return candidate(name.slice(1, -1)) && assignmentTail(text, offset + name.length, quote)
      ? `${quote}${alias(name.slice(1, -1))}${quote}`
      : name;
  });
  const result = quoted.replace(
    /(?:[A-Za-z0-9_.-]|\\[_.-]|&(?:#x[0-9a-f]+|#[0-9]+|[a-z]+);)+/gi,
    (name, offset: number) =>
      candidate(name) && assignmentTail(quoted, offset + name.length) ? alias(name) : name,
  );
  return {
    text: result,
    restore: (value) =>
      value.replace(
        /\uE000CTRNAME(\d+)\uE001secret/g,
        (marker, index: string) => names[Number(index)] ?? marker,
      ),
  };
}

/**
 * Match a credential key and its delimiter without consuming the value. Used to find
 * composite object/array values that the bounded scalar patterns cannot match safely.
 */
const COMPOSITE_ASSIGNMENT_PATTERN = new RegExp(
  String.raw`(?:\b[A-Za-z0-9_.-]{0,500}(?:${CREDENTIAL_KEY_SOURCE})[A-Za-z0-9_.-]{0,500}\s*[:=]\s*|"[^"\r\n]{0,500}(?:${CREDENTIAL_KEY_SOURCE})[^"\r\n]{0,500}"[^"\r\n:=]{0,500}\s*[:=]\s*|'[^'\r\n]{0,500}(?:${CREDENTIAL_KEY_SOURCE})[^'\r\n]{0,500}'[^'\r\n:=]{0,500}\s*[:=]\s*)`,
  'gi',
);

/**
 * The raw scalar grammar must not consume only the first word of an entity-quoted
 * value: that would erase its key before Markdown decodes the remaining words.
 * Read quote/backslash entities only inside an already recognized assignment value.
 * Keep the existing scalar suffix/next-assignment rules by replacing just the quoted
 * value with a literal quoted marker before those rules run. Do not decode prose or
 * code globally. An opening encoded quote without a close consumes the bounded tail.
 */
function redactEntityQuotedValues(text: string): string {
  if (!text.includes('&')) return text;
  const assignments = new RegExp(COMPOSITE_ASSIGNMENT_PATTERN.source, 'gi');
  const entity = /&(?:[A-Za-z][A-Za-z0-9]{1,31}|#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6});/y;
  const unitAt = (index: number): { value: string; length: number } => {
    if (text.charAt(index) === '&') {
      entity.lastIndex = index;
      const match = entity.exec(text);
      if (match) {
        const decoded = stripControlCharacters(markdown.utils.unescapeAll(match[0]));
        if (decoded === '' || decoded === '"' || decoded === "'" || decoded === '\\') {
          return { value: decoded, length: match[0].length };
        }
      }
    }
    return { value: text.charAt(index), length: 1 };
  };
  let result = '';
  let cursor = 0;
  while (assignments.exec(text) !== null) {
    const start = assignments.lastIndex;
    const opener = unitAt(start);
    if (opener.value !== '"' && opener.value !== "'") continue;
    let end = start + opener.length;
    let escaped = false;
    let encoded = opener.length > 1;
    while (end < text.length) {
      const unit = unitAt(end);
      end += unit.length;
      encoded ||= unit.length > 1;
      if (unit.value === '') continue;
      if (escaped) escaped = false;
      else if (unit.value === '\\') escaped = true;
      else if (unit.value === opener.value) {
        break;
      }
    }
    // Literal-only values keep their existing grammar, including malformed ones.
    if (!encoded) continue;
    result += text.slice(cursor, start) + `"${REDACTED}"`;
    cursor = end;
    assignments.lastIndex = end;
  }
  return result + text.slice(cursor);
}

const ASSIGNMENT_PATTERN: readonly [RegExp, string] = [
  /\b([A-Za-z0-9_.-]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[A-Za-z0-9_.-]{0,500})\s*[:=]\s*(?:"(?:[^"\\]|\\.)*"(?:(?!\s*[;,]\s*(?:\uE000CTRQK\d+\uE001|["']?\uE000CTRNAME\d+\uE001secret|(?=[^\s:=]{0,1100}\s*[:=])[^\s:=]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^\s:=]{0,500}\s*[:=]))[^\s])*|'(?:[^'\\]|\\.)*'(?:(?!\s*[;,]\s*(?:\uE000CTRQK\d+\uE001|["']?\uE000CTRNAME\d+\uE001secret|(?=[^\s:=]{0,1100}\s*[:=])[^\s:=]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^\s:=]{0,500}\s*[:=]))[^\s])*|\S+?(?=\s|$|[,;]\s*(?:\uE000CTRQK\d+\uE001|["']?\uE000CTRNAME\d+\uE001secret|(?=[^\s:=]{0,1100}\s*[:=])[^\s:=]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^\s:=]{0,500}\s*[:=])|["'](?=\s|$|[,;}])))/gi,
  `$1=${REDACTED}`,
];

// A next-key match needs an assignment delimiter after the current one. With
// only one delimiter in the text, that alternative cannot match; retain the
// placeholder alternative and the rest of the assignment grammar unchanged.
const ASSIGNMENT_SINGLE_DELIMITER = new RegExp(
  ASSIGNMENT_PATTERN[0].source.replaceAll(String.raw`(?=[^\s:=]{0,1100}\s*[:=])`, '(?!)'),
  'gi',
);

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
    /("([^"\r\n]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^"\r\n]{0,500})"[^"\r\n:=]{0,500}\s*)([:=])\s*(?:"(?:[^"\\]|\\.)*"(?:(?!;["']?\uE000CTRNAME\d+\uE001secret)[^,\s}])*|'(?:[^'\\]|\\.)*'(?:(?!;["']?\uE000CTRNAME\d+\uE001secret)[^,\s}])*|(?:(?!;["']?\uE000CTRNAME\d+\uE001secret)[^,\s}])+)/gi,
    replacer,
  );
  result = result.replace(
    /('([^'\r\n]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^'\r\n]{0,500})'[^'\r\n:=]{0,500}\s*)([:=])\s*(?:"(?:[^"\\]|\\.)*"(?:(?!;["']?\uE000CTRNAME\d+\uE001secret)[^,\s}])*|'(?:[^'\\]|\\.)*'(?:(?!;["']?\uE000CTRNAME\d+\uE001secret)[^,\s}])*|(?:(?!;["']?\uE000CTRNAME\d+\uE001secret)[^,\s}])+)/gi,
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
  // Most publication input is clean ASCII. Avoid rebuilding every character in
  // that case; the Unicode/control path below remains authoritative otherwise.
  if (/^[\x20-\x7e\t\n]*$/.test(text)) return text;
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
  // UTF-16 length is an upper bound on code points, so this requires no allocation.
  if (text.length <= maxLength) return text;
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

function redactCredentials(input: string, cutAt?: number): string {
  let text = redactInstallationTokens(input, cutAt);
  for (const [pattern, replacement] of PRE_PATTERNS) text = text.replace(pattern, replacement);
  if (!CREDENTIAL_KEY_PATTERN.test(text) && !text.includes('&')) return text;
  const names = aliasOverlongCredentialKeys(text);
  text = redactCompositeValues(redactEntityQuotedValues(names.text));
  const quoted = redactQuotedKeyAssignments(text);
  const firstDelimiter = quoted.text.search(/[:=]/);
  const singleDelimiter =
    firstDelimiter >= 0 && !/[:=]/.test(quoted.text.slice(firstDelimiter + 1));
  const pattern = singleDelimiter ? ASSIGNMENT_SINGLE_DELIMITER : ASSIGNMENT_PATTERN[0];
  return names.restore(quoted.restore(quoted.text.replace(pattern, ASSIGNMENT_PATTERN[1])));
}

// Parse only bounded, already-redacted text. Never render parser output as HTML.
const markdown = new MarkdownIt({ html: true, linkify: false, typographer: false, maxNesting: 20 });

// HTML block input is already bounded. Scan once, respecting quotes inside tags.
function removeBlockHtml(input: string): string {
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
      continue;
    }
    result += '[html removed]';
    cursor = end + 1;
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
  const prefix = sliceCodeUnits(input, rawLimit * 2);
  const prefixCut = prefix.length < input.length;
  let text = prefix.replace(/\uE000CTRQK\d*\uE001/g, '');
  text = stripControlCharacters(text.replace(/\r\n?/g, '\n'));
  const bounded = truncate(text, rawLimit);
  const rawCut = bounded !== text;
  text = redactCredentials(
    bounded,
    rawCut ? bounded.length - 1 : prefixCut ? bounded.length : undefined,
  );
  // Markdown parsing decodes entities and escapes, which can reveal credential shapes.
  const omitted = text.length > 4096 && /[<[\]`*_!#~>\\&]/.test(text);
  text = removeMarkup(text);
  text = text.replace(/\uE000CTRQK\d*\uE001/g, '');
  text = stripControlCharacters(text);
  // Parsing can expose a prefix after either raw bound, and has its own bound.
  const cutAt =
    omitted || rawCut || prefixCut
      ? !omitted && rawCut && text.endsWith('…')
        ? text.length - 1
        : text.length
      : undefined;
  text = redactCredentials(text, cutAt);
  text = text.replace(/\\href\s*\{[^{}\n]*\}\s*\{([^{}\n]*)\}/gi, '$1 [link removed]');
  // The scheme URL pattern cannot match without this literal delimiter. Avoid
  // repeatedly scanning long runs of scheme characters when it is absent.
  if (text.includes('://')) {
    text = text.replace(/(?:[a-z][a-z0-9+.-]{0,63}:\/\/)[^\s<>()]+/gi, '[link removed]');
  }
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
