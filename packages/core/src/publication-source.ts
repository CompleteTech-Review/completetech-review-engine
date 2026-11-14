/*
 * Pinned mapping adapters derive normalization steps from markdown-it 15.0.3.
 * Copyright (c) 2014 Vitaly Puzrin, Alex Kocharin.
 *
 * Permission is hereby granted, free of charge, to any person
 * obtaining a copy of this software and associated documentation
 * files (the "Software"), to deal in the Software without
 * restriction, including without limitation the rights to use,
 * copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the
 * Software is furnished to do so, subject to the following
 * conditions:
 *
 * The above copyright notice and this permission notice shall be
 * included in all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
 * EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES
 * OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
 * NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT
 * HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
 * WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
 * OTHER DEALINGS IN THE SOFTWARE.
 */
import type { MarkdownIt, StateBlock, StateInline, Token } from 'markdown-it';

export interface PublicationSourceUnit {
  readonly start: number;
  readonly end: number;
  readonly sensitive: boolean;
}
export interface PublicationSourceRange {
  readonly start: number;
  readonly end: number;
}
const noSource: PublicationSourceUnit = { start: -1, end: -1, sensitive: false };
function sourceRange(units: readonly PublicationSourceUnit[]): PublicationSourceRange | undefined {
  let start = Infinity;
  let end = -1;
  for (const unit of units)
    if (unit.start >= 0) {
      start = Math.min(start, unit.start);
      end = Math.max(end, unit.end);
    }
  return end >= 0 ? { start, end } : undefined;
}
function merged(units: readonly PublicationSourceUnit[]): PublicationSourceUnit {
  const range = sourceRange(units);
  return {
    start: range?.start ?? -1,
    end: range?.end ?? -1,
    sensitive: units.some((unit) => unit.sensitive),
  };
}

/** Private sensitivity maps follow parser decisions, never infer Markdown ownership. */
interface MappedText {
  readonly text: string;
  readonly bits: readonly PublicationSourceUnit[];
}
interface ParseContext {
  readonly bits: readonly PublicationSourceUnit[];
  readonly tokens: WeakMap<Token, readonly PublicationSourceUnit[]>;
  inline?: MappedText | undefined;
  readonly referencePayloads: Map<string, readonly string[]>;
}

const empty = (length: number): PublicationSourceUnit[] =>
  Array<PublicationSourceUnit>(length).fill(noSource);
const asciiSpace = (character: string): boolean => /^[ \t\r\n]$/.test(character);
function trim(value: MappedText, unicode = false): MappedText {
  let start = 0;
  let end = value.text.length;
  const space = unicode ? (character: string) => /\s/.test(character) : asciiSpace;
  while (start < end && space(value.text[start]!)) start++;
  while (end > start && space(value.text[end - 1]!)) end--;
  return { text: value.text.slice(start, end), bits: value.bits.slice(start, end) };
}
function cells(value: MappedText): MappedText[] {
  const result: MappedText[] = [];
  let text = '';
  let bits: PublicationSourceUnit[] = [];
  let escaped = false;
  for (let index = 0; index < value.text.length; index++) {
    const character = value.text[index]!;
    if (character === '|' && !escaped) {
      result.push({ text, bits });
      text = '';
      bits = [];
    } else {
      if (character === '|' && escaped) {
        text = text.slice(0, -1);
        const preceding = bits.pop() ?? noSource;
        bits.push(merged([preceding, value.bits[index]!]));
      } else bits.push(value.bits[index]!);
      text += character;
    }
    escaped = character === '\\';
  }
  result.push({ text, bits });
  if (result[0]?.text === '') result.shift();
  if (result.at(-1)?.text === '') result.pop();
  return result.map((cell) => trim(cell, true));
}

interface ReferencePayload {
  readonly payloads: readonly string[];
  readonly sources: readonly PublicationSourceRange[];
}
interface PayloadField {
  readonly text: string;
  readonly end: number;
  readonly range: PublicationSourceRange | undefined;
}
interface FieldFrame {
  readonly state: StateBlock | StateInline;
  readonly enabled: boolean;
  readonly fields: PayloadField[];
  titleStart?: number | undefined;
}

