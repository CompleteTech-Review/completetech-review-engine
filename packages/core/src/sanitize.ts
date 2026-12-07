import MarkdownIt from 'markdown-it';

export const DEFAULT_PUBLISHED_TEXT_LIMIT = 4000;
export const MAX_PUBLISHED_TEXT_LIMIT = 65535;

export interface SanitizePublishedTextOptions {
  readonly maxLength?: number;
  /** Collapse line breaks for table cells. */
  readonly singleLine?: boolean;
}

const REDACTED = '[REDACTED]';
// `_` is a regex word character, so `\b` would miss shapes inside `_`/`__` emphasis.
const PRE_PATTERNS: readonly (readonly [RegExp, string])[] = [
  [
    /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/gi,
    REDACTED,
  ],
  [
    /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb|rediss?|amqps?|mssql|sqlserver|cockroachdb)(?:\+[a-z0-9]+)?(?:\+srv)?:\/\/[^\s]+/gi,
    REDACTED,
  ],
  // `ghs_` and flat-span legacy shapes are handled earlier by redactTokenShapes; keep
  // the raw legacy patterns as a fast safety net after normalization as well.
  [/(?<![A-Za-z0-9])gh[pour]_[A-Za-z0-9]{20,}(?![A-Za-z0-9])/g, REDACTED],
  [/(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}(?![A-Za-z0-9_])/g, REDACTED],
  [/(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])/g, REDACTED],
  [/(?<![A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9])/g, REDACTED],
  [/\bBearer\s+(?!-->)(?:(?!-->)[A-Za-z0-9._~+/-])+=*/gi, `Bearer ${REDACTED}`],
];

interface TokenShapeSpec {
  readonly prefix: string;
  readonly bodyChar: RegExp;
  readonly literalBody: RegExp;
  readonly minLength: number;
  readonly maxLength: number;
  readonly cutAware: boolean;
  readonly trailingForbidden?: RegExp;
}

const TOKEN_SHAPES: readonly TokenShapeSpec[] = [
  {
    prefix: 'ghs_',
    bodyChar: /^[A-Za-z0-9_.-]$/,
    literalBody: /[A-Za-z0-9_.-]+/y,
    minLength: 20,
    maxLength: Infinity,
    cutAware: true,
  },
  ...(['ghp_', 'gho_', 'ghu_', 'ghr_'] as const).map((prefix) => ({
    prefix,
    bodyChar: /^[A-Za-z0-9]$/,
    literalBody: /[A-Za-z0-9]+/y,
    minLength: 20,
    maxLength: Infinity,
    cutAware: false,
    trailingForbidden: /[A-Za-z0-9]/,
  })),
  {
    prefix: 'github_pat_',
    bodyChar: /^[A-Za-z0-9_]$/,
    literalBody: /[A-Za-z0-9_]+/y,
    minLength: 20,
    maxLength: Infinity,
    cutAware: false,
    trailingForbidden: /[A-Za-z0-9_]/,
  },
  {
    prefix: 'AKIA',
    bodyChar: /^[0-9A-Z]$/,
    literalBody: /[0-9A-Z]+/y,
    minLength: 16,
    maxLength: 16,
    cutAware: false,
    trailingForbidden: /[A-Za-z0-9]/,
  },
  ...(['xoxb-', 'xoxa-', 'xoxp-', 'xoxr-', 'xoxs-'] as const).map((prefix) => ({
    prefix,
    bodyChar: /^[A-Za-z0-9-]$/,
    literalBody: /[A-Za-z0-9-]+/y,
    minLength: 10,
    maxLength: Infinity,
    cutAware: false,
    trailingForbidden: /[A-Za-z0-9]/,
  })),
];

const TOKEN_SHAPES_BY_FIRST = new Map<string, readonly TokenShapeSpec[]>([
  ['g', TOKEN_SHAPES.filter((shape) => shape.prefix.startsWith('g'))],
  ['A', TOKEN_SHAPES.filter((shape) => shape.prefix.startsWith('A'))],
  ['x', TOKEN_SHAPES.filter((shape) => shape.prefix.startsWith('x'))],
]);

/**
 * Read complete installation-token (`ghs_`) and legacy (`gh[pour]_`, `github_pat_`,
 * `AKIA`, `xox[baprs]-`) shapes before raw redaction or Markdown decoding can erase a
 * prefix and leave a suffix (#1202, #1218). This is character recognition, not JWT
 * parsing. Encoded/escaped token characters and complete flat inline formatting spans
 * (both inside the prefix and across the body) remain associated with that prefix;
 * whitespace and unrelated fields stop it.
 */
