import { TextDecoder } from 'node:util';
import { NormalizationError } from './sarif.js';

export interface XmlLimits {
  readonly maxBytes: number;
  readonly maxDepth: number;
  readonly maxElements: number;
}

export interface XmlElement {
  readonly name: string;
  readonly attributes: ReadonlyMap<string, string>;
  readonly children: XmlElement[];
  /** Character data directly inside the element, kept only up to XML_MAX_TEXT characters. */
  text: string;
  /** True if any direct decoded text or CDATA contains a non-XML-whitespace character. */
  hasNonWhitespaceText: boolean;
}

export const XML_MAX_TEXT = 4096;
const MAX_ATTRIBUTES = 64;
const NAME = /[A-Za-z_][-A-Za-z0-9_.:]*/y;
const SPACE = /[ \t\r\n]*/y;
const DECLARATION =
  /^<\?xml[ \t\n]+version[ \t\n]*=[ \t\n]*(?:"1\.0"|'1\.0')(?:[ \t\n]+encoding[ \t\n]*=[ \t\n]*(?:"[Uu][Tt][Ff]-8"|'[Uu][Tt][Ff]-8'))?(?:[ \t\n]+standalone[ \t\n]*=[ \t\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\n]*\?>/u;
const PUBLIC_ID = /^(?:[- a-zA-Z0-9\r\n()+,./:=?;!*#@$_%]|')*$/u;
const PREDEFINED: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function allowedCharacter(point: number): boolean {
  return (
    point === 0x9 ||
    point === 0xa ||
    point === 0xd ||
    (point >= 0x20 && point <= 0xd7ff) ||
    (point >= 0xe000 && point <= 0xfffd) ||
    (point >= 0x10000 && point <= 0x10ffff)
  );
}

/** Expands only the five predefined entities and character references. */
function decodeEntities(raw: string): string {
  if (!raw.includes('&')) return raw;
  const decoded = raw.replace(/&([^&;<]{1,16});/gu, (_match, entity: string) => {
    if (Object.hasOwn(PREDEFINED, entity)) return PREDEFINED[entity]!;
    const numeric = /^#(?:x([0-9A-Fa-f]{1,6})|([0-9]{1,7}))$/u.exec(entity);
    if (!numeric) throw new NormalizationError('invalid_input');
    const point = numeric[1] === undefined ? Number(numeric[2]) : parseInt(numeric[1], 16);
    if (!allowedCharacter(point)) throw new NormalizationError('invalid_input');
    return String.fromCodePoint(point);
  });
  // Any ampersand left over did not start a complete reference.
  if (raw.replace(/&[^&;<]{1,16};/gu, '').includes('&'))
    throw new NormalizationError('invalid_input');
  return decoded;
}

/**
 * Parses a small, safe XML subset into an element tree. It never resolves external
 * resources. It accepts a matching DOCTYPE with an optional external identifier
 * and rejects internal subsets, custom entities and other processing instructions.
 */
export function parseBoundedXml(input: Uint8Array, limits: XmlLimits): XmlElement {
  if (!(input instanceof Uint8Array)) throw new NormalizationError('invalid_input');
  if (input.byteLength > limits.maxBytes) throw new NormalizationError('size_limit');
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(input).replace(/\r\n?/gu, '\n');
  } catch {
    throw new NormalizationError('invalid_input');
  }
  for (const character of source) {
    if (!allowedCharacter(character.codePointAt(0)!)) throw new NormalizationError('invalid_input');
  }
  const fail = (): never => {
    throw new NormalizationError('invalid_input');
  };
  const stack: XmlElement[] = [];
  let root: XmlElement | undefined;
  let elements = 0;
  let doctypeName: string | undefined;
  let index = 0;
  const name = (): string => {
    NAME.lastIndex = index;
    const match = NAME.exec(source) ?? fail();
    index = NAME.lastIndex;
    return match[0];
  };
  const space = (): number => {
    SPACE.lastIndex = index;
    SPACE.exec(source);
    const skipped = SPACE.lastIndex - index;
    index = SPACE.lastIndex;
    return skipped;
  };
  const appendText = (value: string): void => {
    const current = stack.at(-1) ?? fail();
    if (!current.hasNonWhitespaceText && /[^ \t\r\n]/u.test(value))
      current.hasNonWhitespaceText = true;
    if (current.text.length < XML_MAX_TEXT)
      current.text = (current.text + value).slice(0, XML_MAX_TEXT);
  };
  const quoted = (): string => {
    const quote = source[index];
    if (quote !== '"' && quote !== "'") return fail();
    const end = source.indexOf(quote, index + 1);
    if (end < 0) return fail();
    const value = source.slice(index + 1, end);
    index = end + 1;
    return value;
  };

  if (source.startsWith('<?xml')) {
    const declaration = DECLARATION.exec(source) ?? fail();
    index = declaration[0].length;
  }

  while (index < source.length) {
    const next = source.indexOf('<', index);
    if (next !== index) {
      const end = next < 0 ? source.length : next;
      const value = source.slice(index, end);
      if (stack.length === 0) {
        if (/[^ \t\n]/u.test(value)) fail();
      } else {
        if (value.includes(']]>')) fail();
        appendText(decodeEntities(value));
      }
      index = end;
      continue;
    }
    if (source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4);
      if (end < 0 || source.slice(index + 4, end + 1).includes('--')) fail();
      index = end + 3;
    } else if (source.startsWith('<![CDATA[', index)) {
      const end = source.indexOf(']]>', index + 9);
      if (end < 0 || stack.length === 0) fail();
      appendText(source.slice(index + 9, end));
      index = end + 3;
    } else if (source.startsWith('<!DOCTYPE', index)) {
      if (root || doctypeName !== undefined) fail();
      index += '<!DOCTYPE'.length;
      if (space() === 0) fail();
      doctypeName = name();
      if (space() > 0 && source[index] !== '>') {
        const kind = name();
        if ((kind !== 'SYSTEM' && kind !== 'PUBLIC') || space() === 0) fail();
        if (kind === 'PUBLIC' && (!PUBLIC_ID.test(quoted()) || space() === 0)) fail();
        quoted();
        space();
      }
      if (source[index++] !== '>') fail();
    } else if (source.startsWith('<!', index) || source.startsWith('<?', index)) {
      fail();
    } else if (source.startsWith('</', index)) {
      index += 2;
      const closing = name();
      space();
      if (source[index] !== '>' || stack.pop()?.name !== closing) fail();
      index += 1;
    } else {
      index += 1;
      if (root && stack.length === 0) fail();
      const element: XmlElement = {
        name: name(),
        attributes: new Map<string, string>(),
        children: [],
        text: '',
        hasNonWhitespaceText: false,
      };
      if (!root && doctypeName !== undefined && doctypeName !== element.name) fail();
      if (++elements > limits.maxElements) throw new NormalizationError('size_limit');
      if (stack.length + 1 > limits.maxDepth) throw new NormalizationError('depth_limit');
      const attributes = element.attributes as Map<string, string>;
      for (;;) {
        const separated = space() > 0;
        if (source.startsWith('/>', index) || source[index] === '>') break;
        if (!separated) fail();
        const key = name();
        space();
        if (source[index] !== '=') fail();
        index += 1;
        space();
        const raw = quoted();
        if (raw.includes('<') || attributes.has(key) || attributes.size >= MAX_ATTRIBUTES) fail();
        attributes.set(key, decodeEntities(raw.replace(/[\t\r\n]/gu, ' ')));
      }
      const parent = stack.at(-1);
      if (parent) parent.children.push(element);
      else root = element;
      if (source.startsWith('/>', index)) index += 2;
      else {
        index += 1;
        stack.push(element);
      }
    }
  }
  if (!root || stack.length > 0) fail();
  return root!;
}

/** Direct children with the given name. */
export function childElements(element: XmlElement, name: string): XmlElement[] {
  return element.children.filter((child) => child.name === name);
}
