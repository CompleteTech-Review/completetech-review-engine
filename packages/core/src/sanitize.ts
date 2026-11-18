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
  const prefixes = /\bg|&/g;
  const decodedUnitAt = decodedUnitReader(text);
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
    if (character !== '' && stripControlCharacters(character) === '') {
      return { value: '', length: 1 };
    }
    if (character === '&') {
      // Keep complete raw spans, including controls that contribute no body characters.
      const unit = decodedUnitAt(index);
      if (unit.value === '' || unit.value === '\\' || /^[A-Za-z0-9_.-]+$/.test(unit.value)) {
        return unit;
      }
    }
    return undefined;
  };
  let cutView: ReturnType<typeof decodedSourceView> | undefined;
  let cutPositions: Map<number, number> | undefined;
  let cutEntityStart = Infinity;
  const partialEntityAtCut = (index: number): boolean => {
    if (cutAt === undefined || index >= cutAt || text.charAt(index) !== '&') return false;
    if (!cutView) {
      cutView = decodedSourceView(text.slice(0, cutAt));
      cutPositions = new Map();
      cutView.starts.forEach((start, position) => {
        if (!cutPositions!.has(start)) cutPositions!.set(start, position);
      });
      // A cut may split an inner entity before its semicolon. After complete
      // reductions, retain the trailing stack of unfinished prefixes (&am&#11),
      // not just a single prefix. Walk disjoint, bounded fragments once; a real
      // separator or completed unknown entity stops this cutoff association.
      let end = cutView.text.length;
      while (end > 0) {
        const start = cutView.text.lastIndexOf('&', end - 1);
        if (
          start < 0 ||
          end - start > 34 ||
          !/^&(?:#(?:[xX][0-9a-fA-F]{0,6}|[0-9]{0,7})?|[A-Za-z][A-Za-z0-9]{0,31})?$/.test(
            cutView.text.slice(start, end),
          )
        ) {
          break;
        }
        cutEntityStart = start;
        end = start;
      }
    }
    const position = cutPositions!.get(index);
    return position !== undefined && position >= cutEntityStart;
  };
  const unitAt = (index: number): { value: string; length: number } | undefined => {
    const unit = rawUnitAt(index);
    if (!unit && partialEntityAtCut(index)) return { value: '', length: cutAt! - index };
    if (unit?.value !== '\\') return unit;
    // Entity decoding can introduce the same escape that the next pass accepts.
    // Removed controls between the escape and punctuation are transparent there.
    let end = index + unit.length;
    let escaped = rawUnitAt(end);
    while (escaped?.value === '' || escaped?.value === '\\') {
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
    if (prefix[0] === '&' && /[A-Za-z0-9_]/.test(text.charAt(prefix.index - 1))) continue;
    const first = unitAt(prefix.index);
    if (first?.value !== 'g') continue;
    let end = prefix.index + first.length;
    let matched = true;
    for (const expected of ['h', 's', '_']) {
      let unit = unitAt(end);
      while (unit?.value === '' && end < text.length) {
        end += unit.length;
        unit = unitAt(end);
      }
      if (unit?.value !== expected) {
        matched = false;
        break;
      }
      end += unit.length;
    }
    if (!matched) continue;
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
      const code = marker.charAt(0) === '`';
      const codeClose = code ? codeCloseAt(end) : undefined;
      const closesAt = (position: number): boolean =>
        code ? position === codeClose : text.startsWith(marker, position);
      if (code && /[ \n]/.test(text.charAt(close))) {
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
      while (close < text.length && close !== trimmedEnd && !closesAt(close)) {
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
      const normalizedClose = trimmedEnd !== undefined && close === trimmedEnd;
      const closed = normalizedClose || closesAt(close);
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
      // Punctuation inside a still-open span is a real token boundary. Do not
      // reinterpret a literal inner marker run as the start of a second span.
      if (!closed && !cut) break;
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

/** Reuse repeated entity spellings within one bounded recognition scan. */
function entityDecoder(): (entity: string) => string {
  const decoded = new Map<string, string>();
  return (entity) => {
    const cached = decoded.get(entity);
    if (cached !== undefined) return cached;
    const value = stripControlCharacters(markdown.utils.unescapeAll(entity));
    // Bound auxiliary storage even when every numeric spelling is different.
    if (decoded.size < 128) decoded.set(entity, value);
    return value;
  };
}

/**
 * A recognition-only view of entity-bearing text, with raw source positions.
 * A small stack decodes newly exposed entities without rescanning the whole name:
 * each successful reduction consumes input and inspects at most 34 characters.
 * This view is never published; aliases restore safe original spellings.
 */
function decodedSourceView(text: string): {
  readonly text: string;
  readonly starts: readonly number[];
  readonly ends: readonly number[];
  readonly removed: readonly { start: number; end: number }[];
} {
  const decodeEntity = entityDecoder();
  const characters: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  const ampersands: number[] = [];
  const removed: { start: number; end: number }[] = [];
  const entity = /^&(?:[A-Za-z][A-Za-z0-9]{1,31}|#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6});$/;
  const append = (value: string, start: number, end: number): void => {
    // Most raw units are printable ASCII. Avoid allocating a control-normalized
    // string for every such character in a large recognition-only source map.
    if (value.length !== 1 || value < ' ' || value > '~') value = stripControlCharacters(value);
    if (value === '') removed.push({ start, end });
    for (let index = 0; index < value.length; index++) {
      if (value.charAt(index) === '&') ampersands.push(characters.length);
      characters.push(value.charAt(index));
      starts.push(start);
      ends.push(end);
    }
  };
  for (let index = 0; index < text.length; index++) {
    const character = String.fromCodePoint(text.codePointAt(index)!);
    append(character, index, index + character.length);
    index += character.length - 1;
    while (characters.at(-1) === ';' && ampersands.length > 0) {
      const opening = ampersands.pop()!;
      if (characters.length - opening > 34) break;
      const candidate = characters.slice(opening).join('');
      if (!entity.test(candidate)) break;
      const decoded = decodeEntity(candidate);
      if (decoded === candidate) break;
      const start = starts[opening]!;
      const end = ends.at(-1)!;
      characters.length = opening;
      starts.length = opening;
      ends.length = opening;
      append(decoded, start, end);
    }
  }
  return { text: characters.join(''), starts, ends, removed };
}

/** Decode one entity unit without losing its complete raw span or decoding display text. */
function decodedUnitReader(text: string): (index: number) => { value: string; length: number } {
  const decodeEntity = entityDecoder();
  const entity = /&(?:[A-Za-z][A-Za-z0-9]{1,31}|#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6});/y;
  // A complete entity needs a remaining semicolon. Once it is absent, repeated
  // ampersands cannot expose a composed unit and need no source-map construction.
  // The caller separately retains incomplete units at an actual input cutoff.
  const lastEntityEnd = text.lastIndexOf(';');
  let composed: Map<number, { value: string; length: number }> | undefined;
  return (index) => {
    if (text.charAt(index) === '&' && index < lastEntityEnd) {
      entity.lastIndex = index;
      const match = entity.exec(text);
      if (match) {
        const value = decodeEntity(match[0]);
        if (value !== '&') return { value, length: match[0].length };
      }
      if (match || text.slice(index + 1, index + 35).includes('&')) {
        if (!composed) {
          composed = new Map();
          const view = decodedSourceView(text);
          for (const range of view.removed) {
            if (text.charAt(range.start) === '&') {
              composed.set(range.start, { value: '', length: range.end - range.start });
            }
          }
          for (let position = 0; position < view.text.length;) {
            const start = view.starts[position]!;
            const end = view.ends[position]!;
            let next = position + 1;
            while (view.starts[next] === start && view.ends[next] === end) next++;
            if (text.charAt(start) === '&' && end > start + 1) {
              composed.set(start, {
                value: stripControlCharacters(view.text.slice(position, next)),
                length: end - start,
              });
            }
            position = next;
          }
        }
        const unit = composed.get(index);
        if (unit) return unit;
      }
    }
    return { value: text.charAt(index), length: 1 };
  };
}

function normalizedCredentialName(name: string): string {
  const decoded = name.includes('&') ? decodedSourceView(name).text : name;
  return stripControlCharacters(decoded).replace(/\\+([_.-])/g, '$1');
}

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
  const candidate = (name: string, decodedName?: string): boolean => {
    if (name.length <= 500 && !/[&\\]/.test(name)) return false;
    if (!/[&\\]/.test(name)) return CREDENTIAL_KEY_PATTERN.test(name);
    const decoded = decodedName ?? normalizedCredentialName(name);
    return (name.length > 500 || decoded !== name) && CREDENTIAL_KEY_PATTERN.test(decoded);
  };
  const alias = (name: string, decodedName?: string): string => {
    // Raw key text must not reintroduce assignments after the redaction passes.
    // Names without delimiter syntax remain intact; unsafe names are withheld.
    const decoded = /[&\\]/.test(name) ? (decodedName ?? normalizedCredentialName(name)) : name;
    const delimiter = Math.max(decoded.lastIndexOf(':'), decoded.lastIndexOf('='));
    const unsafe = delimiter >= 0 && CREDENTIAL_KEY_PATTERN.test(decoded.slice(0, delimiter));
    names.push(unsafe ? REDACTED : name);
    return `\uE000CTRNAME${names.length - 1}\uE001secret`;
  };
  const delimiter = /(?:[:=]|\\[:=]|&(?:#(?:0*58|0*61|x0*3[ad])|colon|equals);)/iy;
  const assignmentEnd = (source: string, start: number, quote?: string): number | undefined => {
    let whitespaceOnly = quote === undefined;
    for (let index = start; index < source.length; index += 1) {
      const character = source.charAt(index);
      if (character === ':' || character === '=' || character === '&' || character === '\\') {
        delimiter.lastIndex = index;
        if (delimiter.test(source)) return index;
      }
      if (character === quote) return undefined;
      if (character === '\r' || character === '\n') whitespaceOnly = true;
      // The quoted-key grammar permits at most 500 suffix characters followed
      // by arbitrary whitespace. Scan that whitespace once instead of retrying
      // a greedy prefix at every possible split point.
      if (!/\s/.test(character) && (whitespaceOnly || index - start >= 500)) return undefined;
    }
    return undefined;
  };
  const assignmentTail = (source: string, start: number, quote?: string): boolean =>
    assignmentEnd(source, start, quote) !== undefined;
  const opensScalar = (source: string, start: number): boolean => {
    for (let index = start - 1; index >= 0; index--) {
      const character = source.charAt(index);
      if (/\s/.test(character)) continue;
      return character === ':' || character === '=';
    }
    return false;
  };
  // Only alias assignment candidates. A long keyword-bearing value continuation
  // without a delimiter must remain part of the preceding value and be redacted.
  // With encoded quotes, raw quote pairs can join one scalar's closing quote to
  // the next scalar and misclassify both as a key. Normalize that path first.
  const quoted = text.includes('&')
    ? text
    : text.replace(/"[^"\r\n]*"|'[^'\r\n]*'/g, (name, offset: number) => {
        const quote = name.charAt(0) as '"' | "'";
        return !opensScalar(text, offset) &&
          candidate(name.slice(1, -1)) &&
          assignmentTail(text, offset + name.length, quote)
          ? `${quote}${alias(name.slice(1, -1))}${quote}`
          : name;
      });
  let result: string;
  const namesPattern = /(?:[A-Za-z0-9_.-]|\\+[_.-])+/g;
  if (!quoted.includes('&')) {
    result = quoted.replace(namesPattern, (name, offset: number) =>
      candidate(name) && assignmentTail(quoted, offset + name.length) ? alias(name) : name,
    );
  } else {
    // Locate names in the normalized view but replace their complete raw spans.
    // In particular, an entity's semicolon is never mistaken for a field boundary.
    const view = decodedSourceView(quoted);
    type Replacement = { start: number; end: number; value: string };
    const replacement = (start: number, end: number, quote?: string): Replacement | undefined => {
      // A preceding quoted value is not a name, even if its tail contains the
      // next encoded credential header. Validate the quoted name itself first.
      if (
        quote !== undefined &&
        (opensScalar(view.text, start) ||
          !CREDENTIAL_KEY_PATTERN.test(
            view.text.slice(start + 1, end - 1).replace(/\\+([_.-])/g, '$1'),
          ))
      ) {
        return undefined;
      }
      const delimiterAt = assignmentEnd(view.text, end, quote);
      if (delimiterAt === undefined) return undefined;
      const rawStart = view.starts[start]!;
      const rawEnd = view.starts[delimiterAt]!;
      const header = quoted.slice(rawStart, rawEnd).trimEnd();
      const decoded = view.text
        .slice(start, delimiterAt)
        .trimEnd()
        .replace(/\\+([_.-])/g, '$1');
      if (!candidate(header, decoded)) return undefined;
      return { start: rawStart, end: rawEnd, value: alias(header, decoded) };
    };
    // Include encoded outer quotes and every normalized header-tail unit, rather
    // than leaving a raw entity between the temporary name and its delimiter.
    const quotedReplacements: Replacement[] = [];
    const quotedPattern = /"[^"\r\n]*"|'[^'\r\n]*'/g;
    let match: RegExpExecArray | null;
    while ((match = quotedPattern.exec(view.text)) !== null) {
      const entry = replacement(match.index, quotedPattern.lastIndex, match[0].charAt(0));
      if (entry) quotedReplacements.push(entry);
    }
    let cursor = 0;
    result = '';
    let quotedIndex = 0;
    const apply = (entry: Replacement): void => {
      result += quoted.slice(cursor, entry.start) + entry.value;
      cursor = entry.end;
    };
    while ((match = namesPattern.exec(view.text)) !== null) {
      const start = view.starts[match.index]!;
      while (quotedReplacements[quotedIndex] && quotedReplacements[quotedIndex]!.end <= start) {
        apply(quotedReplacements[quotedIndex++]!);
      }
      if (start < cursor) continue;
      const nextQuoted = quotedReplacements[quotedIndex];
      if (nextQuoted && start >= nextQuoted.start && start < nextQuoted.end) continue;
      const entry = replacement(match.index, namesPattern.lastIndex);
      if (entry) apply(entry);
    }
    while (quotedReplacements[quotedIndex]) apply(quotedReplacements[quotedIndex++]!);
    result += quoted.slice(cursor);
  }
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
 * Redact complete literal scalars here as well, so credential-shaped text inside a
 * preceding value cannot later be mistaken for a quoted key with a malformed tail.
 * Keep the existing scalar suffix/next-assignment rules by replacing just the quoted
 * value with a literal quoted marker before those rules run. Do not decode prose or
 * code globally. An opening encoded quote without a close consumes the bounded tail.
 */
function redactQuotedScalarValues(text: string): string {
  const assignments = new RegExp(COMPOSITE_ASSIGNMENT_PATTERN.source, 'gi');
  const unitAt = decodedUnitReader(text);
  let matchingQuotes: Map<number, number> | undefined;
  const matchingQuoteEnd = (opening: number): number | undefined => {
    if (!matchingQuotes) {
      matchingQuotes = new Map();
      const previous = new Map<string, number>();
      let escaped = false;
      for (let index = 0; index < text.length;) {
        const unit = unitAt(index);
        const end = index + unit.length;
        if (unit.value !== '') {
          if (escaped) escaped = false;
          else if (unit.value === '\\') escaped = true;
          else if (unit.value === '"' || unit.value === "'") {
            const spelling = text.slice(index, end);
            const prior = previous.get(spelling);
            if (prior !== undefined) matchingQuotes.set(prior, end);
            previous.set(spelling, index);
          }
        }
        index = end;
      }
    }
    return matchingQuotes.get(opening);
  };
  const followingField =
    /(?:\s*[,;]\s*|\s+)(?:"[^"\r\n]{1,500}"|'[^'\r\n]{1,500}'|(?:[A-Za-z0-9_.\-\uE000\uE001]|\\[_.-]){1,1100})\s*[:=]\s*/y;
  const hasEntities = text.includes('&');
  let fieldView: ReturnType<typeof decodedSourceView> | undefined;
  const fieldEnd = (after: number): number | undefined => {
    if (!hasEntities) {
      followingField.lastIndex = after;
      return followingField.test(text) ? followingField.lastIndex : undefined;
    }
    fieldView ??= decodedSourceView(text);
    // Map an exact raw boundary into the recognition-only view without rescanning
    // the prefix for every scalar. Ordinary encoded names are field names too.
    let low = 0;
    let high = fieldView.starts.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (fieldView.starts[middle]! < after) low = middle + 1;
      else high = middle;
    }
    followingField.lastIndex = low;
    if (!followingField.test(fieldView.text)) return undefined;
    let delimiter = followingField.lastIndex - 1;
    while (/\s/.test(fieldView.text.charAt(delimiter))) delimiter--;
    // This contract recognizes literal assignment delimiters, even when the
    // ordinary field's name or surrounding quotes need entity normalization.
    if (!/[:=]/.test(text.charAt(fieldView.starts[delimiter]!))) return undefined;
    return fieldView.starts[followingField.lastIndex] ?? text.length;
  };
  const quotedEnd = (start: number, quote: string): number | undefined => {
    let escaped = false;
    for (let end = start; end < text.length;) {
      const unit = unitAt(end);
      end += unit.length;
      if (unit.value === '') continue;
      if (escaped) escaped = false;
      else if (unit.value === '\\') escaped = true;
      else if (unit.value === quote) return end;
    }
    return undefined;
  };
  const visibleUnitAt = (start: number): { value: string; length: number } => {
    let unit = unitAt(start);
    while (start < text.length && unit.value === '') {
      start += unit.length;
      unit = unitAt(start);
    }
    return unit;
  };
  let result = '';
  let cursor = 0;
  while (assignments.exec(text) !== null) {
    const start = assignments.lastIndex;
    let valueStart = start;
    let opener = unitAt(valueStart);
    while (valueStart < text.length && (opener.value === '' || /^\s+$/.test(opener.value))) {
      valueStart += opener.length;
      opener = unitAt(valueStart);
    }
    if (opener.value !== '"' && opener.value !== "'") continue;
    let end = valueStart + opener.length;
    let escaped = false;
    let closed = false;
    let closingStart: number | undefined;
    let encoded = valueStart !== start || opener.length > 1;
    while (end < text.length) {
      const unit = unitAt(end);
      end += unit.length;
      encoded ||= unit.length > 1;
      if (unit.value === '') continue;
      if (escaped) escaped = false;
      else if (unit.value === '\\') escaped = true;
      else if (unit.value === opener.value) {
        closed = true;
        closingStart = end - unit.length;
        break;
      }
    }
    if (
      closed &&
      text.slice(valueStart, valueStart + opener.length) !== text.slice(closingStart, end)
    ) {
      // A different inner quote spelling cannot shorten an already complete
      // source envelope. Prefer its matching delimiter, except when that quote
      // belongs to a following well-formed field after a mixed-quote close.
      const matching = matchingQuoteEnd(valueStart);
      if (matching !== undefined && matching > end) {
        const matchingStart = matching - opener.length;
        let next = fieldEnd(end);
        let followingQuote = next !== undefined && matchingStart <= next;
        while (next !== undefined && !followingQuote) {
          const fieldOpener = unitAt(next);
          if (fieldOpener.value === '"' || fieldOpener.value === "'") {
            const fieldClose = quotedEnd(next + fieldOpener.length, fieldOpener.value);
            followingQuote = fieldClose !== undefined && matchingStart < fieldClose;
            if (followingQuote || fieldClose === undefined) break;
            next = fieldEnd(fieldClose);
            followingQuote = next !== undefined && matchingStart <= next;
          } else {
            let boundary = next;
            while (boundary < matchingStart) {
              const unit = unitAt(boundary);
              if (/^[\s,;"']/.test(unit.value)) break;
              boundary += unit.length;
            }
            // A quote attached to the unquoted value can still be the credential
            // envelope's closer. Once that field has ended, a later complete
            // quoted value/prose span belongs to the following ordinary material.
            if (boundary > next && boundary < matchingStart) {
              const subsequent = fieldEnd(boundary);
              if (subsequent !== undefined) {
                next = subsequent;
                followingQuote = matchingStart <= subsequent;
                continue;
              }
              const later = unitAt(matchingStart);
              const content = visibleUnitAt(matchingStart + later.length);
              const laterEnd = quotedEnd(matchingStart + later.length, later.value);
              // Padded prose can open with whitespace. A new assignment after
              // this quote instead identifies a complete credential closer.
              followingQuote =
                content.value !== '' &&
                fieldEnd(matching) === undefined &&
                laterEnd !== undefined &&
                (laterEnd === text.length || /^[\s,;.)\]}!?]/.test(visibleUnitAt(laterEnd).value));
            }
            break;
          }
        }
        if (!followingQuote) end = matching;
      }
    }
    // Malformed literal-only values keep their existing grammar. Complete values
    // are replaced as units before either later assignment matcher sees the text.
    if (!closed && !encoded) continue;
    // Keep an explicit next assignment outside the scalar even without a space
    // after its comma/semicolon; suffixes without a header retain existing rules.
    const boundary =
      /^[,;]\S/.test(text.slice(end, end + 2)) && fieldEnd(end) !== undefined ? ' ' : '';
    result += text.slice(cursor, start) + `"${REDACTED}"${boundary}`;
    cursor = end;
    // The completed scalar's closing quote cannot become the next key opener.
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

/** Keep a witness inside complete control-only flat spans until token recognition. */
function stripControlsForTokenScan(text: string): string {
  const normalized = stripControlCharacters(text);
  if (normalized === text) return text;
  const markers = /\*+|~+|`+/g;
  let marker: RegExpExecArray | null;
  let cursor = 0;
  let result = '';
  while ((marker = markers.exec(text)) !== null) {
    const opening = marker[0];
    if (opening.charAt(0) === '*' && opening.length > 3) continue;
    if (opening.charAt(0) === '~' && opening.length !== 2) continue;
    let end = markers.lastIndex;
    const start = end;
    while (end < text.length) {
      const character = String.fromCodePoint(text.codePointAt(end)!);
      if (stripControlCharacters(character) !== '') break;
      end += character.length;
    }
    if (end === start || !text.startsWith(opening, end)) continue;
    result += stripControlCharacters(text.slice(cursor, start)) + '\u200b' + opening;
    cursor = end + opening.length;
    markers.lastIndex = cursor;
  }
  return cursor === 0 ? normalized : result + stripControlCharacters(text.slice(cursor));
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
  let text = stripControlCharacters(redactInstallationTokens(input, cutAt));
  for (const [pattern, replacement] of PRE_PATTERNS) text = text.replace(pattern, replacement);
  if (!CREDENTIAL_KEY_PATTERN.test(text) && !text.includes('&')) return text;
  const names = aliasOverlongCredentialKeys(text);
  text = redactCompositeValues(redactQuotedScalarValues(names.text));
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
  // Apply the parser's actual source cutoff before Markdown can discard trailing
  // whitespace or reference definitions. Relocating that cutoff to rendered text
  // would falsely mark a separated, complete short token as an input fragment.
  const tokens = markdown.parse(
    oversized ? redactInstallationTokens(bounded, bounded.length) : bounded,
    {},
  );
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
  text = stripControlsForTokenScan(text.replace(/\r\n?/g, '\n'));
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
  // Both source cutoffs were handled before lossy parsing. A new end produced by
  // markup removal is not evidence that the preceding token was itself cut.
  text = redactCredentials(text);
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