function redactTokenShapes(text: string, cutAt?: number, points?: EnvelopePoint[]): string {
  // `_` is a word character, so `\b` would miss `_ghs_…_` emphasis and `__ghs_` runs.
  const prefixes = /(?<![A-Za-z0-9])[gAx]|&/g;
  const decodedUnitAt = decodedUnitReader(text);
  const formatting = /(?:\*{1,3}|~{2}|`+)/y;
  // Pair code runs once, in order, as CommonMark does: a run opens a span only if it
  // is not escaped and not already the closer of an earlier span, and no span crosses
  // its Markdown block or table cell. A token's closer is never reused as the opener of a
  // later span (which would absorb the separated prose in between).
  type CodeSpans = {
    closers: Map<number, number>;
    openers: Map<number, number>;
  };
  let codeSpans: CodeSpans | undefined;
  const codeSpanPairs = (): CodeSpans => {
    if (codeSpans) return codeSpans;
    const closers = new Map<number, number>();
    const openers = new Map<number, number>();
    const pieces = /`+/g;
    let runs: { index: number; length: number }[] = [];
    const pairBlock = (): void => {
      const byLength = new Map<number, number[]>();
      runs.forEach((run, position) => {
        const list = byLength.get(run.length);
        if (list) list.push(position);
        else byLength.set(run.length, [position]);
      });
      const pointers = new Map<number, number>();
      for (let position = 0; position < runs.length; position++) {
        let { index, length } = runs[position]!;
        let backslashes = 0;
        while (text.charAt(index - 1 - backslashes) === '\\') backslashes++;
        // An escaped backtick is literal; the rest of its run can still open a span.
        if (backslashes % 2 === 1) {
          index++;
          length--;
        }
        const list = byLength.get(length) ?? [];
        let pointer = pointers.get(length) ?? 0;
        while (pointer < list.length && list[pointer]! <= position) pointer++;
        pointers.set(length, pointer);
        if (pointer === list.length) continue;
        const closer = runs[list[pointer]!]!.index;
        closers.set(index, closer);
        openers.set(closer, index);
        position = list[pointer]!;
      }
      runs = [];
    };
    for (const range of sourceBlocks()) {
      const blockText = text.slice(range.start, range.end);
      pieces.lastIndex = 0;
      let piece: RegExpExecArray | null;
      while ((piece = pieces.exec(blockText)) !== null) {
        runs.push({ index: range.start + piece.index, length: piece[0].length });
      }
      pairBlock();
    }
    codeSpans = { closers, openers };
    return codeSpans;
  };
  let blockRanges:
    | {
        start: number;
        end: number;
        inline: boolean;
        quoteDepth: number;
        quotePrefixLimit: number;
      }[]
    | undefined;
  const inlineLineStarts = new Map<number, number>();
  const inlinePaddingStarts = new Map<number, number>();
  const sourceBlocks = (): NonNullable<typeof blockRanges> => {
    if (!blockRanges) {
      // Only the block lexer sees this bounded source, to retain source positions.
      // No inline expansion or rendering occurs here. A heading, list or table
      // cell cannot lend a complete or unfinished opener to a different block.
      const source = text.slice(0, cutAt);
      const lines = [0];
      for (let index = 0; index < source.length; index++) {
        if (source.charAt(index) === '\n') lines.push(index + 1);
      }
      const blocks: ReturnType<typeof markdown.parse> = [];
      markdown.block.parse(source, markdown, {}, blocks);
      // At a proven cut, a final empty quote/list continuation line can disappear
      // from the inline token. One synthetic ordinary character reveals only its
      // removed prefix; it never contributes code runs, token characters or output.
      const mappingSource = cutAt === undefined ? source : source + 'x';
      const mappingBlocks = cutAt === undefined ? blocks : [];
      if (cutAt !== undefined) markdown.block.parse(mappingSource, markdown, {}, mappingBlocks);
      for (const block of mappingBlocks) {
        if (block.type !== 'inline' || !block.map) continue;
        // Block parsing removes quote/list continuation prefixes before inline
        // code parsing. Retain that raw-to-content boundary for edge padding;
        // meaningful leading spaces in the content must not become transparent.
        const contentLines = block.content.split('\n');
        for (let offset = 1; offset < contentLines.length; offset++) {
          const lineStart = lines[block.map[0] + offset] ?? mappingSource.length;
          let lineEnd = lines[block.map[0] + offset + 1] ?? mappingSource.length;
          if (mappingSource.charAt(lineEnd - 1) === '\n') lineEnd--;
          const rawLine = mappingSource.slice(lineStart, lineEnd);
          const contentLine = contentLines[offset]!;
          const contentStart = rawLine.lastIndexOf(contentLine);
          if (
            contentStart >= 0 &&
            lineStart + contentStart <= source.length &&
            /^[ \t]*$/.test(rawLine.slice(contentStart + contentLine.length))
          ) {
            inlineLineStarts.set(lineStart, lineStart + contentStart);
            inlinePaddingStarts.set(lineStart + contentStart, lineStart - 1);
          }
        }
      }
      blockRanges = [];
      const quotePrefixLimits: number[] = [];
      for (const block of blocks) {
        if (block.type === 'blockquote_close') quotePrefixLimits.pop();
        if (block.type === 'blockquote_open' && block.map) {
          const lineStart = lines[block.map[0]] ?? source.length;
          const lineEnd = lines[block.map[0] + 1] ?? source.length;
          let quote = lineStart - 1;
          for (let depth = 0; depth <= quotePrefixLimits.length; depth++) {
            quote = source.indexOf('>', quote + 1);
            if (quote < 0 || quote >= lineEnd) break;
          }
          let columns = 0;
          if (quote >= lineStart && quote < lineEnd) {
            for (const character of source.slice(lineStart, quote)) {
              columns += character === '\t' ? 4 - (columns % 4) : 1;
            }
          }
          // A continuation can indent each active quote by up to three columns.
          quotePrefixLimits.push(columns + 3 * (quotePrefixLimits.length + 1));
        }
        if (
          !block.map ||
          !['inline', 'tr_open', 'fence', 'code_block', 'html_block'].includes(block.type)
        )
          continue;
        let start = lines[block.map[0]] ?? source.length;
        const end = lines[block.map[1]] ?? source.length;
        const inline = block.type === 'inline' || block.type === 'tr_open';
        const quoteDepth = quotePrefixLimits.length;
        const quotePrefixLimit = quotePrefixLimits.at(-1) ?? 0;
        if (block.type === 'tr_open') {
          // Table-cell inline tokens have no line map. Split their mapped row at
          // the same unescaped pipes as the block lexer, retaining raw offsets.
          for (let index = start; index < end; index++) {
            if (source.charAt(index) === '|' && source.charAt(index - 1) !== '\\') {
              if (start < index)
                blockRanges.push({ start, end: index, inline, quoteDepth, quotePrefixLimit });
              start = index + 1;
            }
          }
        }
        if (start < end) blockRanges.push({ start, end, inline, quoteDepth, quotePrefixLimit });
      }
    }
    return blockRanges;
  };
  const codePaddingEnd = (start: number): number | undefined => {
    if (text.charAt(start) === ' ') return start + 1;
    if (text.charAt(start) !== '\n') return undefined;
    const ranges = sourceBlocks();
    if (cutAt !== undefined) {
      const tail = text.slice(start + 1, cutAt);
      const range = /^[ \t>]*$/.test(tail)
        ? ranges.find(
            ({ start: first, end, inline, quoteDepth }) =>
              inline && quoteDepth > 0 && first <= start && start < end,
          )
        : undefined;
      if (range && tail.length <= range.quotePrefixLimit) {
        let quotes = 0;
        let columns = 0;
        for (const character of tail) {
          if (character === '>') quotes++;
          columns += character === '\t' ? 4 - (columns % 4) : 1;
        }
        // A real cut can end before a still-missing container marker. Retained
        // indentation then cannot prove a separator from this padded code span.
        // Once all quote markers are present, actual extra spaces stay meaningful.
        if (quotes < range.quoteDepth && columns <= range.quotePrefixLimit) return cutAt;
      }
    }
    return inlineLineStarts.get(start + 1) ?? start + 1;
  };
  const codePaddingStart = (end: number): number | undefined => {
    sourceBlocks();
    return (
      inlinePaddingStarts.get(end) ?? (/[ \n]/.test(text.charAt(end - 1)) ? end - 1 : undefined)
    );
  };
  const cutoffOpeners = new Map<number, { opening: number; width: number }[]>();
  const unfinishedCodeAtCut = (prefixStart: number, retainedWidth: number): boolean => {
    const range = sourceBlocks().find(
      ({ start, end, inline }) => inline && start <= prefixStart && prefixStart < end,
    );
    if (!range) return false;
    let unfinished = cutoffOpeners.get(range.start);
    if (!unfinished) {
      unfinished = [];
      const runs: { index: number; width: number }[] = [];
      const markers = /`+/g;
      const blockText = text.slice(range.start, range.end);
      let marker: RegExpExecArray | null;
      while ((marker = markers.exec(blockText)) !== null) {
        const index = range.start + marker.index;
        // The final retained run can be only a prefix of a wider closer. It must
        // not pair with an unrelated shorter opener and hide the actual opener.
        if (index + marker[0].length === cutAt) continue;
        runs.push({ index, width: marker[0].length });
      }
      const byWidth = new Map<number, number[]>();
      runs.forEach((run, position) => {
        const positions = byWidth.get(run.width);
        if (positions) positions.push(position);
        else byWidth.set(run.width, [position]);
      });
      const pointers = new Map<number, number>();
      for (let position = 0; position < runs.length; position++) {
        let { index, width } = runs[position]!;
        let escapes = 0;
        while (index - 1 - escapes >= range.start && text.charAt(index - 1 - escapes) === '\\') {
          escapes++;
        }
        if (escapes % 2 === 1) {
          index++;
          width--;
        }
        const positions = byWidth.get(width) ?? [];
        let pointer = pointers.get(width) ?? 0;
        while (pointer < positions.length && positions[pointer]! <= position) pointer++;
        pointers.set(width, pointer);
        if (pointer < positions.length) position = positions[pointer]!;
        else if (width > 0 && /[ \n]/.test(text.charAt(index + width))) {
          unfinished.push({ opening: index, width });
        }
      }
      cutoffOpeners.set(range.start, unfinished);
    }
    return unfinished.some(({ opening, width }) => opening < prefixStart && width > retainedWidth);
  };
  let rawCodeRuns: Map<number, number[]> | undefined;
  const tokenCodeCloser = (opening: number, width: number): number | undefined => {
    const paired = codeSpanPairs().closers.get(opening);
    if (paired !== undefined) return paired;
    // A flat span immediately after token characters remains conservatively
    // associated when its newline-prefixed closer looks like a fenced-block start.
    // This fallback must never establish an enclosing opener for a later token.
    if (width < 3 || !/[ \n]/.test(text.charAt(opening + width))) return undefined;
    if (!rawCodeRuns) {
      rawCodeRuns = new Map();
      const markers = /`+/g;
      let marker: RegExpExecArray | null;
      while ((marker = markers.exec(text)) !== null) {
        const positions = rawCodeRuns.get(marker[0].length);
        if (positions) positions.push(marker.index);
        else rawCodeRuns.set(marker[0].length, [marker.index]);
      }
    }
    const positions = rawCodeRuns.get(width) ?? [];
    let low = 0;
    let high = positions.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (positions[middle]! <= opening) low = middle + 1;
      else high = middle;
    }
    const closer = positions[low];
    return closer !== undefined && text.charAt(closer - 1) === '\n' ? closer : undefined;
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
      // Entity reductions cannot start before the first ampersand. Keep its
      // entire suffix (composed entities can have long raw spans), but avoid
      // building source maps for an unrelated, potentially long ASCII prefix.
      const viewStart = text.indexOf('&');
      cutView = decodedSourceView(text.slice(viewStart, cutAt));
      cutPositions = new Map();
      cutView.starts.forEach((start, position) => {
        const rawStart = viewStart + start;
        if (!cutPositions!.has(rawStart)) cutPositions!.set(rawStart, position);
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
  const unitAt = (
    index: number,
    allowCut: boolean,
  ): { value: string; length: number } | undefined => {
    const unit = rawUnitAt(index);
    if (!unit && allowCut && partialEntityAtCut(index))
      return { value: '', length: cutAt! - index };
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
    if (allowCut && cutAt !== undefined && (end === cutAt || partialEntityAtCut(end))) {
      return { value: '', length: cutAt - index };
    }
    return escaped && /^[_.-]$/.test(escaped.value)
      ? { value: escaped.value, length: end - index + escaped.length }
      : undefined;
  };
  const isAllowedBody = (value: string, allowed: RegExp): boolean => {
    for (let i = 0; i < value.length; i++) {
      if (!allowed.test(value.charAt(i))) return false;
    }
    return true;
  };
  const bodyUnitAt = (
    index: number,
    spec: TokenShapeSpec,
  ): { value: string; length: number } | undefined => {
    const unit = unitAt(index, spec.cutAware);
    if (!unit) return undefined;
    return unit.value === '' || isAllowedBody(unit.value, spec.bodyChar) ? unit : undefined;
  };
  let result = '';
  let cursor = 0;
  // Ascending [start, end) pairs of raw input replaced by REDACTED.
  const redactions: number[] = [];
  const edits: [number, number, number][] = [];
  const redactedAt = (index: number): boolean => {
    let low = 0;
    let high = redactions.length / 2;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (redactions[2 * middle + 1]! <= index) low = middle + 1;
      else high = middle;
    }
    return low < redactions.length / 2 && redactions[2 * low]! <= index;
  };
  interface OpenPrefixSpan {
    readonly marker: string;
    readonly start: number;
    readonly codeClose?: number;
    readonly fromBeforePrefix: boolean;
  }
  const leadingPrefixSpan = (index: number): OpenPrefixSpan | undefined => {
    if (index <= cursor) return undefined;
    const prev = text.charAt(index - 1);
    if (prev !== '*' && prev !== '~' && prev !== '`') return undefined;
    let openStart = index - 1;
    while (openStart > cursor && text.charAt(openStart - 1) === prev) openStart--;
    let backslashes = 0;
    while (openStart - 1 - backslashes >= 0 && text.charAt(openStart - 1 - backslashes) === '\\') {
      backslashes++;
    }
    if (backslashes % 2 === 1) openStart++;
    const length = index - openStart;
    if (length === 0) return undefined;
    if (prev === '*') {
      if (length > 3) return undefined;
      return { marker: '*'.repeat(length), start: openStart, fromBeforePrefix: true };
    }
    if (prev === '~') {
      if (length !== 2) return undefined;
      return { marker: '~~', start: openStart, fromBeforePrefix: true };
    }
    const codeClose = codeSpanPairs().closers.get(openStart);
    if (codeClose === undefined) return undefined;
    return { marker: '`'.repeat(length), start: openStart, codeClose, fromBeforePrefix: true };
  };
  const closesPrefixSpan = (span: OpenPrefixSpan, position: number): boolean =>
    span.codeClose !== undefined
      ? position === span.codeClose
      : text.startsWith(span.marker, position);
  let prefix: RegExpExecArray | null;
  while ((prefix = prefixes.exec(text)) !== null) {
    if (prefix[0] === '&') {
      if (/[A-Za-z0-9]/.test(text.charAt(prefix.index - 1))) continue;
    } else {
      // Fast 1-character rejection for ordinary prose words starting with g/A/x.
      const next = text.charCodeAt(prefix.index + 1);
      if (
        (prefix[0] === 'g' &&
          next !== 0x68 &&
          next !== 0x69 &&
          next !== 0x26 &&
          next !== 0x5c &&
          next !== 0x2a &&
          next !== 0x7e &&
          next !== 0x60 &&
          next < 0x80 &&
          next >= 0x20) ||
        (prefix[0] === 'A' &&
          next !== 0x4b &&
          next !== 0x26 &&
          next !== 0x5c &&
          next !== 0x2a &&
          next !== 0x7e &&
          next !== 0x60 &&
          next < 0x80 &&
          next >= 0x20) ||
        (prefix[0] === 'x' &&
          next !== 0x6f &&
          next !== 0x26 &&
          next !== 0x5c &&
          next !== 0x2a &&
          next !== 0x7e &&
          next !== 0x60 &&
          next < 0x80 &&
          next >= 0x20)
      ) {
        continue;
      }
    }
    const first = unitAt(prefix.index, false);
    const candidates = first ? TOKEN_SHAPES_BY_FIRST.get(first.value) : undefined;
    if (!candidates) continue;
    let end = prefix.index + first!.length;
    let openSpan = leadingPrefixSpan(prefix.index);
    let absorbedLeadingStart: number | undefined;
    let active: readonly TokenShapeSpec[] = candidates;
    let matchedSpec: TokenShapeSpec | undefined;
    let posInPrefix = 1;
    while (active.length > 0) {
      const done = active.find((spec) => spec.prefix.length === posInPrefix);
      if (done) {
        matchedSpec = done;
        break;
      }
      while (end < text.length) {
        if (openSpan !== undefined && closesPrefixSpan(openSpan, end)) {
          end += openSpan.marker.length;
          if (openSpan.fromBeforePrefix) absorbedLeadingStart = openSpan.start;
          openSpan = undefined;
          continue;
        }
        if (openSpan === undefined) {
          formatting.lastIndex = end;
          const fm = formatting.exec(text)?.[0];
          if (fm) {
            if (fm.charAt(0) === '`') {
              const codeClose = codeSpanPairs().closers.get(end);
              if (codeClose !== undefined) {
                openSpan = { marker: fm, start: end, codeClose, fromBeforePrefix: false };
                end += fm.length;
                continue;
              }
            } else {
              openSpan = { marker: fm, start: end, fromBeforePrefix: false };
              end += fm.length;
              continue;
            }
          }
        }
        const control = unitAt(end, false);
        if (control?.value === '') {
          end += control.length;
          continue;
        }
        break;
      }
      const nextUnit = unitAt(end, false);
      if (!nextUnit || nextUnit.value.length !== 1) break;
      const ch = nextUnit.value;
      active = active.filter((spec) => spec.prefix.charAt(posInPrefix) === ch);
      if (active.length === 0) break;
      end += nextUnit.length;
      posInPrefix++;
    }
    if (!matchedSpec) continue;
    // Consume an immediate closer of a prefix formatting span (e.g. `ghs*_*BODY`, `**AKIA**BODY`),
    // keeping outer emphasis (`**token**`) intact if no body characters follow it.
    while (end < text.length && openSpan !== undefined && closesPrefixSpan(openSpan, end)) {
      end += openSpan.marker.length;
      if (openSpan.fromBeforePrefix) absorbedLeadingStart = openSpan.start;
      openSpan = undefined;
    }
    const spec = matchedSpec;
    const specCutAt = spec.cutAware ? cutAt : undefined;
    let characters = 0;
    // The code span enclosing the prefix, once the token reaches and consumes its closer.
    let enclosing: { opening: number; width: number; padded?: boolean } | undefined;
    // Re-emit a code opener absorbed with only the first word of the following span.
    let reopen = '';
    while (end < text.length) {
      if (openSpan !== undefined && closesPrefixSpan(openSpan, end)) {
        if (openSpan.fromBeforePrefix && openSpan.codeClose === undefined) {
          // Only absorb leading emphasis (`**ghs_AB**CDEF`) if more token characters
          // continue after the closer; keep whole-token emphasis (`**ghs_BODY**`) intact.
          const afterClose = end + openSpan.marker.length;
          if (!bodyUnitAt(afterClose, spec)) {
            break;
          }
        }
        end += openSpan.marker.length;
        if (openSpan.fromBeforePrefix && openSpan.codeClose !== undefined) {
          absorbedLeadingStart = openSpan.start;
        }
        openSpan = undefined;
        continue;
      }
      spec.literalBody.lastIndex = end;
      const literal = spec.literalBody.exec(text);
      if (literal) {
        characters += literal[0].length;
        end = spec.literalBody.lastIndex;
        continue;
      }
      const unit = bodyUnitAt(end, spec);
      if (unit) {
        characters += unit.value.length;
        end += unit.length;
        continue;
      }
      if (spec.cutAware) {
        const paddingEnd = codePaddingEnd(end);
        if (
          specCutAt !== undefined &&
          paddingEnd !== undefined &&
          paddingEnd <= specCutAt &&
          /^`*$/.test(text.slice(paddingEnd, specCutAt))
        ) {
          // A real cut can retain only closing padding or part of a wider closer.
          // Only an unmatched padded opener in this inline block can make that single
          // space/newline transparent; actual separators and uncut short shapes stay.
          const retainedWidth = specCutAt - paddingEnd;
          if (unfinishedCodeAtCut(prefix.index, retainedWidth)) {
            end = specCutAt;
            break;
          }
        }
        // A single edge space/newline disappears only when this token's enclosing
        // code span also starts with padding. Consume it with the proven closer so
        // its adjacent body tail stays associated before the prefix is redacted.
        if (paddingEnd !== undefined && text.charAt(paddingEnd) === '`') {
          const opening = codeSpanPairs().openers.get(paddingEnd);
          if (opening !== undefined && opening < prefix.index) {
            formatting.lastIndex = paddingEnd;
            const width = formatting.exec(text)![0].length;
            if (/[ \n]/.test(text.charAt(opening + width))) {
              enclosing = { opening, width, padded: true };
              end = paddingEnd + width;
              continue;
            }
          }
        }
      }
      formatting.lastIndex = end;
      const marker = formatting.exec(text)?.[0];
      if (!marker) {
        // One tilde can be the retained prefix of the supported two-tilde marker.
        if (specCutAt !== undefined && text.slice(end, specCutAt) === '~') end = specCutAt;
        break;
      }
      const code = marker.charAt(0) === '`';
      const opening = code ? codeSpanPairs().openers.get(end) : undefined;
      if (opening !== undefined && opening < prefix.index) {
        // The token began inside this span: consume its closer, then continue only
        // through token characters or flat spans that immediately follow it.
        enclosing = { opening, width: marker.length };
        end += marker.length;
        continue;
      }
      const markerStart = end;
      let close = end + marker.length;
      let trimmedEnd: number | undefined;
      const codeClose = code ? tokenCodeCloser(end, marker.length) : undefined;
      const closesAt = (position: number): boolean =>
        code ? position === codeClose : text.startsWith(marker, position);
      const openingPaddingEnd = code ? codePaddingEnd(close) : undefined;
      if (openingPaddingEnd !== undefined) {
        const closingPaddingStart =
          codeClose === undefined ? undefined : codePaddingStart(codeClose);
        const padded = closingPaddingStart !== undefined;
        // CommonMark turns newlines into spaces and trims one space at each edge.
        // A known cut may have removed the closer and its trailing padding.
        if (padded || (codeClose === undefined && specCutAt !== undefined)) {
          close = openingPaddingEnd;
          if (padded) trimmedEnd = closingPaddingStart;
        }
      }
      const contentStart = close;
      let formattedCharacters = 0;
      while (close < text.length && close !== trimmedEnd && !closesAt(close)) {
        // Supported formatting markers and trimmed code padding cannot occur
        // inside this exact ASCII class; their boundaries remain authoritative.
        spec.literalBody.lastIndex = close;
        const literal = spec.literalBody.exec(text);
        if (literal) {
          formattedCharacters += literal[0].length;
          close = spec.literalBody.lastIndex;
          continue;
        }
        const inner = bodyUnitAt(close, spec);
        if (!inner) break;
        formattedCharacters += inner.value.length;
        close += inner.length;
      }
      // A span containing only removable controls becomes transparent. Its raw
      // input still advances the scan, but it contributes no token characters.
      if (close === contentStart) {
        // The cut may retain an opening marker (and normalized code padding),
        // while removing every body character that would follow it.
        if (specCutAt !== undefined && close === specCutAt) end = specCutAt;
        break;
      }
      // How a flat span after token characters ends (first matching row wins):
      //   closed        matching closer reached   -> absorb span + closer, keep scanning
      //   cut           known source cut removed  -> absorb through cutAt, stop
      //                 or split the closer
      //   separated     next char is not a token  -> absorb the open span's body, stop
      //                 character (whitespace,
      //                 punctuation)
      //   end of input  no cut, nothing follows   -> same as separated
      //   otherwise     token character follows   -> stop before the marker
      const normalizedClose = trimmedEnd !== undefined && close === trimmedEnd;
      const closed = normalizedClose || closesAt(close);
      // A known raw-input cut can remove the closing formatting marker. Keep its
      // contiguous token characters private; do not extend past whitespace/prose.
      const partial = specCutAt === undefined ? undefined : text.slice(close, specCutAt);
      const partialPaddingEnd = code ? codePaddingEnd(close) : undefined;
      const codePartial =
        specCutAt !== undefined && partialPaddingEnd !== undefined && partialPaddingEnd <= specCutAt
          ? text.slice(partialPaddingEnd, specCutAt)
          : partial;
      // A code closer may follow one padding character. A cut after that pad, or
      // inside a shorter retained backtick run, has still removed the real closer.
      const codeCut =
        code &&
        codePartial !== undefined &&
        /^`*$/.test(codePartial) &&
        codePartial.length < marker.length;
      const cut =
        partial !== undefined &&
        (codeCut ||
          marker.startsWith(partial) ||
          partial === '\\' ||
          /^&(?:#(?:[xX][0-9a-fA-F]{0,6}|[0-9]{0,7})?|[A-Za-z][A-Za-z0-9]{0,31})?$/.test(partial));
      const boundary = markdown.utils.unescapeAll(text.slice(close, close + 34)).charAt(0);
      // The real end of input separates like whitespace; actual cuts are handled above.
      const separated = boundary === '' || !spec.bodyChar.test(boundary);
      if (!closed && !cut && !separated) break;
      characters += formattedCharacters;
      end = normalizedClose
        ? codeClose! + marker.length
        : closed
          ? close + marker.length
          : cut
            ? specCutAt!
            : close;
      // Punctuation inside a still-open span is a real token boundary. Do not
      // reinterpret a literal inner marker run as the start of a second span.
      if (!closed && !cut) {
        // Keep the rest of a paired code span inside a re-emitted opener (and its
        // trimmed padding) rather than publishing its closer as a stray backtick. An
        // untrimmed remainder that CommonMark would now edge-trim gets one sacrificial
        // space. Emphasis markers stay as they were: whether one opens is unknown here.
        if (codeClose !== undefined) {
          const rest = text.slice(close, codeClose);
          reopen =
            trimmedEnd === undefined && /^[ \n][\s\S]*[^ \n][\s\S]*[ \n]$/.test(rest)
              ? `${marker} `
              : text.slice(markerStart, contentStart);
        }
        break;
      }
    }
    // A formatting span opened strictly inside a prefix must close (or reach a cut).
    if (
      openSpan !== undefined &&
      !openSpan.fromBeforePrefix &&
      (specCutAt === undefined || end < specCutAt)
    ) {
      continue;
    }
    // A real input bound may remove the minimum-length suffix. Partial units and
    // opening markers above retain that provenance without inventing a boundary.
    if (characters < spec.minLength && (specCutAt === undefined || end < specCutAt)) continue;
    if (characters > spec.maxLength) continue;
    if (spec.trailingForbidden !== undefined && end < text.length) {
      let peek = end;
      let trailing = unitAt(peek, false);
      while (trailing?.value === '' && peek < text.length) {
        peek += trailing.length;
        trailing = unitAt(peek, false);
      }
      const nextChar = trailing ? trailing.value.charAt(0) : text.charAt(peek);
      if (nextChar !== '' && spec.trailingForbidden.test(nextChar)) continue;
    }
    let start =
      absorbedLeadingStart !== undefined && absorbedLeadingStart >= cursor
        ? absorbedLeadingStart
        : prefix.index;
    let kept = text.slice(cursor, start);
    let insertedTrimPadAt: number | undefined;
    if (enclosing) {
      // The token consumed this span's closer. Remove an opener immediately before the
      // prefix; otherwise close the span before the token so its earlier words stay
      // code, unless an earlier redaction in this span already replaced the opener.
      const { opening, width, padded } = enclosing;
      const content = text.slice(opening + width, prefix.index);
      if (content === '' || (padded && codePaddingEnd(opening + width) === prefix.index)) {
        if (opening >= cursor) {
          kept = text.slice(cursor, (start = opening));
        }
      } else if ((padded || !content.endsWith('`')) && !redactedAt(opening)) {
        if (padded) {
          // Keep the original leading trim and preserve all earlier content,
          // including its final separator and earlier redactions in this span.
          kept += ' ';
        } else {
          // The original span was not edge-trimmed (a token character precedes
          // its closer). Pad a shortened span that CommonMark would now trim.
          const trimmed = /^[ \n][\s\S]*[^ \n][\s\S]*[ \n]$/.test(content);
          if (trimmed && opening >= cursor) {
            kept = `${text.slice(cursor, opening + width)} ${content} `;
            insertedTrimPadAt = opening + width;
          }
        }
        kept += '`'.repeat(width);
      }
    }
    if (points !== undefined) {
      if (insertedTrimPadAt !== undefined) {
        edits.push([insertedTrimPadAt, insertedTrimPadAt, 1]);
        edits.push([
          prefix.index,
          end,
          kept.length - (prefix.index - cursor) - 1 + REDACTED.length + reopen.length,
        ]);
      } else {
        edits.push([start, end, kept.length - (start - cursor) + REDACTED.length + reopen.length]);
      }
    }
    result += kept + REDACTED + reopen;
    redactions.push(start, end);
    cursor = end;
    prefixes.lastIndex = end;
  }
  if (points !== undefined && edits.length > 0) moveEnvelopePoints(points, edits);
  return result + text.slice(cursor);
}

