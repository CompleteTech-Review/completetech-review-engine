import { describe, expect, it } from 'vitest';
import { parseBoundedXml, XML_MAX_TEXT } from '../src/xml.js';

const limits = { maxBytes: 64 * 1024, maxDepth: 4, maxElements: 8 };
const parse = (body: string) => parseBoundedXml(Buffer.from(`<root>${body}</root>`), limits);
const padding = ' '.repeat(XML_MAX_TEXT);

describe('bounded XML structural text tracking', () => {
  it.each([
    ['plain text', padding + 'unexpected'],
    ['decoded character reference', padding + '&#117;'],
    ['CDATA', '<![CDATA[' + padding + 'unexpected]]>'],
    ['later CDATA', padding + '<![CDATA[unexpected]]>'],
    ['mixed chunks', padding.slice(0, 2048) + '<![CDATA[' + padding.slice(2048) + ']]>unexpected'],
    ['text after child', padding + '<child/>unexpected'],
    ['non-XML whitespace', padding + '&#160;'],
  ])('tracks non-whitespace after the retained text limit: %s', (_label, body) => {
    const root = parse(body);
    expect(root.text).toBe(padding);
    expect(root.hasNonWhitespaceText).toBe(true);
  });

  it('keeps the flag set across later whitespace chunks while capping retained text', () => {
    const root = parse('x' + padding + '<![CDATA[' + padding + ']]>');
    expect(root.hasNonWhitespaceText).toBe(true);
    expect(root.text).toBe('x' + padding.slice(1));
    expect(root.text.length).toBe(XML_MAX_TEXT);
  });

  it('accepts XML whitespace across long plain, decoded and CDATA chunks', () => {
    const root = parse(padding + '&#13;&#10;&#9;&#32;<![CDATA[' + padding + ']]>');
    expect(root.hasNonWhitespaceText).toBe(false);
    expect(root.text).toBe(padding);
  });

  it('tracks only direct text and leaves child text on its own element', () => {
    const root = parse(padding + '<child>content</child>');
    expect(root.hasNonWhitespaceText).toBe(false);
    expect(root.children[0]?.hasNonWhitespaceText).toBe(true);
    expect(root.children[0]?.text).toBe('content');
  });
});
