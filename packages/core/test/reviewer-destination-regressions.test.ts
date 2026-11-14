import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

describe('parser accepted destination credentials', () => {
  it.each(['![]', '[]'])('protects %s destination continuations', (label) => {
    for (const [opener, closer] of [
      ['"', '"'],
      ['&quot;', '"'],
      ['{', '}'],
      ['[', ']'],
    ])
      for (const gap of [' ', '\t', '\n']) {
        const result = sanitizePublishedText(
          `before ${label}(password=${opener})${gap}FIRSTPART HIDDENSECRETXYZ9${closer} SENTINEL`,
        );
        expect(result).not.toContain('FIRSTPART');
        expect(result).not.toContain('HIDDENSECRETXYZ9');
        expect(result).toContain('before');
        expect(result).toContain('SENTINEL');
      }
  });
  it('does not decode percent escapes as destination grammar', () => {
    const result = sanitizePublishedText('before ![](password=%22) ORDINARY words SENTINEL');
    expect(result).toContain('ORDINARY words SENTINEL');
  });
});

describe('additional owned credential continuations', () => {
  it.each(['&quot;', '&#34;'])('recognizes encoded closing delimiter %s', (close) => {
    const output = sanitizePublishedText(
      `<!--password=&quot;-->FIRSTPART HIDDENSECRETXYZ9${close} SENTINEL`,
    );
    expect(output).not.toContain('HIDDENSECRETXYZ9');
    expect(output).toContain('SENTINEL');
  });
  it('protects a quoted value after an adjacent owner', () => {
    const output = sanitizePublishedText(
      '<!--password=--><i>"FIRSTPART HIDDENSECRETXYZ9" SENTINEL',
    );
    expect(output).not.toContain('HIDDENSECRETXYZ9');
    expect(output).toContain('SENTINEL');
  });
  it.each(['![x][ref]', '[FIRSTPART HIDDENSECRETXYZ9" SENTINEL][ref]'])(
    'replays accepted reference destination at %s',
    (use) => {
      const output = sanitizePublishedText(
        `before ${use}${use.startsWith('!') ? ' FIRSTPART HIDDENSECRETXYZ9" SENTINEL' : ''}\n\n[ref]: password="`,
      );
      expect(output).not.toContain('HIDDENSECRETXYZ9');
      expect(output).toContain('SENTINEL');
    },
  );
});

describe('reference definition identity', () => {
  it.each(['"', '&quot;', '{', '['])(
    'uses the first normalized definition for opener %s',
    (opener) => {
      const closer = opener === '{' ? '}' : opener === '[' ? ']' : '"';
      for (const before of [true, false]) {
        const use = `before ![x][  ReF  ] FIRSTPART HIDDENSECRETXYZ9${closer} SENTINEL`;
        const definition = `[ref]: password=${opener}\n[REF]: safe`;
        const input = before ? `${definition}\n\n${use}` : `${use}\n\n${definition}`;
        const output = sanitizePublishedText(input);
        expect(output).not.toContain('HIDDENSECRETXYZ9');
        expect(output).toContain('SENTINEL');
      }
    },
  );
  it('ignores a duplicate sensitive definition when the first definition is safe', () => {
    const output = sanitizePublishedText(
      '[ref]: safe\n[REF]: password="\n\nbefore ![x][ref] VISIBLE words SENTINEL',
    );
    expect(output).toContain('VISIBLE words SENTINEL');
  });
});

describe('pending fields and empty attribute occupancy', () => {
  const owners = [
    (x: string) => `<!--${x}-->`,
    (x: string) => `<i a='${x}'>`,
    (x: string) => `![${x}](x)`,
    (x: string) => `\\href{${x}}{}`,
  ];
  it.each(owners)('protects whitespace-separated quoted continuation after a removal', (owner) => {
    for (const middle of ['<i>', '<!-- benign -->', '![benign](x)', '\\href{benign}{}'])
      for (const gap of [' ', '\t', '\n'])
        for (const [open, close] of [
          ['"', '"'],
          ['&quot;', '&quot;'],
          ['{', '}'],
          ['[', ']'],
        ]) {
          const output = sanitizePublishedText(
            `before ${owner('password=')}${middle}${gap}${open}FIRSTPART HIDDENSECRETXYZ9${close} SENTINEL`,
          );
          expect(output).not.toContain('HIDDENSECRETXYZ9');
          expect(output).toContain('SENTINEL');
        }
  });
  it.each(['<input password="">', "<input password=''>", '<i token="">', "<i token=''>"])(
    'preserves evidence after complete %s',
    (owner) => {
      for (const before of ['before ', '']) {
        const output = sanitizePublishedText(`${before}${owner} PUBLIC_EVIDENCE SENTINEL`);
        expect(output).toContain('PUBLIC\\_EVIDENCE');
        expect(output).toContain('SENTINEL');
      }
    },
  );
});

it('retains quoted evidence after a whole removed value under a hidden header', () => {
  const output = sanitizePublishedText(
    '<!--password=-->https://safe.test/private "ordinary evidence" SENTINEL',
  );
  expect(output).toContain('ordinary evidence');
  expect(output).toContain('SENTINEL');
});

it('conservatively redacts an ambiguous quoted continuation after removed markup', () => {
  const output = sanitizePublishedText(
    '<!--password=--><span title="private"> "ordinary evidence" SENTINEL',
  );
  expect(output).not.toContain('ordinary evidence');
  expect(output).toContain('SENTINEL');
});

it('protects a quoted credential after a formatting tag with an attribute', () => {
  const output = sanitizePublishedText(
    '<!--password=--><span title="private"> "FIRSTPART HIDDENSECRETXYZ9" SENTINEL',
  );
  expect(output).not.toContain('HIDDENSECRETXYZ9');
  expect(output).toContain('SENTINEL');
});