const CREDENTIAL_KEY_SOURCE =
  'password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url';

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
 * A small stack decodes newly exposed entities without rescanning the whole input:
 * each successful reduction consumes input and inspects at most 34 characters.
 * This view is used only for token recognition and is never published.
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

const CREDENTIAL_KEY_PATTERN = new RegExp(CREDENTIAL_KEY_SOURCE, 'i');
const ENCODED_ASSIGNMENT_DELIMITER_SOURCE = String.raw`(?:[:=]|\\[:=]|&(?:(?:amp|AMP|#0{0,5}38|#[xX]0{0,4}26);){0,4}(?:#(?:0*58|0*61|[xX]0*3[aAdD])|colon|equals);)`;
const ENCODED_ASSIGNMENT_DELIMITER = new RegExp(ENCODED_ASSIGNMENT_DELIMITER_SOURCE, 'iy');

function normalizedCredentialName(name: string): string {
  const decoded = name.includes('&') ? decodedSourceView(name).text : name;
  return stripControlCharacters(decoded).replace(/\\+([_.-])/g, '$1');
}

function isCredentialKeyChar(code: number): boolean {
  return (
    (code >= 0x30 && code <= 0x39) ||
    (code >= 0x41 && code <= 0x5a) ||
    (code >= 0x61 && code <= 0x7a) ||
    code === 0x5f ||
    code === 0x2e ||
    code === 0x2d
  );
}

/**
 * Scan a key run matching `(?:[A-Za-z0-9_.-]|\\+[_.-])+` starting at `start` in linear
 * time without regex backtracking (#1108).
 */
function scanKeyRunEnd(source: string, start: number): number {
  let pos = start;
  while (pos < source.length) {
    const code = source.charCodeAt(pos);
    if (isCredentialKeyChar(code)) {
      pos++;
      continue;
    }
    if (code === 0x5c) {
      let bsEnd = pos + 1;
      while (bsEnd < source.length && source.charCodeAt(bsEnd) === 0x5c) bsEnd++;
      if (bsEnd < source.length) {
        const next = source.charCodeAt(bsEnd);
        if (next === 0x5f || next === 0x2e || next === 0x2d) {
          pos = bsEnd + 1;
          continue;
        }
      }
    }
    break;
  }
  return pos;
}

interface ScannedKeyToken {
  readonly start: number;
  readonly end: number;
  readonly inner: string;
  readonly isFormatted: boolean;
}

/**
 * Strictly O(N) scanner for bare or inline-formatted (`*`, `**`, `***`, `~~`, `` `+ ``)
 * credential keys, avoiding unbounded backtick-run or backslash-run backtracking (#1108).
 */
function scanBareOrFormattedKeys(source: string): ScannedKeyToken[] {
  const tokens: ScannedKeyToken[] = [];
  let i = 0;
  while (i < source.length) {
    const code = source.charCodeAt(i);
    if (code === 0x2a || code === 0x7e || code === 0x60) {
      let runEnd = i + 1;
      while (runEnd < source.length && source.charCodeAt(runEnd) === code) runEnd++;
      const width = runEnd - i;
      const innerEnd = scanKeyRunEnd(source, runEnd);
      if (innerEnd > runEnd) {
        let closeEnd = innerEnd;
        while (closeEnd < source.length && source.charCodeAt(closeEnd) === code) closeEnd++;
        const closeWidth = closeEnd - innerEnd;
        const matchedWidth =
          code === 0x2a
            ? Math.min(width, closeWidth, 3)
            : code === 0x7e
              ? width >= 2 && closeWidth >= 2
                ? 2
                : 0
              : Math.min(width, closeWidth);
        if (matchedWidth > 0) {
          const tokenStart = runEnd - matchedWidth;
          const tokenEnd = innerEnd + matchedWidth;
          tokens.push({
            start: tokenStart,
            end: tokenEnd,
            inner: source.slice(runEnd, innerEnd),
            isFormatted: true,
          });
          i = tokenEnd;
          continue;
        }
      }
      i = runEnd;
      continue;
    }
    const keyEnd = scanKeyRunEnd(source, i);
    if (keyEnd > i) {
      tokens.push({
        start: i,
        end: keyEnd,
        inner: source.slice(i, keyEnd),
        isFormatted: false,
      });
      i = keyEnd;
      continue;
    }
    if (code === 0x5c) {
      while (i < source.length && source.charCodeAt(i) === 0x5c) i++;
      continue;
    }
    i++;
  }
  return tokens;
}

interface AliasedKeys {
  readonly text: string;
  readonly restore: (value: string, points?: EnvelopePoint[]) => string;
}

