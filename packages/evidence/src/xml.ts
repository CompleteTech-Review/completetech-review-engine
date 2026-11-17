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
}

export const XML_MAX_TEXT = 4096;
const MAX_ATTRIBUTES = 64;
const NAME = /[A-Za-z_][-A-Za-z0-9_.:]*/y;
const SPACE = /[ \t\r\n]*/y;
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
    if (entity in PREDEFINED) return PREDEFINED[entity]!;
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
 * resources: a DOCTYPE without an internal subset is skipped, an internal subset,
 * custom entities and processing instructions other than the declaration are
 * rejected. Size, nesting depth and element count are bounded before allocation grows.
 */
export function parseBoundedXml(input: Uint8Array, limits: XmlLimits): XmlElement {
  if (!(input instanceof Uint8Array)) throw new NormalizationError('invalid_input');
  if (input.byteLength > limits.maxBytes) throw new NormalizationError('size_limit');
  let source: string;
  try {
    source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(input);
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
  let doctypeAllowed = true;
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
    const current = stack.at(-1);
    if (!current) {
      if (value.trim()) fail();
      return;
    }
    if (current.text.length < XML_MAX_TEXT)
      current.text = (current.text + value).slice(0, XML_MAX_TEXT);
  };

  if (source.startsWith('<?xml')) {
    const end = source.indexOf('?>');
    if (end < 0) fail();
    const declaration = source.slice(5, end);
    if (!/^\s/u.test(declaration)) fail();
    const encoding = /encoding\s*=\s*["']([^"']*)["']/u.exec(declaration);
    if (encoding && encoding[1]!.toLowerCase() !== 'utf-8') fail();
    index = end + 2;
  }

  while (index < source.length) {
    const next = source.indexOf('<', index);
    if (next !== index) {
      const end = next < 0 ? source.length : next;
      appendText(decodeEntities(source.slice(index, end)));
      index = end;
      continue;
    }
    if (source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4);
      if (end < 0) fail();
      index = end + 3;
    } else if (source.startsWith('<![CDATA[', index)) {
      const end = source.indexOf(']]>', index + 9);
      if (end < 0 || stack.length === 0) fail();
      appendText(source.slice(index + 9, end));
      index = end + 3;
    } else if (source.startsWith('<!DOCTYPE', index)) {
      const end = source.indexOf('>', index);
      if (!doctypeAllowed || end < 0 || source.slice(index, end).includes('[')) fail();
      doctypeAllowed = false;
      index = end + 1;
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
      doctypeAllowed = false;
      const element: XmlElement = {
        name: name(),
        attributes: new Map<string, string>(),
        children: [],
        text: '',
      };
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
        const quote = source[index];
        if (quote !== '"' && quote !== "'") fail();
        const end = source.indexOf(quote!, index + 1);
        if (end < 0) fail();
        const raw = source.slice(index + 1, end);
        if (raw.includes('<') || attributes.has(key) || attributes.size >= MAX_ATTRIBUTES) fail();
        attributes.set(key, decodeEntities(raw.replace(/[\t\r\n]/gu, ' ')));
        index = end + 1;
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