/** Pinned markdown-it 15.0.3 adapters; equality failures remain explicitly unmapped. */
export function mappedPublicationParser(markdown: MarkdownIt): {
  parse: (
    text: string,
    bits: readonly PublicationSourceUnit[],
  ) => {
    readonly tokens: Token[];
    readonly sensitivity: (token: Token) => readonly PublicationSourceUnit[] | undefined;
    readonly ownedSources: (token: Token) => readonly PublicationSourceRange[];
    readonly payloads: (token: Token) => readonly string[];
    readonly reference: (token: Token) => ReferencePayload | undefined;
  };
} {
  // Retain confirmed, non-rendered definitions for occupancy and block-boundary evidence.
  markdown.core.ruler.disable('strip_references');
  const contexts = new WeakMap<object, ParseContext>();
  const owned = new WeakMap<Token, readonly PublicationSourceRange[]>();
  const references = new WeakMap<Token, ReferencePayload>();
  const payloads = new WeakMap<Token, readonly string[]>();
  const frames = new WeakMap<StateBlock, MappedText[][]>();
  const originalBlockState = markdown.block.State;
  markdown.block.State = class extends originalBlockState {
    override getLines(begin: number, end: number, indent: number, keepLastLF: boolean): string {
      const actual = super.getLines(begin, end, indent, keepLastLF);
      const context = contexts.get(this.env);
      if (!context) return actual;
      let text = '';
      const bits: PublicationSourceUnit[] = [];
      for (let line = begin; line < end; line++) {
        let consumedIndent = 0;
        const lineStart = this.bMarks[line]!;
        let first = lineStart;
        const last = this.eMarks[line]! + (line + 1 < end || keepLastLF ? 1 : 0);
        while (first < last && consumedIndent < indent) {
          const character = this.src[first]!;
          if (character === ' ' || character === '\t') {
            consumedIndent +=
              character === '\t' ? 4 - ((consumedIndent + this.bsCount[line]!) % 4) : 1;
          } else if (first - lineStart < this.tShift[line]!) consumedIndent++;
          else break;
          first++;
        }
        if (consumedIndent > indent) {
          text += ' '.repeat(consumedIndent - indent);
          bits.push(
            ...Array<PublicationSourceUnit>(consumedIndent - indent).fill(
              context.bits[first - 1] ?? noSource,
            ),
          );
        }
        text += this.src.slice(first, last);
        bits.push(...context.bits.slice(first, Math.min(last, this.src.length)));
      }
      if (text === actual && bits.length === actual.length)
        frames.get(this)?.at(-1)?.push({ text, bits });
      return actual;
    }
  };

  const blockNames = [
    'table',
    'code',
    'fence',
    'blockquote',
    'hr',
    'list',
    'reference',
    'html_block',
    'heading',
    'lheading',
    'paragraph',
  ];
  const blockRules = [...markdown.block.ruler.getRules('')];
  const chains = ['paragraph', 'reference', 'blockquote', 'list'];
  const blockAlternates = blockRules.map((rule) =>
    chains.filter((chain) => markdown.block.ruler.getRules(chain).includes(rule)),
  );
  if (blockNames.length !== blockRules.length)
    throw new Error('unsupported publication block parser');
  blockRules.forEach((rule, index) => {
    const name = blockNames[index]!;
    markdown.block.ruler.at(
      name,
      (state, start, end, silent) => {
        if (silent) return rule(state, start, end, true);
        const context = contexts.get(state.env);
        if (!context) return rule(state, start, end, false);
        const stack = frames.get(state) ?? [];
        frames.set(state, stack);
        const records: MappedText[] = [];
        stack.push(records);
        const firstToken = state.tokens.length;
        // Read live line arrays here, while quote/list adjustments are active.
        const lineRange = (line: number) => ({
          start: state.bMarks[line]! + state.tShift[line]!,
          end: state.eMarks[line]!,
        });
        const fields: FieldFrame = { state, enabled: name === 'reference', fields: [] };
        fieldFrames.push(fields);
        let result: boolean;
        try {
          result = rule(state, start, end, false);
        } finally {
          stack.pop();
          fieldFrames.pop();
        }
        if (!result) return false;
        if (name === 'reference') {
          const last = Math.min(state.src.length, state.eMarks[state.line - 1]! + 1);
          const range = sourceRange(context.bits.slice(lineRange(start).start, last));
          for (const token of state.tokens.slice(firstToken))
            if (token.type === 'reference_definition') {
              const label = token.meta?.label as unknown;
              if (typeof label === 'string' && !context.referencePayloads.has(label))
                context.referencePayloads.set(
                  label,
                  fields.fields.filter((field) => field.end <= last).map((field) => field.text),
                );
              references.set(token, {
                payloads: fields.fields
                  .filter((field) => field.end <= last)
                  .map((field) => field.text),
                sources: range ? [range] : [],
              });
            }
        }
        const produced = state.tokens
          .slice(firstToken)
          .filter(
            (token) =>
              ['inline', 'fence', 'code_block', 'html_block'].includes(token.type) &&
              !context.tokens.has(token),
          );
        const set = (token: Token, mapped: MappedText): void => {
          if (token.content === mapped.text && mapped.bits.length === mapped.text.length) {
            context.tokens.set(token, mapped.bits);
            if (token.type === 'html_block') {
              const range = sourceRange(mapped.bits);
              if (range) owned.set(token, [range]);
            }
          }
        };
        if (name === 'paragraph' || name === 'lheading') {
          if (produced.length === 1 && records.length === 1) set(produced[0]!, trim(records[0]!));
        } else if (name === 'code' || name === 'fence' || name === 'html_block') {
          if (produced.length === 1 && records.length === 1) {
            const mapped = records[0]!;
            set(
              produced[0]!,
              name === 'code'
                ? { text: mapped.text + '\n', bits: [...mapped.bits, noSource] }
                : mapped,
            );
          }
        } else if (name === 'heading' && produced.length === 1) {
          let first = lineRange(start).start;
          let last = lineRange(start).end;
          while (state.src[first] === '#') first++;
          last = state.skipSpacesBack(last, first);
          const hashes = state.skipCharsBack(last, 35, first);
          if (hashes > first && /^[ \t]$/.test(state.src[hashes - 1]!)) last = hashes;
          set(
            produced[0]!,
            trim({ text: state.src.slice(first, last), bits: context.bits.slice(first, last) }),
          );
        } else if (name === 'table') {
          let token = 0;
          let count = 0;
          for (let line = start; line < state.line; line++) {
            if (line === start + 1) continue;
            const range = lineRange(line);
            const row = cells(
              trim(
                {
                  text: state.src.slice(range.start, range.end),
                  bits: context.bits.slice(range.start, range.end),
                },
                true,
              ),
            );
            if (line === start) count = row.length;
            for (let column = 0; column < count; column++) {
              const output = produced[token++];
              if (output) set(output, row[column] ?? { text: '', bits: [] });
            }
          }
        }
        return true;
      },
      { alt: blockAlternates[index]! },
    );
  });

  const inlineBits = new WeakMap<StateInline, readonly PublicationSourceUnit[]>();
  const activeRules = new WeakMap<StateInline, string[]>();
  const fieldFrames: FieldFrame[] = [];
  const fieldUnits = (state: StateBlock | StateInline): readonly PublicationSourceUnit[] =>
    'pos' in state ? (inlineBits.get(state) ?? []) : (contexts.get(state.env)?.bits ?? []);
  const destination = markdown.helpers.parseLinkDestination;
  markdown.helpers.parseLinkDestination = (...args) => {
    const result = destination(...args);
    const frame = fieldFrames.at(-1);
    if (result.ok && frame?.enabled && args[0] === frame.state.src)
      frame.fields.push({
        text: result.str,
        end: result.pos,
        range: sourceRange(fieldUnits(frame.state).slice(args[1], result.pos)),
      });
    return result;
  };
  const title = markdown.helpers.parseLinkTitle;
  markdown.helpers.parseLinkTitle = (...args) => {
    const result = title(...args);
    const frame = fieldFrames.at(-1);
    if (frame?.enabled && args[0] === frame.state.src) {
      if (!args[3]) frame.titleStart = args[1];
      if (result.ok)
        frame.fields.push({
          text: result.str,
          end: result.pos,
          range: sourceRange(
            fieldUnits(frame.state).slice(frame.titleStart ?? args[1], result.pos),
          ),
        });
    }
    return result;
  };
  const originalInlineState = markdown.inline.State;
  markdown.inline.State = class extends originalInlineState {
    private pendingBits: PublicationSourceUnit[] = [];
    private pendingValid = true;
    constructor(...args: ConstructorParameters<typeof originalInlineState>) {
      super(...args);
      const context = contexts.get(this.env);
      const mapped = context?.inline;
      if (mapped?.text === this.src) inlineBits.set(this, mapped.bits);
      else this.pendingValid = false;
      let pending = this.pending;
      Object.defineProperty(this, 'pending', {
        configurable: true,
        get: () => pending,
        set: (value: string) => {
          if (value.startsWith(pending)) {
            const addition = value.slice(pending.length);
            const rule = activeRules.get(this)?.at(-1);
            const first =
              rule === 'text' || rule === 'backticks' ? this.pos : this.pos - addition.length;
            const mapped = inlineBits.get(this);
            if (mapped && this.src.slice(first, first + addition.length) === addition)
              this.pendingBits.push(...mapped.slice(first, first + addition.length));
            else this.pendingValid = false;
          } else if (pending.startsWith(value)) this.pendingBits.length = value.length;
          else {
            this.pendingBits = empty(value.length);
            this.pendingValid = false;
          }
          pending = value;
        },
      });
    }
    override pushPending(): Token {
      const bits = [...this.pendingBits];
      const valid = this.pendingValid;
      const token = super.pushPending();
      this.pendingBits = [];
      this.pendingValid = inlineBits.has(this);
      if (valid) contexts.get(this.env)?.tokens.set(token, bits);
      return token;
    }
  };
  const inlineNames = [
    'text',
    'linkify',
    'newline',
    'escape',
    'backticks',
    'strikethrough',
    'emphasis',
    'link',
    'image',
    'autolink',
    'html_inline',
    'entity',
  ];
  const inlineRules = [...markdown.inline.ruler.getRules('')];
  if (inlineNames.length !== inlineRules.length)
    throw new Error('unsupported publication inline parser');
  inlineRules.forEach((rule, index) => {
    const name = inlineNames[index]!;
    markdown.inline.ruler.at(name, (state, silent) => {
      const start = state.pos;
      const first = state.tokens.length;
      const stack = activeRules.get(state) ?? [];
      activeRules.set(state, stack);
      stack.push(name);
      const fields: FieldFrame = {
        state,
        enabled: !silent && (name === 'link' || name === 'image'),
        fields: [],
      };
      fieldFrames.push(fields);
      let result: boolean;
      try {
        result = rule(state, silent);
      } finally {
        stack.pop();
        fieldFrames.pop();
      }
      if (!result || silent) return result;
      const context = contexts.get(state.env);
      const bits = inlineBits.get(state);
      if (!context) return result;
      let cursor = start;
      for (const token of state.tokens.slice(first)) {
        if (
          fields.enabled &&
          ((name === 'image' && token.type === 'image') ||
            (name === 'link' && token.type === 'link_open'))
        )
          payloads.set(
            token,
            typeof token.meta?.label === 'string'
              ? (context.referencePayloads.get(token.meta.label) ?? [])
              : fields.fields.filter((field) => field.end <= state.pos).map((field) => field.text),
          );
        if (!bits) continue;
        if (!owned.has(token)) {
          if (token.type === 'image' || token.type === 'html_inline') {
            const range = sourceRange(bits.slice(start, state.pos));
            if (range) owned.set(token, [range]);
          } else if (token.type === 'link_open' && fields.enabled)
            owned.set(
              token,
              fields.fields
                .filter((field) => field.end <= state.pos && field.range)
                .map((field) => field.range!),
            );
        }
        if (context.tokens.has(token)) continue;
        if (token.type === 'text_special') {
          const source = state.src.slice(start, state.pos);
          context.tokens.set(
            token,
            token.content === source
              ? bits.slice(start, state.pos)
              : Array<PublicationSourceUnit>(token.content.length).fill(
                  merged(bits.slice(start, state.pos)),
                ),
          );
        } else if (token.type === 'code_inline') {
          const first = start + token.markup.length;
          const last = state.pos - token.markup.length;
          let text = state.src.slice(first, last).replace(/\n/g, ' ');
          let mapped = bits.slice(first, last);
          if (text.startsWith(' ') && text.endsWith(' ') && /[^ ]/.test(text)) {
            text = text.slice(1, -1);
            mapped = mapped.slice(1, -1);
          }
          if (text === token.content) context.tokens.set(token, mapped);
        } else if (name === 'autolink' && token.type === 'text') {
          if (state.src.slice(start + 1, state.pos - 1) === token.content)
            context.tokens.set(token, bits.slice(start + 1, state.pos - 1));
        } else if (token.type === 'text' || token.type === 'html_inline') {
          if (state.src.slice(cursor, cursor + token.content.length) === token.content) {
            context.tokens.set(token, bits.slice(cursor, cursor + token.content.length));
            cursor += token.content.length;
          }
        } else if (token.type === 'softbreak' || token.type === 'hardbreak')
          context.tokens.set(token, [merged(bits.slice(start, state.pos))]);
      }
      return result;
    });
  });
  const emphasis = markdown.inline.ruler2.getRules('')[2]!;
  markdown.inline.ruler2.at('emphasis', (state) => {
    const context = contexts.get(state.env);
    const before = state.tokens.map((token) => ({
      token,
      content: token.content,
      units: context?.tokens.get(token),
    }));
    emphasis(state);
    for (let index = 0; index < state.tokens.length; index++) {
      const token = state.tokens[index]!;
      if (token.type !== 'strong_open' && token.type !== 'strong_close') continue;
      const own = before[index];
      const other = before[index + (token.nesting > 0 ? -1 : 1)];
      if (
        own?.units?.length === 1 &&
        other?.units?.length === 1 &&
        other.token.type === 'text' &&
        !other.token.content &&
        other.content === token.markup[0]
      ) {
        context?.tokens.set(
          token,
          token.nesting > 0 ? [...other.units, ...own.units] : [...own.units, ...other.units],
        );
        context?.tokens.set(other.token, []);
      } else context?.tokens.delete(token);
    }
  });
  markdown.inline.ruler2.at('fragments_join', (state) => {
    const context = contexts.get(state.env);
    const tokens = state.tokens;
    let last = 0;
    let level = 0;
    let text: string[] = [];
    let units: (readonly PublicationSourceUnit[])[] = [];
    let valid = true;
    for (let current = 0; current < tokens.length; current++) {
      const token = tokens[current]!;
      if (token.nesting < 0) level--;
      token.level = level;
      if (token.nesting > 0) level++;
      if (token.type === 'text') {
        const mapped = token.content.length ? context?.tokens.get(token) : [];
        text.push(token.content);
        if (mapped?.length === token.content.length) units.push(mapped);
        else valid = false;
        if (tokens[current + 1]?.type === 'text') continue;
        token.content = text.join('');
        if (valid)
          context?.tokens.set(
            token,
            units.flatMap((part) => [...part]),
          );
        else context?.tokens.delete(token);
        text = [];
        units = [];
        valid = true;
      }
      tokens[last++] = token;
    }
    tokens.length = last;
  });
  markdown.core.ruler.at('inline', (state) => {
    const context = contexts.get(state.env);
    for (const token of state.tokens)
      if (token.type === 'inline') {
        const prior = context?.inline;
        const mapped = context?.tokens.get(token);
        if (context) context.inline = mapped ? { text: token.content, bits: mapped } : undefined;
        state.md.inline.parse(token.content, state.md, state.env, token.children!);
        if (context) context.inline = prior;
      }
  });
  return {
    parse(text, bits) {
      const env = {};
      const context: ParseContext = { bits, tokens: new WeakMap(), referencePayloads: new Map() };
      contexts.set(env, context);
      const tokens = markdown.parse(text, env);
      return {
        tokens,
        sensitivity: (token) => context.tokens.get(token),
        ownedSources: (token) => owned.get(token) ?? [],
        payloads: (token) => payloads.get(token) ?? [],
        reference: (token) => references.get(token),
      };
    },
  };
}