/**
 * Give overlong (>500-char flank), entity-encoded, backslash-escaped, or inline-formatted
 * credential keys (and encoded assignment delimiters) a short private alias before the
 * bounded assignment passes run (#1117, #1186). Preserves adjacent boundaries without
 * enlarging regex bounds or using global quote parity. Restores safe key spellings after
 * assignment redaction; zero `\uE000`/`\uE001` markers survive restoration (#1241).
 */
function aliasOverlongCredentialKeys(
  text: string,
  points?: EnvelopePoint[],
  aliasStandaloneFormatted = false,
): AliasedKeys {
  const noop: AliasedKeys = { text, restore: (value) => value };
  const hasAmp = text.includes('&');
  if (!hasAmp && !text.includes(':') && !text.includes('=')) return noop;
  if (!hasAmp && !CREDENTIAL_KEY_PATTERN.test(text)) return noop;

  const names: string[] = [];
  const makeAlias = (name: string, decodedName?: string, suffix = ''): string => {
    const decoded = /[&\\]/.test(name) ? (decodedName ?? normalizedCredentialName(name)) : name;
    const delim = Math.max(decoded.lastIndexOf(':'), decoded.lastIndexOf('='));
    const unsafe = delim >= 0 && CREDENTIAL_KEY_PATTERN.test(decoded.slice(0, delim));
    names.push(unsafe ? REDACTED : name);
    return `\uE000CTRNAME${names.length - 1}\uE001secret${suffix}`;
  };
  const assignmentDelimiterAt = (
    source: string,
    start: number,
    quote?: string,
  ): { start: number; end: number; normalized: ':' | '=' } | undefined => {
    let whitespaceOnly = quote === undefined;
    for (let index = start; index < source.length; index += 1) {
      const character = source.charAt(index);
      if (character === ':' || character === '=' || character === '&' || character === '\\') {
        ENCODED_ASSIGNMENT_DELIMITER.lastIndex = index;
        const match = ENCODED_ASSIGNMENT_DELIMITER.exec(source);
        if (match) {
          const rawDelim = match[0];
          const norm =
            rawDelim === ':' || rawDelim === '\\:' || /58|3[aA]|colon/i.test(rawDelim) ? ':' : '=';
          return { start: index, end: index + rawDelim.length, normalized: norm };
        }
      }
      if (character === quote) return undefined;
      if (character === '\r' || character === '\n') whitespaceOnly = true;
      if (!/\s/.test(character) && (whitespaceOnly || index - start >= 500)) return undefined;
    }
    return undefined;
  };
  const opensScalar = (source: string, start: number): boolean => {
    for (let index = start - 1; index >= 0; index--) {
      const character = source.charAt(index);
      if (/\s/.test(character)) continue;
      return character === ':' || character === '=';
    }
    return false;
  };
  const precededByFieldSeparator = (source: string, index: number): boolean => {
    for (let i = index - 1; i >= 0; i--) {
      const ch = source.charAt(i);
      if (ch === ' ' || ch === '\t') continue;
      return ch === ',' || ch === ';';
    }
    return false;
  };
  const needsKeyAlias = (
    raw: string,
    decoded: string,
    encodedDelim: boolean,
    adjacentField: boolean,
  ): boolean => {
    if (!CREDENTIAL_KEY_PATTERN.test(decoded)) return false;
    if (raw.length > 500) return true;
    // Only alias short (<=500) encoded/escaped/formatted keys or encoded delimiters in
    // pass 1 when a preceding `,`/`;` field could otherwise swallow the key before
    // Markdown decoding exposes it; pass 2 (`aliasStandaloneFormatted`) catches any
    // remaining standalone encoded/escaped/formatted keys (including on `html_block` lines).
    return (adjacentField || aliasStandaloneFormatted) && (encodedDelim || decoded !== raw);
  };

  type Replacement = { start: number; end: number; value: string };
  const replacements: Replacement[] = [];
  const makeOverlapChecker = (quotedCount: number): ((start: number, end: number) => boolean) => {
    let idx = 0;
    return (start: number, end: number): boolean => {
      while (idx < quotedCount && replacements[idx]!.end <= start) idx++;
      return idx < quotedCount && replacements[idx]!.start < end;
    };
  };

  if (!hasAmp) {
    // Pass 1: quoted overlong/escaped keys.
    const quotedPattern = /"[^"\r\n]*"|'[^'\r\n]*'/g;
    let match: RegExpExecArray | null;
    while ((match = quotedPattern.exec(text)) !== null) {
      const quote = match[0].charAt(0) as '"' | "'";
      if (opensScalar(text, match.index)) continue;
      const delim = assignmentDelimiterAt(text, quotedPattern.lastIndex, quote);
      if (!delim) continue;
      const body = match[0].slice(1, -1);
      const decoded = body.replace(/\\+([_.-])/g, '$1');
      const encodedDelim = delim.end - delim.start > 1;
      const adjacent = precededByFieldSeparator(text, match.index);
      if (!needsKeyAlias(body, decoded, encodedDelim, adjacent)) continue;
      if (encodedDelim) {
        const header = text.slice(match.index, delim.start);
        replacements.push({
          start: match.index,
          end: delim.end,
          value: makeAlias(header, decoded, delim.normalized),
        });
      } else {
        replacements.push({
          start: match.index + 1,
          end: quotedPattern.lastIndex - 1,
          value: makeAlias(body, decoded),
        });
      }
    }
    // Pass 2: bare overlong/escaped or inline-formatted keys (`**secret** =`, `api\_key =`, `A{501}secret =`).
    const overlapsQuoted = makeOverlapChecker(replacements.length);
    for (const token of scanBareOrFormattedKeys(text)) {
      const { start, end, inner, isFormatted } = token;
      if (overlapsQuoted(start, end)) continue;
      const decoded = inner.replace(/\\+([_.-])/g, '$1');
      const delim = assignmentDelimiterAt(text, end);
      if (!delim) continue;
      const encodedDelim = delim.end - delim.start > 1;
      const adjacent = precededByFieldSeparator(text, start);
      const rawToken = text.slice(start, end);
      if (
        !(isFormatted && (adjacent || aliasStandaloneFormatted)) &&
        !needsKeyAlias(rawToken, decoded, encodedDelim, adjacent)
      ) {
        continue;
      }
      if (!CREDENTIAL_KEY_PATTERN.test(decoded)) continue;
      if (encodedDelim) {
        replacements.push({
          start,
          end: delim.end,
          value: makeAlias(rawToken, decoded, delim.normalized),
        });
      } else {
        replacements.push({
          start,
          end,
          value: makeAlias(rawToken, decoded),
        });
      }
    }
  } else {
    const view = decodedSourceView(text);
    const quotedPattern = /"[^"\r\n]*"|'[^'\r\n]*'/g;
    let match: RegExpExecArray | null;
    while ((match = quotedPattern.exec(view.text)) !== null) {
      const quote = match[0].charAt(0);
      if (opensScalar(view.text, match.index)) continue;
      const body = match[0].slice(1, -1);
      const decodedBody = body.replace(/\\+([_.-])/g, '$1');
      if (!CREDENTIAL_KEY_PATTERN.test(decodedBody)) continue;
      const delim = assignmentDelimiterAt(view.text, quotedPattern.lastIndex, quote);
      if (!delim) continue;
      const rawStart = view.starts[match.index]!;
      const rawDelimStart = view.starts[delim.start]!;
      const rawDelimEnd = view.ends[delim.end - 1]!;
      const rawHeader = text.slice(rawStart, rawDelimStart).trimEnd();
      const encodedDelim =
        rawDelimEnd - rawDelimStart > 1 ||
        text.slice(rawDelimStart, rawDelimEnd) !== delim.normalized;
      const adjacent = precededByFieldSeparator(view.text, match.index);
      if (!needsKeyAlias(rawHeader, decodedBody, encodedDelim, adjacent)) continue;
      if (encodedDelim) {
        replacements.push({
          start: rawStart,
          end: rawDelimEnd,
          value: makeAlias(rawHeader, decodedBody, delim.normalized),
        });
      } else {
        const rawInnerStart = view.starts[match.index + 1]!;
        const rawInnerEnd = view.ends[quotedPattern.lastIndex - 2]!;
        const rawQuote = text.slice(rawStart, rawInnerStart);
        if (rawQuote === '"' || rawQuote === "'") {
          replacements.push({
            start: rawInnerStart,
            end: rawInnerEnd,
            value: makeAlias(text.slice(rawInnerStart, rawInnerEnd), decodedBody),
          });
        } else {
          replacements.push({
            start: rawStart,
            end: rawDelimStart,
            value: makeAlias(rawHeader, decodedBody),
          });
        }
      }
    }
    const overlapsQuoted = makeOverlapChecker(replacements.length);
    for (const token of scanBareOrFormattedKeys(view.text)) {
      const { start, end, inner, isFormatted } = token;
      const decoded = inner.replace(/\\+([_.-])/g, '$1');
      if (!CREDENTIAL_KEY_PATTERN.test(decoded)) continue;
      const delim = assignmentDelimiterAt(view.text, end);
      if (!delim) continue;
      const rawStart = view.starts[start]!;
      const rawEnd = view.ends[end - 1]!;
      const rawDelimStart = view.starts[delim.start]!;
      const rawDelimEnd = view.ends[delim.end - 1]!;
      if (overlapsQuoted(rawStart, rawDelimEnd)) continue;
      const rawKey = text.slice(rawStart, rawEnd);
      const encodedDelim =
        rawDelimEnd - rawDelimStart > 1 ||
        text.slice(rawDelimStart, rawDelimEnd) !== delim.normalized;
      const adjacent = precededByFieldSeparator(view.text, start);
      if (
        !(isFormatted && (adjacent || aliasStandaloneFormatted)) &&
        !needsKeyAlias(rawKey, decoded, encodedDelim, adjacent)
      ) {
        continue;
      }
      if (encodedDelim) {
        replacements.push({
          start: rawStart,
          end: rawDelimEnd,
          value: makeAlias(rawKey, decoded, delim.normalized),
        });
      } else {
        replacements.push({
          start: rawStart,
          end: rawEnd,
          value: makeAlias(rawKey, decoded),
        });
      }
    }
  }

  if (replacements.length === 0) return noop;
  replacements.sort((a, b) => a.start - b.start);
  let result = '';
  let cursor = 0;
  const edits: [number, number, number][] = [];
  for (const entry of replacements) {
    if (entry.start < cursor) continue;
    result += text.slice(cursor, entry.start) + entry.value;
    edits.push([entry.start, entry.end, entry.value.length]);
    cursor = entry.end;
  }
  result += text.slice(cursor);
  if (points !== undefined && edits.length > 0) moveEnvelopePoints(points, edits);
  return {
    text: result,
    restore: (value, restorePoints) =>
      replaceTracked(
        value,
        /\uE000CTRNAME(\d+)\uE001(?:secret)?/g,
        (_marker, index) => names[Number(index)] ?? REDACTED,
        restorePoints,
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

const BARE_ASSIGNMENT_HEADER = new RegExp(
  String.raw`\b([A-Za-z0-9_.-]{0,500}(?:${CREDENTIAL_KEY_SOURCE})[A-Za-z0-9_.-]{0,500})\s*[:=]\s*`,
  'gi',
);
const NEXT_CRED_KEY_AT = new RegExp(
  String.raw`[^\s:=]{0,500}(?:${CREDENTIAL_KEY_SOURCE})[^\s:=]{0,500}\s*[:=]`,
  'iy',
);
const QUOTED_PLACEHOLDER_AT = /\uE000CTRQK\d+\uE001/y;
const LITERAL_DOUBLE_QUOTED_AT = /"(?:[^"\\]|\\.)*"/y;
const LITERAL_SINGLE_QUOTED_AT = /'(?:[^'\\]|\\.)*'/y;

/**
 * Linear-time bare credential assignment redactor replacing the multi-delimiter lookahead
 * regex (#1108). Maintains monotonic pointers to the next credential keyword and next
 * delimiter so multi-delimiter inputs with dense commas/semicolons stay strictly O(N),
 * while preserving HTML comment terminators (`-->`) for removed-owner tracking (#1088).
 */
function redactBareAssignments(text: string, points?: EnvelopePoint[], postMarkup = false): string {
  if ((!text.includes(':') && !text.includes('=')) || !CREDENTIAL_KEY_PATTERN.test(text)) {
    return text;
  }
  const header = new RegExp(BARE_ASSIGNMENT_HEADER.source, 'gi');
  const kwScan = new RegExp(CREDENTIAL_KEY_SOURCE, 'gi');
  const wsOrDelimScan = /[\s:=]/g;
  let kwPos = -1;
  let kwSearchedTo = -1;
  const nextKeywordFrom = (pos: number): number => {
    if (kwSearchedTo >= pos) return kwPos;
    kwScan.lastIndex = pos;
    const match = kwScan.exec(text);
    kwPos = match ? match.index : -1;
    kwSearchedTo = match ? match.index : text.length;
    return kwPos;
  };
  let wsDelimPos = -1;
  let wsDelimSearchedTo = -1;
  let wsDelimEndsWithDelim = false;
  const nextWsDelimFrom = (pos: number): { pos: number; followedByDelim: boolean } => {
    if (wsDelimSearchedTo < pos) {
      wsOrDelimScan.lastIndex = pos;
      const match = wsOrDelimScan.exec(text);
      if (!match) {
        wsDelimPos = -1;
        wsDelimSearchedTo = text.length;
        wsDelimEndsWithDelim = false;
      } else {
        wsDelimPos = match.index;
        wsDelimSearchedTo = match.index;
        let p = match.index;
        while (p < text.length && /\s/.test(text.charAt(p))) p++;
        const ch = text.charAt(p);
        wsDelimEndsWithDelim = ch === ':' || ch === '=';
      }
    }
    return { pos: wsDelimPos, followedByDelim: wsDelimEndsWithDelim };
  };
  const isNextKeyAt = (pos: number): boolean => {
    QUOTED_PLACEHOLDER_AT.lastIndex = pos;
    if (QUOTED_PLACEHOLDER_AT.test(text)) return true;
    const nextKw = nextKeywordFrom(pos);
    if (nextKw < 0 || nextKw > pos + 500) return false;
    const { pos: wd, followedByDelim } = nextWsDelimFrom(pos);
    if (wd < 0 || !followedByDelim || wd - pos > 1100) return false;
    NEXT_CRED_KEY_AT.lastIndex = pos;
    return NEXT_CRED_KEY_AT.test(text);
  };
  const stopsAtSeparator = (pos: number): boolean => {
    let p = pos;
    while (p < text.length && /\s/.test(text.charAt(p))) p++;
    const sep = text.charAt(p);
    if (sep !== ',' && sep !== ';') return false;
    p++;
    while (p < text.length && /\s/.test(text.charAt(p))) p++;
    return isNextKeyAt(p);
  };

  const hasComment = !postMarkup && text.includes('<!--');
  const hasTag = !postMarkup && text.includes('<');
  const hasImage = !postMarkup && text.includes('![');
  const hasHref = text.includes('\\href') || text.includes('\\HREF') || /\\href/i.test(text);
  // Monotonic HTML comment span tracker so checking `insideHtmlComment` stays O(1) amortized.
  let commentStart = -1;
  let commentEnd = -1;
  let commentSearchedTo = -1;
  const insideHtmlComment = (index: number): boolean => {
    if (!hasComment) return false;
    while (commentSearchedTo <= index) {
      if (commentStart >= 0 && index < commentEnd) return true;
      const nextOpen = text.indexOf('<!--', Math.max(commentSearchedTo, 0));
      if (nextOpen < 0) {
        commentStart = -1;
        commentEnd = -1;
        commentSearchedTo = text.length + 1;
        return false;
      }
      commentStart = nextOpen;
      const nextClose = text.indexOf('-->', nextOpen + 4);
      commentEnd = nextClose < 0 ? text.length : nextClose + 3;
      commentSearchedTo = commentEnd;
      if (index < commentStart) return false;
      if (index < commentEnd) return true;
    }
    return commentStart >= 0 && index >= commentStart && index < commentEnd;
  };
  // Each helper below is invoked only at its matching closer (`>`, `]`, `}`) and scans
  // backward stopping at that same closer, so scans across the loop are disjoint: O(N) total.
  const insideHtmlTag = (index: number): boolean => {
    if (!hasTag) return false;
    for (let i = index - 1; i >= 0; i--) {
      const ch = text.charAt(i);
      if (ch === '>') return false;
      if (ch === '<') return /^<[A-Za-z]/.test(text.slice(i, i + 2));
    }
    return false;
  };
  let nextCloseParen = -2;
  let nextNewline = -2;
  const hasCloseParenOnLine = (from: number): boolean => {
    if (nextCloseParen === -2 || (nextCloseParen >= 0 && nextCloseParen < from)) {
      nextCloseParen = text.indexOf(')', from);
    }
    if (nextCloseParen < 0) return false;
    if (nextNewline === -2 || (nextNewline >= 0 && nextNewline < from)) {
      nextNewline = text.indexOf('\n', from);
    }
    return nextNewline < 0 || nextCloseParen < nextNewline;
  };
  const insideImageAlt = (index: number, valueStart: number): boolean => {
    if (!hasImage || !text.startsWith('](', valueStart)) return false;
    let found = false;
    for (let i = index - 1; i >= 0; i--) {
      const ch = text.charAt(i);
      if (ch === ']' || ch === '\n') return false;
      if (ch === '[' && i > 0 && text.charAt(i - 1) === '!') {
        found = true;
        break;
      }
    }
    return found && hasCloseParenOnLine(valueStart + 2);
  };
  const insideHrefDestination = (index: number, valueStart: number): boolean => {
    if (!hasHref || text.charAt(valueStart) !== '}') return false;
    let openBrace = -1;
    for (let i = index - 1; i >= 0; i--) {
      const ch = text.charAt(i);
      if (ch === '}' || ch === '\n') return false;
      if (ch === '{') {
        openBrace = i;
        break;
      }
    }
    if (openBrace < 5) return false;
    let p = openBrace - 1;
    while (p >= 0 && (text.charAt(p) === ' ' || text.charAt(p) === '\t')) p--;
    if (p < 4 || text.slice(p - 4, p + 1).toLowerCase() !== '\\href') return false;
    let q = valueStart + 1;
    while (q < text.length && (text.charAt(q) === ' ' || text.charAt(q) === '\t')) q++;
    if (text.charAt(q) !== '{') return false;
    for (let i = q + 1; i < text.length; i++) {
      const ch = text.charAt(i);
      if (ch === '{' || ch === '\n') return false;
      if (ch === '}') return true;
    }
    return false;
  };
  let result = '';
  let cursor = 0;
  const edits: [number, number, number][] = [];
  let match: RegExpExecArray | null;
  while ((match = header.exec(text)) !== null) {
    const key = match[1]!;
    const valueStart = header.lastIndex;
    if (valueStart >= text.length) break;
    const inComment = !postMarkup && insideHtmlComment(match.index);
    // Preserve parser-owned pending assignment headers inside HTML comments, HTML tag
    // attributes, Markdown image alt text, and `\href` destinations so owner removal and
    // continuation redaction handle them cleanly (#1088, ADR 0011).
    if (inComment && text.startsWith('-->', valueStart)) continue;
    let valueEnd = valueStart;
    const firstChar = text.charAt(valueStart);
    if (
      !postMarkup &&
      (firstChar === '"' || firstChar === "'") &&
      match.index > 0 &&
      text.charAt(match.index - 1) === firstChar &&
      text.charAt(valueStart + 1) === '>' &&
      insideHtmlTag(match.index)
    ) {
      continue;
    }
    if (!postMarkup && insideImageAlt(match.index, valueStart)) continue;
    if (insideHrefDestination(match.index, valueStart)) continue;
    let matchedQuoted = false;
    if (firstChar === '"' || firstChar === "'") {
      const qPattern = firstChar === '"' ? LITERAL_DOUBLE_QUOTED_AT : LITERAL_SINGLE_QUOTED_AT;
      qPattern.lastIndex = valueStart;
      const qMatch = qPattern.exec(text);
      if (qMatch) {
        matchedQuoted = true;
        valueEnd = qPattern.lastIndex;
        while (valueEnd < text.length && !/\s/.test(text.charAt(valueEnd))) {
          if (inComment && text.startsWith('-->', valueEnd)) break;
          if (stopsAtSeparator(valueEnd)) break;
          valueEnd++;
        }
      }
    }
    if (!matchedQuoted) {
      let pos = valueStart;
      while (pos < text.length && !/\s/.test(text.charAt(pos))) {
        if (inComment && pos > valueStart && text.startsWith('-->', pos)) break;
        const ch = text.charAt(pos);
        if (pos > valueStart) {
          if (ch === ',' || ch === ';') {
            let afterSep = pos + 1;
            while (afterSep < text.length && /\s/.test(text.charAt(afterSep))) afterSep++;
            if (isNextKeyAt(afterSep)) break;
          } else if (ch === '"' || ch === "'") {
            const afterQuote = text.charAt(pos + 1);
            if (
              afterQuote === '' ||
              /\s/.test(afterQuote) ||
              afterQuote === ',' ||
              afterQuote === ';' ||
              afterQuote === '}' ||
              afterQuote === '>'
            ) {
              break;
            }
          }
        }
        pos++;
      }
      valueEnd = pos;
    }
    if (valueEnd <= valueStart) continue;
    const replacement = `${key}=${REDACTED}`;
    result += text.slice(cursor, match.index) + replacement;
    if (points !== undefined) edits.push([match.index, valueEnd, replacement.length]);
    cursor = valueEnd;
    header.lastIndex = valueEnd;
  }
  if (points !== undefined && edits.length > 0) moveEnvelopePoints(points, edits);
  return cursor === 0 ? text : result + text.slice(cursor);
}

/**
 * Exact encoded scalar envelopes (#1203). An encoded quote opener after an already
 * recognized credential header is invisible to the raw scalar matcher, which consumes
 * only the first value token; entity decoding later leaves the rest of the envelope as
 * unlabelled text. Removing source text before the existing passes would change how they
 * bound other values, so every existing pass instead runs on exactly the text it would
 * otherwise see. Only the envelope endpoints are carried alongside: through regular
 * replacements by their offsets, and through the Markdown parse and control stripping as
 * in-band marker characters whose removal must reproduce the unmarked result. The region
 * is withheld after all existing redaction and link removal, so the result never retains
 * text that the existing passes remove.
 */
interface TrackedPoint {
  at: number;
}

interface EnvelopePoint extends TrackedPoint {
  readonly open: boolean;
}

interface EnvelopePad extends TrackedPoint {
  readonly width: number;
}

/**
 * In-band endpoint markers in the BMP Private Use Area (beside `\uE000`/`\uE001`).
 * `stripControlCharacters` removes this range before detection and again after parsing,
 * so markers cannot appear in pre-parsed text or survive normalization.
 */
const ENVELOPE_OPEN = '\uE002';
const ENVELOPE_CLOSE = '\uE003';
const ENVELOPE_MARKERS = /[\uE002\uE003]/g;
/** One entity, optionally behind a few `&amp;` layers (`&amp;quot;`). Exact spelling identifies a closer. */
const ENCODED_UNIT =
  /&(?:(?:amp|AMP|#0{0,5}38|#[xX]0{0,4}26);){0,4}(?:[A-Za-z][A-Za-z0-9]{1,31}|#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6});/y;

/**
 * Return the index just past a closed literal quoted scalar value starting at `start`,
 * matching the escape grammar of the literal assignment matchers (`\\.` cannot escape a
 * line break). Returns `undefined` for unclosed stray quotes so they cannot hide later
 * encoded scalar envelopes.
 */
function closedLiteralQuoteEnd(text: string, start: number): number | undefined {
  const quote = text.charAt(start);
  if (quote !== '"' && quote !== "'") return undefined;
  let escaped = false;
  for (let index = start + 1; index < text.length; index += 1) {
    const character = text.charAt(index);
    if (escaped) {
      if (character === '\n' || character === '\r') return undefined;
      escaped = false;
    } else if (character === '\\') {
      escaped = true;
    } else if (character === quote) {
      return index + 1;
    }
  }
  return undefined;
}

/**
 * Find each complete exact-spelling encoded scalar envelope after a recognized credential
 * header and literal delimiter. Only the opener's exact source spelling, unescaped, closes
 * it; literal quotes, other spellings, later prose, field names and quote parity never do.
 * A literal or encoded backslash escapes the next unit (after removable controls), as it
 * does after entity decoding. A closed literal quoted value immediately following a
 * credential header is left to the literal matchers; unclosed stray quotes never mask
 * later envelopes. Without a closer the bounded tail is withheld.
 */
function findEncodedScalarEnvelopes(text: string): EnvelopePoint[] | undefined {
  if (!text.includes('&')) return undefined;
  const decoded = new Map<string, string>();
  const unitAt = (index: number): { spelling: string; value: string } | undefined => {
    if (text.charAt(index) !== '&') return undefined;
    ENCODED_UNIT.lastIndex = index;
    const spelling = ENCODED_UNIT.exec(text)?.[0];
    if (spelling === undefined) return undefined;
    const entity = `&${spelling.slice(Math.max(spelling.lastIndexOf(';', spelling.length - 2), 0) + 1)}`;
    let value = decoded.get(entity);
    if (value === undefined) {
      value = stripControlCharacters(markdown.utils.unescapeAll(entity));
      if (decoded.size < 128) decoded.set(entity, value);
    }
    return { spelling, value };
  };
  // Recognize standard headers as well as overlong/encoded credential headers and
  // encoded assignment delimiters (`&#61;`, `&equals;`, `&#58;`, etc.) (#1117, #1203).
  const headerPattern = new RegExp(
    String.raw`(?:\b[A-Za-z0-9_.-]*(?:${CREDENTIAL_KEY_SOURCE})[A-Za-z0-9_.-]*\s*${ENCODED_ASSIGNMENT_DELIMITER_SOURCE}\s*|"[^"\r\n]*(?:${CREDENTIAL_KEY_SOURCE})[^"\r\n]*"[^"\r\n:=]{0,500}\s*${ENCODED_ASSIGNMENT_DELIMITER_SOURCE}\s*|'[^'\r\n]*(?:${CREDENTIAL_KEY_SOURCE})[^'\r\n]*'[^'\r\n:=]{0,500}\s*${ENCODED_ASSIGNMENT_DELIMITER_SOURCE}\s*)`,
    'gi',
  );
  const points: EnvelopePoint[] = [];
  while (headerPattern.exec(text) !== null) {
    const start = headerPattern.lastIndex;
    const literalEnd = closedLiteralQuoteEnd(text, start);
    if (literalEnd !== undefined) {
      headerPattern.lastIndex = literalEnd;
      continue;
    }
    const opener = unitAt(start);
    if (opener === undefined || (opener.value !== '"' && opener.value !== "'")) continue;
    let index = start + opener.spelling.length;
    let end: number | undefined;
    while (index < text.length) {
      if (text.startsWith(opener.spelling, index)) {
        end = index + opener.spelling.length;
        break;
      }
      const unit = unitAt(index);
      index += unit?.spelling.length ?? 1;
      if (unit?.value !== '\\' && (unit !== undefined || text.charAt(index - 1) !== '\\')) continue;
      let escaped = unitAt(index);
      while (escaped !== undefined && escaped.value === '') {
        index += escaped.spelling.length;
        escaped = unitAt(index);
      }
      index += escaped?.spelling.length ?? 1;
    }
    points.push({ at: start, open: true });
    if (end === undefined) break;
    points.push({ at: end, open: false });
    headerPattern.lastIndex = end;
  }
  return points.length === 0 ? undefined : points;
}

/**
 * Move ordered points through ordered, non-overlapping replacements given as
 * [start, end, replacement length]. A point strictly inside a replaced span moves after
 * its replacement; that span is already withheld.
 */
function moveEnvelopePoints(
  points: TrackedPoint[],
  edits: readonly (readonly [number, number, number])[],
): void {
  let edit = 0;
  let delta = 0;
  for (const point of points) {
    while (edit < edits.length && edits[edit]![1] <= point.at) {
      delta += edits[edit]![2] - (edits[edit]![1] - edits[edit]![0]);
      edit++;
    }
    const inside = edits[edit];
    point.at =
      inside !== undefined && inside[0] < point.at
        ? inside[0] + delta + inside[2]
        : point.at + delta;
  }
}

/** `text.replace` that also moves tracked points; identical output either way. */
function replaceTracked(
  text: string,
  pattern: RegExp,
  replacer: (match: string, ...groups: string[]) => string,
  points: TrackedPoint[] | undefined,
  editSpan?: (match: string, ...groups: string[]) => readonly [number, number, number],
): string {
  if (points === undefined) return text.replace(pattern, replacer);
  const edits: [number, number, number][] = [];
  const result = text.replace(pattern, (...args: unknown[]) => {
    const match = args[0] as string;
    const offset = args[args.length - 2] as number;
    const groups = args.slice(0, -2) as [string, ...string[]];
    const value = replacer(...groups);
    if (editSpan !== undefined) {
      const [relStart, relEnd, repLen] = editSpan(...groups);
      edits.push([offset + relStart, offset + relEnd, repLen]);
    } else {
      edits.push([offset, offset + match.length, value.length]);
    }
    return value;
  });
  moveEnvelopePoints(points, edits);
  return result;
}

/**
 * Apply a whole-text transformation to unmarked text, carrying envelope points through it
 * as in-band PUA markers. Comparing before control stripping guarantees that any entity
 * decoding into a marker character (`&#xE002;` / `&#xE003;`) or any parse divergence
 * breaks marker-free equality and withholds everything from the first difference.
 * Returns the unmarked result, which the caller uses unchanged.
 */
function transformTracked(
  text: string,
  points: EnvelopePoint[],
  transform: (value: string, marked: boolean) => string,
): { text: string; points: EnvelopePoint[] } {
  let marked = '';
  let cursor = 0;
  for (const point of points) {
    marked += text.slice(cursor, point.at) + (point.open ? ENVELOPE_OPEN : ENVELOPE_CLOSE);
    cursor = point.at;
  }
  const expected = transform(text, false);
  const actual = transform(marked + text.slice(cursor), true);
  const moved: EnvelopePoint[] = [];
  let visible = '';
  cursor = 0;
  const markers = new RegExp(ENVELOPE_MARKERS.source, 'g');
  let marker: RegExpExecArray | null;
  while ((marker = markers.exec(actual)) !== null) {
    visible += actual.slice(cursor, marker.index);
    cursor = marker.index + 1;
    moved.push({ at: visible.length, open: marker[0] === ENVELOPE_OPEN });
  }
  visible += actual.slice(cursor);
  if (visible === expected) return { text: expected, points: moved };
  let differs = 0;
  while (visible.charAt(differs) === expected.charAt(differs)) differs++;
  const kept = moved.filter((point) => point.at < differs);
  kept.push({ at: differs, open: true });
  return { text: expected, points: kept };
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
function redactCompositeValues(text: string, points?: EnvelopePoint[]): string {
  if (
    (!text.includes('{') && !text.includes('[')) ||
    (!text.includes(':') && !text.includes('=')) ||
    !CREDENTIAL_KEY_PATTERN.test(text)
  ) {
    return text;
  }
  const edits: [number, number, number][] = [];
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
    edits.push([valueStart, valueEnd, REDACTED.length]);
    cursor = valueEnd;
    pattern.lastIndex = valueEnd;
  }
  if (points !== undefined) moveEnvelopePoints(points, edits);
  return result + text.slice(cursor);
}

interface QuotedKeyRedaction {
  readonly text: string;
  readonly restore: (value: string, points?: EnvelopePoint[]) => string;
}

function redactQuotedKeyAssignments(text: string, points?: EnvelopePoint[]): QuotedKeyRedaction {
  if (
    (!text.includes('"') && !text.includes("'")) ||
    (!text.includes(':') && !text.includes('=')) ||
    !CREDENTIAL_KEY_PATTERN.test(text)
  ) {
    return { text, restore: (value) => value };
  }
  const saved: string[] = [];
  const replacer = (_match: string, prefix: string, _key: string, delimiter: string): string => {
    const index = saved.length;
    // Pre-expand any pass-1 placeholder captured inside a pass-2 single-quoted prefix
    // so restored text can never retain an internal `\uE000CTRQK<n>\uE001` sentinel (#1241).
    const expandedPrefix = prefix.includes('\uE000')
      ? prefix.replace(
          /\uE000CTRQK(\d+)\uE001/g,
          (token, savedIndex: string) => saved[Number(savedIndex)] ?? token,
        )
      : prefix;
    saved.push(`${expandedPrefix}${delimiter} [REDACTED]`);
    return `\uE000CTRQK${index}\uE001`;
  };

  let result = replaceTracked(
    text,
    /("([^"\r\n]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^"\r\n]{0,500})"[^"\r\n:=]{0,500}\s*)([:=])\s*(?:"(?:[^"\\]|\\.)*"[^,\s}]*|'(?:[^'\\]|\\.)*'[^,\s}]*|[^,\s}]+)/gi,
    replacer,
    points,
  );
  result = replaceTracked(
    result,
    /('([^'\r\n]{0,500}(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|database[_-]?url)[^'\r\n]{0,500})'[^'\r\n:=]{0,500}\s*)([:=])\s*(?:"(?:[^"\\]|\\.)*"[^,\s}]*|'(?:[^'\\]|\\.)*'[^,\s}]*|[^,\s}]+)/gi,
    replacer,
    points,
  );

  return {
    text: result,
    restore: (value, restorePoints) =>
      replaceTracked(
        value,
        /\uE000CTRQK(\d+)\uE001/g,
        (_match, index) => saved[Number(index)] ?? REDACTED,
        restorePoints,
      ),
  };
}

function stripControlCharacters(text: string, points?: TrackedPoint[]): string {
  // Preserve the Unicode/control path while avoiding allocations for clean ASCII.
  if (/^[\x20-\x7e\t\n]*$/.test(text)) return text;
  let result = '';
  let pointIndex = 0;
  let utf16 = 0;
  for (const character of text) {
    if (points !== undefined) {
      while (pointIndex < points.length && points[pointIndex]!.at <= utf16) {
        points[pointIndex]!.at = result.length;
        pointIndex++;
      }
    }
    const code = character.codePointAt(0) ?? 0;
    const bidi =
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2060 && code <= 0x206f) ||
      (code >= 0x180b && code <= 0x180f) ||
      (code >= 0xfe00 && code <= 0xfe0f) ||
      (code >= 0xe000 && code <= 0xf8ff) ||
      (code >= 0xf0000 && code <= 0xffffd) ||
      (code >= 0x100000 && code <= 0x10fffd) ||
      // Remaining Unicode Default_Ignorable_Code_Point ranges (#1224): Hangul fillers,
      // Khmer inherent vowels, unassigned ignorable specials, shorthand/musical format
      // controls, and the full Plane 14 tag/variation-selector ignorable block.
      (code >= 0x115f && code <= 0x1160) ||
      (code >= 0x17b4 && code <= 0x17b5) ||
      (code >= 0xfff0 && code <= 0xfff8) ||
      (code >= 0x1bca0 && code <= 0x1bca3) ||
      (code >= 0x1d173 && code <= 0x1d17a) ||
      (code >= 0xe0000 && code <= 0xe0fff) ||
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
      code === 0xffa0 ||
      code === 0x00ad;
    const control = code <= 0x1f || (code >= 0x7f && code <= 0x9f);
    if (character === '\n' || character === '\t') {
      result += character;
    } else if (control) {
      result += ' ';
    } else if (!bidi) {
      result += character;
    }
    utf16 += character.length;
  }
  if (points !== undefined) {
    while (pointIndex < points.length) {
      points[pointIndex]!.at = result.length;
      pointIndex++;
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
  // UTF-16 length bounds the code-point count without allocating an array.
  if (text.length <= maxLength) return text;
  const characters = Array.from(text);
  if (characters.length <= maxLength) {
    return text;
  }
  const head = characters.slice(0, Math.max(0, maxLength - 1)).join('');
  return `${head.replace(/\\+$/, '')}…`;
}

/**
 * Bound token-scan text at the same raw positions as its control-stripped form.
 * Witnesses are zero-width recognition aids and must not consume the raw limit.
 */
function truncateTokenScan(scan: string, maxLength: number): string {
  if (scan.length <= maxLength) return scan;
  // Every U+200B left here is a witness: all other occurrences were stripped.
  const normalized = scan.replaceAll('\u200b', '');
  const bounded = truncate(normalized, maxLength);
  if (bounded === normalized) return scan;
  if (normalized === scan) return bounded;
  const head = bounded.length - 1;
  let index = 0;
  for (let kept = 0; kept < head; index++) {
    if (scan.charCodeAt(index) !== 0x200b) kept++;
  }
  // Witnesses after the last retained character belong to removed input.
  return `${scan.slice(0, index)}…`;
}

/**
 * Truncate presented text while accounting for virtual padding from withheld envelope
 * regions, so removing an envelope cannot pull later text earlier into the length bound.
 */
function truncateWithPads(text: string, maxLength: number, pads: readonly EnvelopePad[]): string {
  let totalPad = 0;
  for (const pad of pads) totalPad += pad.width;
  let totalVisible = 0;
  for (const _character of text) totalVisible++;
  if (totalVisible + totalPad <= maxLength) {
    return text;
  }
  const keep = Math.max(0, maxLength - 1);
  let budget = 0;
  let padIndex = 0;
  let utf16 = 0;
  for (const character of text) {
    while (padIndex < pads.length && pads[padIndex]!.at <= utf16) {
      budget += pads[padIndex]!.width;
      padIndex++;
    }
    if (budget >= keep) break;
    budget += 1;
    utf16 += character.length;
  }
  return `${text.slice(0, utf16).replace(/\\+$/, '')}…`;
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

/** Redact credentials; when given, envelope points are moved through every replacement. */
function redactCredentials(
  input: string,
  cutAt?: number,
  points?: EnvelopePoint[],
  postMarkup = false,
): string {
  let text = stripControlCharacters(redactTokenShapes(input, cutAt, points), points);
  for (const [pattern, replacement] of PRE_PATTERNS) {
    text = points
      ? replaceTracked(text, pattern, () => replacement, points)
      : text.replace(pattern, replacement);
  }
  const aliased = aliasOverlongCredentialKeys(text, points, postMarkup);
  text = redactCompositeValues(aliased.text, points);
  const quoted = redactQuotedKeyAssignments(text, points);
  text = redactBareAssignments(quoted.text, points, postMarkup);
  text = quoted.restore(text, points);
  return aliased.restore(text, points);
}

/**
 * Withhold each tracked envelope region after all existing redaction and link removal. A
 * region directly after a redaction joins it; otherwise it becomes one redaction marker.
 * An open region without a closer is withheld to the end; a closer whose opener was lost
 * withholds everything before it. Each withheld region's missing presented width is
 * recorded out-of-band as a pad entry rather than injected as invisible filler, so
 * `presentText` still sees true line starts and escapes Markdown block markers cleanly.
 */
function withholdEnvelopes(
  text: string,
  points: readonly EnvelopePoint[],
): { text: string; pads: EnvelopePad[] } {
  let output = '';
  let cursor = 0;
  let open: number | undefined;
  const pads: EnvelopePad[] = [];
  const width = (value: string): number => Array.from(presentText(value)).length;
  const close = (end: number): void => {
    const region = text.slice(open, end);
    let replacement = region;
    if (region.trim() !== '') {
      // Inspect only a bounded tail on the same line; joining across a line break would
      // pull trailing line-start syntax (such as `===` or `- `) into block position.
      replacement = output
        .slice(-64)
        .replace(/[ \t]+$/, '')
        .endsWith(REDACTED)
        ? ''
        : `${/^\s*/.exec(region)![0]}${REDACTED}`;
    }
    output += replacement;
    const pad = Math.max(0, width(region) - width(replacement) + 4);
    if (pad > 0) pads.push({ at: output.length, width: pad });
    cursor = end;
    open = undefined;
  };
  for (const point of points) {
    if (point.open) {
      if (open === undefined) {
        output += text.slice(cursor, point.at);
        open = point.at;
      }
      continue;
    }
    if (open === undefined) {
      output = '';
      pads.length = 0;
      open = 0;
    }
    close(point.at);
  }
  if (open !== undefined) close(text.length);
  return { text: output + text.slice(cursor), pads };
}

/** `sliceCodeUnits` that does not count envelope markers toward the limit. */
function sliceVisibleCodeUnits(text: string, limit: number): string {
  let index = 0;
  for (let count = 0; index < text.length && count < limit; index++) {
    const character = text.charAt(index);
    if (character !== ENVELOPE_OPEN && character !== ENVELOPE_CLOSE) count++;
  }
  const sliced = text.slice(0, index);
  const last = sliced.charCodeAt(sliced.length - 1);
  return index < text.length && last >= 0xd800 && last <= 0xdbff ? sliced.slice(0, -1) : sliced;
}

// Display parsing receives bounded, already-redacted text. The source block lexer
// above inspects bounded source positions only. Never render parser output as HTML.
const markdown = new MarkdownIt({ html: true, linkify: false, typographer: false, maxNesting: 20 });

type RemovedOwnerKind = 'pending-assignment' | 'pending-bearer' | 'token-body' | 'neutral-removal';

interface RemovedOwnerSpan {
  start: number;
  end: number;
  readonly kind: RemovedOwnerKind;
  readonly hiddenChars: number;
}

const PENDING_BEARER_TAIL = /(?:^|[\s,{([;"'])Bearer[ \t]*$/i;
const PENDING_ASSIGNMENT_TAIL = new RegExp(
  String.raw`(?:^|[\s,{([;"'?&/])(?:[A-Za-z0-9_.-]*(?:${CREDENTIAL_KEY_SOURCE})[A-Za-z0-9_.-]*)\s*[:=]\s*["']?$`,
  'i',
);

/**
 * Classify removed markup (HTML comments/tags, Markdown images, `\href` destinations)
 * to preserve pending credential headers (ADR 0011, #1117) and hidden installation-token
 * body fragments (#1088) without publishing the removed syntax.
 */
function classifyRemovedPayload(
  raw: string,
  source: 'comment' | 'tag' | 'image' | 'href',
): { kind: RemovedOwnerKind; hiddenChars: number } {
  let inner = raw;
  if (source === 'comment') {
    if (inner.startsWith('<!--')) inner = inner.slice(4);
    if (inner.endsWith('--!>')) inner = inner.slice(0, -4);
    else if (inner.endsWith('-->')) inner = inner.slice(0, -3);
  } else if (source === 'tag') {
    // Inspect attribute values inside `<tag attr="value">`; complete empty or closed
    // credential attributes (e.g. `data-password=""`) are not open pending headers.
    const attrs: string[] = [];
    const attrPattern = /\s+[a-z_:][\w:.-]*\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"']+))/gi;
    let match: RegExpExecArray | null;
    while ((match = attrPattern.exec(raw)) !== null) {
      attrs.push(match[1] ?? match[2] ?? match[3] ?? '');
    }
    if (attrs.length === 0) return { kind: 'neutral-removal', hiddenChars: 0 };
    inner = attrs.at(-1)!;
  }
  const decoded = inner.includes('&')
    ? decodedSourceView(inner).text
    : stripControlCharacters(inner);
  if (decoded === '') return { kind: 'neutral-removal', hiddenChars: 0 };
  if (PENDING_BEARER_TAIL.test(decoded)) return { kind: 'pending-bearer', hiddenChars: 0 };
  if (PENDING_ASSIGNMENT_TAIL.test(decoded)) return { kind: 'pending-assignment', hiddenChars: 0 };
  if (/^[A-Za-z0-9_.-]+$/.test(decoded)) {
    return { kind: 'token-body', hiddenChars: Math.min(20, decoded.length) };
  }
  return { kind: 'neutral-removal', hiddenChars: 0 };
}

/**
 * Apply parser-owned pending credential continuations (ADR 0011) and hidden `ghs_`
 * installation-token body associations (#1088) across removed markup placeholders.
 */
function applyRemovedOwnerContinuations(
  text: string,
  removals: readonly RemovedOwnerSpan[],
  points?: EnvelopePoint[],
): string {
  if (removals.length === 0) return text;
  const spans: { start: number; end: number }[] = [];
  const removalByStart = new Map<number, RemovedOwnerSpan>();
  for (const removal of removals) {
    if (removal.start < removal.end) removalByStart.set(removal.start, removal);
  }

  // 1. Combine visible `ghs_` token runs with adjacent hidden token-body removals.
  if (removals.some((removal) => removal.kind === 'token-body')) {
    const ghsPattern = /(?<![A-Za-z0-9])ghs_/g;
    let match: RegExpExecArray | null;
    while ((match = ghsPattern.exec(text)) !== null) {
      let pos = ghsPattern.lastIndex;
      let bodyChars = 0;
      let usedRemoval = false;
      while (pos < text.length) {
        const removal = removalByStart.get(pos);
        if (removal && removal.kind === 'token-body') {
          bodyChars += removal.hiddenChars;
          usedRemoval = true;
          pos = removal.end;
          continue;
        }
        const ch = text.charAt(pos);
        if (/[A-Za-z0-9_.-]/.test(ch)) {
          bodyChars++;
          pos++;
          continue;
        }
        break;
      }
      if (usedRemoval && bodyChars >= 20) {
        spans.push({ start: match.index, end: pos });
      }
      ghsPattern.lastIndex = pos;
    }
  }

  // 2. Resolve pending Bearer and pending assignment headers (bridging neutral removals per ADR 0011).
  const bearerToken = /[A-Za-z0-9._~+/-]+=*/y;
  let stringMask: Uint8Array | undefined;
  let maxBalancedEnd = 0;
  let coveredToEof = false;
  for (const removal of removals) {
    if (coveredToEof) break;
    if (removal.kind !== 'pending-bearer' && removal.kind !== 'pending-assignment') continue;
    let pos = removal.end;
    const allowNewline = removal.kind === 'pending-bearer';
    while (pos < text.length) {
      const ch = text.charAt(pos);
      if (ch === ' ' || ch === '\t' || (allowNewline && ch === '\n')) {
        pos++;
        continue;
      }
      const nextRemoval = removalByStart.get(pos);
      if (
        nextRemoval &&
        (nextRemoval.kind === 'neutral-removal' || nextRemoval.kind === 'token-body')
      ) {
        pos = nextRemoval.end;
        continue;
      }
      break;
    }
    if (pos >= text.length) continue;
    if (removal.kind === 'pending-bearer') {
      if (text.charAt(pos) === '&') {
        const view = decodedSourceView(text.slice(pos, pos + 1024));
        bearerToken.lastIndex = 0;
        const match = bearerToken.exec(view.text);
        if (match && match[0].length > 0) {
          const rawEnd = pos + view.ends[bearerToken.lastIndex - 1]!;
          spans.push({ start: pos, end: rawEnd });
        }
      } else {
        bearerToken.lastIndex = pos;
        const match = bearerToken.exec(text);
        if (match && match[0].length > 0) {
          spans.push({ start: pos, end: bearerToken.lastIndex });
        }
      }
    } else {
      const first = text.charAt(pos);
      let valEnd = pos;
      if (first === '"' || first === "'") {
        const closed = closedLiteralQuoteEnd(text, pos);
        if (closed !== undefined) {
          valEnd = closed;
        }
      } else if (first === '{' || first === '[') {
        stringMask ??= quotedStringMask(text);
        if (stringMask[pos] === 1) {
          valEnd = quotedRegionEnd(text, stringMask, pos);
        } else if (pos < maxBalancedEnd) {
          // Already strictly enclosed by a previously matched balanced composite span.
          continue;
        } else {
          const balanced = balancedValueEnd(text, pos);
          if (balanced === undefined) {
            valEnd = text.length;
            coveredToEof = true;
          } else {
            valEnd = balanced;
            if (balanced > maxBalancedEnd) maxBalancedEnd = balanced;
          }
        }
      }
      if (valEnd === pos) {
        while (valEnd < text.length && !/[\s,}\n]/.test(text.charAt(valEnd))) {
          if (valEnd > pos && removalByStart.has(valEnd)) break;
          valEnd++;
        }
      }
      if (valEnd > pos) {
        spans.push({ start: pos, end: valEnd });
      }
    }
  }

  if (spans.length === 0) return text;
  spans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: { start: number; end: number }[] = [];
  for (const span of spans) {
    const last = merged.at(-1);
    if (last && span.start <= last.end) {
      if (span.end > last.end) last.end = span.end;
    } else {
      merged.push({ ...span });
    }
  }
  let result = '';
  let cursor = 0;
  const edits: [number, number, number][] = [];
  for (const span of merged) {
    result += text.slice(cursor, span.start) + REDACTED;
    if (points !== undefined) edits.push([span.start, span.end, REDACTED.length]);
    cursor = span.end;
  }
  if (points !== undefined && edits.length > 0) moveEnvelopePoints(points, edits);
  return result + text.slice(cursor);
}

// HTML block input is already bounded. Scan once, respecting quotes inside tags.
function removeBlockHtml(input: string, removals?: RemovedOwnerSpan[], baseOffset = 0): string {
  let result = '';
  let cursor = 0;
  const pushRemoved = (raw: string, source: 'comment' | 'tag'): void => {
    const start = baseOffset + result.length;
    result += '[html removed]';
    if (removals !== undefined) {
      const info = classifyRemovedPayload(raw, source);
      removals.push({ start, end: baseOffset + result.length, ...info });
    }
  };
  while (cursor < input.length) {
    const start = input.indexOf('<', cursor);
    if (start < 0) return result + input.slice(cursor);
    result += input.slice(cursor, start);
    if (input.startsWith('<!--', start)) {
      const end = input.indexOf('-->', start + 2);
      const nextCursor = end < 0 ? input.length : end + 3;
      pushRemoved(input.slice(start, nextCursor), 'comment');
      cursor = nextCursor;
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
      const nextCursor = end < 0 ? input.length : end + terminator.length;
      pushRemoved(input.slice(start, nextCursor), 'tag');
      cursor = nextCursor;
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
      const nextCursor = quotedDelimiter < 0 ? input.length : quotedDelimiter + 1;
      pushRemoved(input.slice(start, nextCursor), 'tag');
      cursor = nextCursor;
      continue;
    }
    pushRemoved(input.slice(start, end + 1), 'tag');
    cursor = end + 1;
  }
  return result;
}

// Inspect prose without formatting delimiters, but keep their original positions
// so removal can span emphasis while unrelated text retains its formatting.
function removeInlineUnfinished(
  plain: string,
  raw: string,
  positions: number[],
  removals?: RemovedOwnerSpan[],
  baseOffset = 0,
): string {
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
    output += raw.slice(consumed, rawStart);
    const removedStart = baseOffset + output.length;
    output += '[html removed]';
    if (removals !== undefined) {
      const info = classifyRemovedPayload(raw.slice(rawStart, rawEnd), 'tag');
      removals.push({ start: removedStart, end: baseOffset + output.length, ...info });
    }
    consumed = rawEnd;
    opener.lastIndex = end;
  }
  return output + raw.slice(consumed);
}

// Plain text bypasses the parser, preserving long Unicode while bounding parser work.
// Complex oversized markup is explicitly omitted rather than parsed without a bound.
function removeMarkup(input: string, marked = false, removals?: RemovedOwnerSpan[]): string {
  if (!/[<[\]`*_!#~>\\&]/.test(input)) return input;
  // In-band envelope markers do not move the parser bound.
  const visible = marked ? input.replace(ENVELOPE_MARKERS, '').length : input.length;
  const oversized = visible > 4096;
  const bounded = oversized
    ? marked
      ? sliceVisibleCodeUnits(input, 4096)
      : sliceCodeUnits(input, 4096)
    : input;
  // Preserve the actual parser source cut before lossy Markdown normalization.
  const tokens = markdown.parse(
    oversized ? redactTokenShapes(bounded, bounded.length) : bounded,
    {},
  );
  const output: string[] = [];
  let outputLength = 0;
  const push = (...parts: string[]): void => {
    for (const part of parts) {
      output.push(part);
      outputLength += part.length;
    }
  };
  // markdown-it silently drops blocks beyond maxNesting; signal that loss.
  if (
    tokens.some(
      (token) =>
        (token.type === 'blockquote_open' || token.type === 'list_item_open') && token.level >= 19,
    )
  ) {
    push('[content omitted]\n');
  }
  const lists: Array<number | null> = [];
  for (const block of tokens) {
    if (block.type === 'html_block') {
      push(removeBlockHtml(block.content, removals, outputLength));
    } else if (block.type === 'inline' && block.children) {
      for (let i = 0; i < block.children.length; i++) {
        const token = block.children[i]!;
        if (token.type === 'link_open') continue;
        if (token.type === 'link_close') {
          push(' [link removed]');
          continue;
        }
        if (token.type === 'image') {
          const start = outputLength;
          push('[image removed]');
          if (removals !== undefined) {
            const info = classifyRemovedPayload(token.content, 'image');
            removals.push({ start, end: outputLength, ...info });
          }
        } else if (token.type === 'html_inline') {
          if (
            /^<(?:void|string|number|boolean|unknown|never|any)>$/.test(token.content) &&
            /\bPromise$/.test(output.at(-1) ?? '')
          )
            push(token.content);
          else {
            const start = outputLength;
            push('[html removed]');
            if (removals !== undefined) {
              const source = token.content.startsWith('<!--') ? 'comment' : 'tag';
              const info = classifyRemovedPayload(token.content, source);
              removals.push({ start, end: outputLength, ...info });
            }
          }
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
          const inlineRemovals: RemovedOwnerSpan[] | undefined = removals ? [] : undefined;
          prose = removeInlineUnfinished(plain, prose, positions, inlineRemovals, outputLength);
          const linkEdits: [number, number, number][] = [];
          const linkImageRemovals: RemovedOwnerSpan[] = [];
          let linkDelta = 0;
          const replaced = prose.replace(
            /(!?)\[([^\]\n]*)\]\(\s*(?:[a-z][a-z0-9+.-]{0,63}:|\/\/)[^\n)]*(?:\)|$)/gi,
            (match, image: string, label: string, offset: number) => {
              const absStart = outputLength + offset;
              const absEnd = absStart + match.length;
              if (image) {
                const rep = '[image removed]';
                if (removals !== undefined) {
                  linkEdits.push([absStart, absEnd, rep.length]);
                  const info = classifyRemovedPayload(label, 'image');
                  linkImageRemovals.push({
                    start: absStart + linkDelta,
                    end: absStart + linkDelta + rep.length,
                    ...info,
                  });
                }
                linkDelta += rep.length - match.length;
                return rep;
              }
              const rep = `${label} [link removed]`;
              if (removals !== undefined) {
                // Track removal of `[` and replacement of `](url)` separately so any
                // inline HTML removal inside `label` keeps its exact mapped position.
                linkEdits.push([absStart, absStart + 1, 0]);
                linkEdits.push([absStart + 1 + label.length, absEnd, ' [link removed]'.length]);
              }
              linkDelta += rep.length - match.length;
              return rep;
            },
          );
          if (removals !== undefined) {
            if (inlineRemovals && inlineRemovals.length > 0) {
              if (linkEdits.length > 0) {
                const pts: TrackedPoint[] = [];
                for (const r of inlineRemovals) {
                  pts.push({ at: r.start }, { at: r.end });
                }
                moveEnvelopePoints(pts, linkEdits);
                for (let idx = 0; idx < inlineRemovals.length; idx++) {
                  inlineRemovals[idx]!.start = pts[2 * idx]!.at;
                  inlineRemovals[idx]!.end = pts[2 * idx + 1]!.at;
                }
              }
              for (const r of inlineRemovals) {
                if (r.start < r.end) removals.push(r);
              }
            }
            if (linkImageRemovals.length > 0) {
              removals.push(...linkImageRemovals);
            }
          }
          push(replaced);
        } else if (token.type === 'code_inline') push(token.content);
        else if (token.type === 'softbreak' || token.type === 'hardbreak') push('\n');
        else if (token.markup) push(token.markup);
      }
      push('\n');
    } else if (block.type === 'fence' || block.type === 'code_block') push(block.content, '\n');
    else if (block.type === 'ordered_list_open') lists.push(Number(block.attrGet('start') ?? '1'));
    else if (block.type === 'bullet_list_open') lists.push(null);
    else if (block.type === 'ordered_list_close' || block.type === 'bullet_list_close') lists.pop();
    else if (block.type === 'list_item_open') {
      const index = lists.length - 1;
      const number = lists[index];
      if (number === null || number === undefined) push('- ');
      else {
        push(`${number}. `);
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
  let text = prefix.replace(/\uE000CTR(?:QK|NAME)\d*\uE001/g, '');
  text = stripControlsForTokenScan(text.replace(/\r\n?/g, '\n'));
  const bounded = truncateTokenScan(text, rawLimit);
  const rawCut = bounded !== text;

  // Exact encoded scalar envelopes (#1203) are tracked, never edited, until link removal.
  let envelopes = findEncodedScalarEnvelopes(bounded);
  text = redactCredentials(
    bounded,
    rawCut ? bounded.length - 1 : prefixCut ? bounded.length : undefined,
    envelopes,
  );
  // Markdown parsing decodes entities and escapes, which can reveal credential shapes.
  const omitted = text.length > 4096 && /[<[\]`*_!#~>\\&]/.test(text);
  const removals: RemovedOwnerSpan[] = [];
  if (envelopes === undefined) {
    text = removeMarkup(text, false, removals);
  } else {
    ({ text, points: envelopes } = transformTracked(text, envelopes, (value, marked) =>
      removeMarkup(value, marked, marked ? undefined : removals),
    ));
  }
  if (removals.length > 0) {
    removals.sort((a, b) => a.start - b.start);
    const removalPoints: TrackedPoint[] = [];
    for (const r of removals) {
      removalPoints.push({ at: r.start }, { at: r.end });
    }
    const afterCtrqk = replaceTracked(
      text,
      /\uE000CTR(?:QK|NAME)\d*\uE001/g,
      () => '',
      removalPoints,
    );
    if (envelopes !== undefined) {
      replaceTracked(text, /\uE000CTR(?:QK|NAME)\d*\uE001/g, () => '', envelopes);
    }
    text = stripControlCharacters(afterCtrqk, removalPoints);
    if (envelopes !== undefined) {
      stripControlCharacters(afterCtrqk, envelopes);
    }
    for (let i = 0; i < removals.length; i++) {
      removals[i]!.start = removalPoints[2 * i]!.at;
      removals[i]!.end = removalPoints[2 * i + 1]!.at;
    }
    text = applyRemovedOwnerContinuations(text, removals, envelopes);
  } else if (envelopes === undefined) {
    text = stripControlCharacters(text.replace(/\uE000CTR(?:QK|NAME)\d*\uE001/g, ''));
  } else {
    text = replaceTracked(text, /\uE000CTR(?:QK|NAME)\d*\uE001/g, () => '', envelopes);
    text = stripControlCharacters(text, envelopes);
  }
  // Both source cutoffs were handled before lossy parsing. A new end produced by
  // markup removal is not evidence that the preceding token was itself cut.
  text = redactCredentials(text, undefined, envelopes, true);
  const hrefRemovals: RemovedOwnerSpan[] = [];
  if (text.includes('\\href') || text.includes('\\HREF') || /\\href/i.test(text)) {
    let hrefDelta = 0;
    const hrefEdits: [number, number, number][] = [];
    text = text.replace(
      /\\href\s*\{([^{}\n]*)\}\s*\{([^{}\n]*)\}/gi,
      (match, destination: string, label: string, offset: number) => {
        const replacement = `${label} [link removed]`;
        const outStart = offset + hrefDelta;
        const outEnd = outStart + replacement.length;
        const info = classifyRemovedPayload(destination, 'href');
        hrefRemovals.push({ start: outStart, end: outEnd, ...info });
        if (envelopes !== undefined)
          hrefEdits.push([offset, offset + match.length, replacement.length]);
        hrefDelta += replacement.length - match.length;
        return replacement;
      },
    );
    if (envelopes !== undefined && hrefEdits.length > 0) moveEnvelopePoints(envelopes, hrefEdits);
    if (hrefRemovals.length > 0) {
      text = applyRemovedOwnerContinuations(text, hrefRemovals, envelopes);
    }
  }
  const linkRemoved = (): string => '[link removed]';
  // The scheme URL pattern cannot match without this literal delimiter. Avoid
  // repeatedly scanning long runs of scheme characters when it is absent.
  if (text.includes('://')) {
    text = replaceTracked(
      text,
      /(?:[a-z][a-z0-9+.-]{0,63}:\/\/)[^\s<>()]+/gi,
      linkRemoved,
      envelopes,
    );
  }
  text = replaceTracked(text, /www\.[^\s<>]*/gi, linkRemoved, envelopes);
  text = replaceTracked(
    text,
    /(?:mailto:|xmpp:|ftp:|data:|javascript:)[^\s<>()]+/gi,
    linkRemoved,
    envelopes,
  );
  if (text.includes('@')) {
    text = replaceTracked(
      text,
      /[A-Z0-9._%+-]{1,256}@[_A-Z0-9.-]{1,253}\.[A-Z0-9_-]+/gi,
      (value) => {
        const domain = value.slice(value.lastIndexOf('@') + 1, value.lastIndexOf('.'));
        return /[a-z_-]/i.test(domain) ? '[link removed]' : value;
      },
      envelopes,
    );
  }
  let pads: EnvelopePad[] | undefined;
  if (envelopes !== undefined) ({ text, pads } = withholdEnvelopes(text, envelopes));
  text = presentText(text, pads);

  if (options.singleLine === true) {
    text = replaceTracked(text, /\n+/g, () => ' ', pads);
  }

  const bound = (value: string, limit: number): string =>
    pads === undefined ? truncate(value, limit) : truncateWithPads(value, limit, pads);
  if (omitted) {
    const marker = ' [content omitted]';
    if (maxLength <= marker.length) return truncate(marker, maxLength);
    return bound(text, maxLength - marker.length) + marker;
  }
  return bound(text, maxLength);
}

/** Neutralize references and escape Markdown/HTML in already-redacted display text. */
function presentText(input: string, pads?: EnvelopePad[]): string {
  if (pads === undefined) {
    let text = input.replace(
      /\b[0-9a-f]{7,40}\b/gi,
      (value) => `${value.slice(0, 6)}\u200B${value.slice(6)}`,
    );
    text = text.replace(/#(?=\d)/g, '#\u200B').replace(/\bGH-(?=\d)/gi, 'GH-\u200B');
    text = text.replace(/@(?=[A-Za-z0-9_.-])/g, '@\u200B');
    // Fullwidth dollar remains readable but cannot form GitHub math delimiters.
    text = escapeHtml(text.replace(/\$/g, '＄'));

    text = text.replace(/([\\`*_{}[\]()#!|~])/g, '\\$1');
    text = text.replace(/^([ \t]*)([-+])/gm, '$1\\$2');
    return text.replace(/^([ \t]*\d+)\./gm, '$1\\.');
  }
  let text = replaceTracked(
    input,
    /\b[0-9a-f]{7,40}\b/gi,
    (value) => `${value.slice(0, 6)}\u200B${value.slice(6)}`,
    pads,
    () => [5, 6, 2],
  );
  text = replaceTracked(text, /#(?=\d)/g, () => '#\u200B', pads);
  text = replaceTracked(
    text,
    /\bGH-(?=\d)/gi,
    () => 'GH-\u200B',
    pads,
    () => [2, 3, 2],
  );
  text = replaceTracked(text, /@(?=[A-Za-z0-9_.-])/g, () => '@\u200B', pads);
  // Fullwidth dollar remains readable but cannot form GitHub math delimiters (1:1 UTF-16).
  text = text.replace(/\$/g, '＄');
  text = replaceTracked(text, /[&<>]/g, (character) => escapeHtml(character), pads);
  text = replaceTracked(text, /([\\`*_{}[\]()#!|~])/g, (_match, ch) => `\\${ch}`, pads);
  text = replaceTracked(
    text,
    /^([ \t]*)([-+])/gm,
    (_match, indent, marker) => `${indent}\\${marker}`,
    pads,
    (_match, indent) => [indent.length, indent.length + 1, 2],
  );
  return replaceTracked(
    text,
    /^([ \t]*\d+)\./gm,
    (_match, prefix) => `${prefix}\\.`,
    pads,
    (_match, prefix) => [prefix.length, prefix.length + 1, 2],
  );
}
