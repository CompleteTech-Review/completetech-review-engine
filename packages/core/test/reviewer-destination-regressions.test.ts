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

describe('formatted removed bodies and closed HTML attributes', () => {
  it('does not disclose a shortened installation body hidden by image formatting', () => {
    for (const body of ['AAA**BBB**.CCC**DDD**.EEE**FFF**', 'AbC**'.repeat(164) + '.DeF.GhIJ']) {
      const output = sanitizePublishedText(`before ghs_123_![${body}](x)SECRETTAIL9 SENTINEL`);
      expect(output).not.toContain('SECRETTAIL9');
      expect(output).not.toContain('ghs');
      expect(output).toContain('SENTINEL');
    }
  });
  it.each([' ', '\t', '\n', '&#32;', '&Tab;', '&nbsp;', '&#x200b;', '&quot;', '"'])(
    'preserves evidence after closed attribute value %s',
    (value) => {
      for (const quote of ["'", '"']) {
        if (value === quote) continue;
        const output = sanitizePublishedText(
          `before <input password=${quote}${value}${quote}> PUBLIC_EVIDENCE SENTINEL`,
        );
        expect(output).toContain('PUBLIC\\_EVIDENCE');
        expect(output).toContain('SENTINEL');
      }
    },
  );
});

it.each(['"', '&quot;', '&#x200b;'])(
  'preserves quoted prose after a closed attribute containing %s',
  (value) => {
    const output = sanitizePublishedText(
      `before <input password='${value}'> "ordinary evidence" SENTINEL`,
    );
    expect(output).toContain('ordinary evidence');
    expect(output).toContain('SENTINEL');
  },
);

describe('nested image alt recognition', () => {
  it('protects installation bodies through nested parsed formatting', () => {
    for (const body of [
      'AAA**BBB**.CCC**DDD**.EEE**FFF**',
      'AAA**BBB**.CCC**DDD**.EEE**FFF**'.repeat(25),
    ]) {
      const input = `before ghs_123_![![${body}](x)](x)SECRETTAIL9 SENTINEL`;
      const output = sanitizePublishedText(input);
      expect(output).not.toContain('SECRETTAIL9');
      expect(output).not.toContain('ghs');
      expect(output).toContain('before');
      expect(output).toContain('SENTINEL');
    }
  });
  it.each(['pass**word**=', 'pass`word`=', 'B**earer** '])(
    'protects generic header %s in nested alt',
    (header) => {
      const output = sanitizePublishedText(`before ![![${header}](x)](x)HIDDENSECRETXYZ9 SENTINEL`);
      expect(output).not.toContain('HIDDENSECRETXYZ9');
      expect(output).toContain('before');
      expect(output).toContain('SENTINEL');
    },
  );
});

it.each(['pass[**word**](x)=', 'pass`word`='])(
  'recognizes %s through three nested images',
  (header) => {
    const output = sanitizePublishedText(
      `before ![![![${header}](x)](x)](x)HIDDENSECRETXYZ9 SENTINEL`,
    );
    expect(output).not.toContain('HIDDENSECRETXYZ9');
    expect(output).toContain('SENTINEL');
  },
);
it('does not remove literal code punctuation or whitespace to invent hidden body length', () => {
  for (const body of ['ABC`***`DEF', 'ABC DEF']) {
    const output = sanitizePublishedText(`before ghs_1![![${body}](x)](x)TAIL SENTINEL`);
    expect(output).toContain('TAIL');
    expect(output).toContain('SENTINEL');
  }
});

describe('nested image fields and empty formatting gaps', () => {
  it.each(['![![x](x "password=&quot;")](x)', '![<i a="password=&quot;">](x)'])(
    'protects nested field %s',
    (owner) => {
      const output = sanitizePublishedText(
        `before ${owner} FIRSTPART HIDDENSECRETXYZ9&quot; SENTINEL`,
      );
      expect(output).not.toContain('HIDDENSECRETXYZ9');
      expect(output).toContain('before');
      expect(output).toContain('SENTINEL');
    },
  );
  it.each(['<!--password=-->', '<!--Bearer -->', '![password=](x)', '<i title="password=">'])(
    'protects scalar following empty formatting after %s',
    (owner) => {
      for (const gap of [' ', '\t', '\n']) {
        const output = sanitizePublishedText(`before ${owner}<i>${gap}HIDDENSECRETXYZ9 SENTINEL`);
        expect(output).not.toContain('HIDDENSECRETXYZ9');
        expect(output).toContain('before');
        expect(output).toContain('SENTINEL');
      }
    },
  );
});

it.each([
  '![![x](password=&quot;)](x)',
  '![[x](x "password=&quot;")](x)',
  '![<!--password=&quot;-->](x)',
])('protects a nested parser-owned field in %s', (owner) => {
  const output = sanitizePublishedText(`before ${owner} FIRSTPART HIDDENSECRETXYZ9&quot; SENTINEL`);
  expect(output).not.toContain('HIDDENSECRETXYZ9');
  expect(output).toContain('SENTINEL');
});
it('preserves evidence after a completed nested HTML credential attribute', () => {
  const output = sanitizePublishedText('before ![<i password=" ">](x) PUBLIC_EVIDENCE SENTINEL');
  expect(output).toContain('PUBLIC\\_EVIDENCE');
  expect(output).toContain('SENTINEL');
});

describe('partially hidden quoted credentials', () => {
  const owners = [
    (value: string) => `<!--${value}-->`,
    (value: string) => `<i a="${value.replaceAll('"', '&quot;')}">`,
    (value: string) => `![${value}](x)`,
    (value: string) => `\\href{${value}}{}`,
  ];
  it.each(owners)('protects quoted continuations after a partially hidden value', (owner) => {
    for (const quote of ['"', "'", '&quot;', '&#39;'])
      for (const inner of [' ', '\t', '\n'])
        for (const prefix of ['', 'ghs_' + 'a'.repeat(24)])
          for (const gap of ['', ' ', '\t', '\n']) {
            const close = quote === '&quot;' ? '"' : quote === '&#39;' ? "'" : quote;
            const input = `before ${prefix}${owner(`password=${quote}first${inner}part `)}${gap}SECRETTARGET${close} SENTINEL`;
            const output = sanitizePublishedText(input);
            expect(output).not.toContain('SECRETTARGET');
            expect(output).toContain('before');
            expect(output).toContain('SENTINEL');
          }
  });
});

describe('formatting and escaped payload recognition', () => {
  it('retains token underscores in formatted link labels', () => {
    const output = sanitizePublishedText(
      'before ghs[_123_](x)AbCdEf0123456789AbCdEf.PAYLOADsecretXYZ987.SIGNATUREsecretXYZ987 SENTINEL',
    );
    expect(output).not.toContain('secretXYZ987');
    expect(output).toContain('before');
    expect(output).toContain('SENTINEL');
  });
  it.each(['&bsol;', '&#92;', '&#x5c;'])('protects escaped quote state with %s', (escape) => {
    for (const prefix of ['', 'ghs_' + 'a'.repeat(24)]) {
      const output = sanitizePublishedText(
        `before ${prefix}\\href{password="first ${escape}"inner }{} SECRETTARGET" SENTINEL`,
      );
      expect(output).not.toContain('SECRETTARGET');
      expect(output).toContain('SENTINEL');
    }
  });
  it.each(['<!--password=-->', '<!--Bearer -->', '![password=](x)', '<i title="password=">'])(
    'protects scalars after attributed formatting for %s',
    (owner) => {
      for (const attr of ['class=""', 'class="diagnostic"'])
        for (const gap of [' ', '\t', '\n']) {
          const output = sanitizePublishedText(
            `before ${owner}<span ${attr}>${gap}HIDDENSECRETXYZ9</span> SENTINEL`,
          );
          expect(output).not.toContain('HIDDENSECRETXYZ9');
          expect(output).toContain('before');
          expect(output).toContain('SENTINEL');
        }
    },
  );
});

describe('immutable parser-accepted payload observations', () => {
  const owners = [
    (prefix: string) =>
      `${prefix}\\href{password=&quot;first &amp;quot; }{} SECRETTARGET" SENTINEL`,
    (prefix: string) =>
      `${prefix}![x](x "password=&quot;first &amp;quot; ") SECRETTARGET" SENTINEL`,
    (prefix: string) => `${prefix}[x](x "password=&quot;first &amp;quot; ") SECRETTARGET" SENTINEL`,
    (prefix: string) =>
      `${prefix}![x][ref] SECRETTARGET" SENTINEL\n\n[ref]: x "password=&quot;first &amp;quot; "`,
  ];
  it.each(owners)('protects the original unfinished quoted state', (owner) => {
    for (const prefix of ['', 'ghs_' + 'a'.repeat(24)]) {
      const output = sanitizePublishedText(`before ${owner(prefix)}`);
      expect(output).not.toContain('SECRETTARGET');
      expect(output).toContain('before');
      expect(output).toContain('SENTINEL');
    }
  });
});

describe('valueless break tags in pending credentials', () => {
  it.each(['<br>', '<br/>', '<wbr>', '<wbr/>'])('protects scalar continuations after %s', (tag) => {
    for (const header of ['<!--password=-->', '<!--Bearer -->'])
      for (const gap of [' ', '\t', '\n']) {
        const output = sanitizePublishedText(`before ${header}${tag}${gap}SECRETTARGET SENTINEL`);
        expect(output).not.toContain('SECRETTARGET');
        expect(output).toContain('before');
        expect(output).toContain('SENTINEL');
      }
  });
  it('preserves evidence after established whole URL and completed empty attributes', () => {
    for (const input of [
      '<!--password=-->https://safe.test/private "ordinary evidence" SENTINEL',
      '<input password=""> "ordinary evidence" SENTINEL',
    ]) {
      const output = sanitizePublishedText(input);
      expect(output).toContain('ordinary evidence');
      expect(output).toContain('SENTINEL');
    }
  });
});

describe('empty parser-owned formatting gaps', () => {
  it.each(['<span/>', '<i/>', '<span />', '<span class="diagnostic"/>', '<!---->', '<!-- -->'])(
    'protects pending credentials through %s',
    (gapOwner) => {
      for (const header of ['password=', 'Bearer ', 'pass&#119;ord=', 'B&#101;arer '])
        for (const prefix of ['', 'ghs_' + 'a'.repeat(24)])
          for (const space of [' ', '\t', '\n']) {
            const result = sanitizePublishedText(
              `before ${prefix}<!--${header}-->${gapOwner}${space}SECRETTARGET SENTINEL`,
            );
            expect(result).not.toContain('SECRETTARGET');
            expect(result).toContain('before');
            expect(result).toContain('SENTINEL');
          }
    },
  );
});

describe('recognition-empty owned comments', () => {
  it.each(['&#x200b;', '&#32;', '&#x20;', '&Tab;', '&#9;', '&#10;', '&#xE000;CTRQK0&#xE001;'])(
    'protects continuation after %s',
    (payload) => {
      for (const header of ['password=', 'Bearer ', 'pass&#119;ord=', 'B&#101;arer '])
        for (const prefix of ['', 'ghs_' + 'a'.repeat(24)])
          for (const gap of [' ', '\t', '\n']) {
            const output = sanitizePublishedText(
              `before ${prefix}<!--${header}--><!--${payload}-->${gap}SECRETTARGET SENTINEL`,
            );
            expect(output).not.toContain('SECRETTARGET');
            expect(output).toContain('before');
            expect(output).toContain('SENTINEL');
          }
    },
  );
  it('keeps a nonempty comment distinct from an empty formatting gap', () => {
    const output = sanitizePublishedText(
      'before <!--password=--><!--ordinary--> FOLLOWING SENTINEL',
    );
    expect(output).toContain('FOLLOWING');
    expect(output).toContain('SENTINEL');
  });
});

describe('visible headers and recognition-empty CDATA', () => {
  it.each(['password=', 'Bearer ', 'pass**word**=', 'B**earer** '])(
    'protects %s through empty formatting',
    (header) => {
      for (const owner of ['<!---->', '<i>', '<br>', '<!--&#32;-->'])
        for (const gap of [' ', '\t', '\n'])
          for (const value of header.replaceAll('*', '').startsWith('Bearer')
            ? ['SECRETTARGET']
            : ['SECRETTARGET', '"FIRSTPART SECRETTARGET"']) {
            const output = sanitizePublishedText(`before ${header}${owner}${gap}${value} SENTINEL`);
            expect(output).not.toContain('SECRETTARGET');
            expect(output).toContain('before');
            expect(output).toContain('SENTINEL');
          }
    },
  );
  it.each(['', ' ', '&#32;', '&#x200b;', '&#xE000;CTRQK0&#xE001;'])(
    'protects a pending value through empty CDATA %s',
    (payload) => {
      for (const header of ['password=', 'Bearer ', 'pass&#119;ord='])
        for (const prefix of ['', 'ghs_' + 'a'.repeat(24)])
          for (const gap of [' ', '\t', '\n']) {
            const output = sanitizePublishedText(
              `before ${prefix}<!--${header}--><![CDATA[${payload}]]>${gap}SECRETTARGET SENTINEL`,
            );
            expect(output).not.toContain('SECRETTARGET');
            expect(output).toContain('before');
            expect(output).toContain('SENTINEL');
          }
    },
  );
  it('preserves evidence after established removed values', () => {
    for (const input of [
      'password=https://safe.test/private "ordinary evidence" SENTINEL',
      '<!--password=-->https://safe.test/private "ordinary evidence" SENTINEL',
      '<input password=""> "ordinary evidence" SENTINEL',
      '<!--password=-->person@example.test "ordinary evidence" SENTINEL',
    ]) {
      const output = sanitizePublishedText(input);
      expect(output).toContain('ordinary evidence');
      expect(output).toContain('SENTINEL');
    }
  });
});

it('preserves following evidence after a nonempty CDATA value', () => {
  const output = sanitizePublishedText(
    'before <!--password=--><![CDATA[ordinary]]> FOLLOWING SENTINEL',
  );
  expect(output).toContain('FOLLOWING');
  expect(output).toContain('SENTINEL');
});

it.each(['class=""', 'class="diagnostic"', 'id="detail"'])(
  'protects visible pending credentials through presentation attributes %s',
  (attribute) => {
    for (const header of ['password=', 'Bearer ']) {
      const output = sanitizePublishedText(
        `before ${header}<span ${attribute}> SECRETTARGET</span> SENTINEL`,
      );
      expect(output).not.toContain('SECRETTARGET');
      expect(output).toContain('before');
      expect(output).toContain('SENTINEL');
    }
  },
);

describe('overlong credential key after another assignment', () => {
  it.each([500, 501, 502])('protects neighboring plain assignments at boundary %s', (length) => {
    const input = `password=one,${'A'.repeat(length)}secret = "TWOPARTSECRET" SENTINEL`;
    const output = sanitizePublishedText(input, { maxLength: 65535 });
    expect(output).not.toContain('TWOPARTSECRET');
    expect(output).not.toContain('one');
    expect(output).toContain('SENTINEL');
  });
  it.each(['=', ':'])('bounds plain overlong key work with delimiter %s', (delimiter) => {
    const input = 'A'.repeat(190_000) + `password ${delimiter} "SECRETTARGET" SENTINEL`;
    const start = process.cpuUsage();
    const output = sanitizePublishedText(input, { maxLength: 65535 });
    const elapsed = process.cpuUsage(start);
    expect(output).not.toContain('SECRETTARGET');
    expect(elapsed.user + elapsed.system).toBeLessThan(1_500_000);
  });
  it.each([499, 500, 501, 502, 1000, 1100])(
    'protects neighboring values with %s prefix characters',
    (length) => {
      for (const separator of [',', ';'])
        for (const quote of ['"', "'"]) {
          const input = `before password=one${separator}${'A'.repeat(length)}secret = ${quote}SECRETTARGET${quote} SENTINEL`;
          const output = sanitizePublishedText(input, { maxLength: 65535 });
          expect(output).not.toContain('one');
          expect(output).not.toContain('SECRETTARGET');
          expect(output).toContain('before');
          expect(output).toContain('SENTINEL');
        }
    },
  );
});

it.each([501, 1000])(
  'protects overlong quoted and suffix credential names of length %s',
  (length) => {
    for (const name of ['A'.repeat(length) + 'secret', 'secret' + 'A'.repeat(length)])
      for (const key of [name, `"${name}"`, `'${name}'`]) {
        const output = sanitizePublishedText(
          `before password=one,${key} = "SECRETTARGET" SENTINEL`,
          { maxLength: 65535 },
        );
        expect(output).not.toContain('SECRETTARGET');
        expect(output).toContain('before');
        expect(output).toContain('SENTINEL');
      }
  },
);

it('protects an overlong credential key revealed by an entity without dropping later evidence', () => {
  const input = `before password=one,${'A'.repeat(500)}&#65;secret = "SECRETTARGET" SENTINEL`;
  const output = sanitizePublishedText(input, { maxLength: 65535 });
  expect(output).not.toContain('SECRETTARGET');
  expect(output).toContain('before');
  expect(output).toContain('SENTINEL');
});
it('preserves an unrelated overlong ordinary key', () => {
  const input = `before ${'A'.repeat(501)}ordinary = "PUBLIC_EVIDENCE" SENTINEL`;
  const output = sanitizePublishedText(input, { maxLength: 65535 });
  expect(output).toContain('PUBLIC\\_EVIDENCE');
  expect(output).toContain('SENTINEL');
});

describe('overlong credential keys in projected and owned fields', () => {
  it.each([499, 500, 501, 502, 1000, 1100])('protects formatted canonical key at %s', (length) => {
    for (const join of ['<i>secret', '<!---->secret', '**A**secret', '[secret](x)']) {
      const input = `before password=one,${'A'.repeat(length)}${join} = "SECRETTARGET" SENTINEL`;
      const output = sanitizePublishedText(input, { maxLength: 65535 });
      expect(output).not.toContain('SECRETTARGET');
      expect(output).toContain('before');
      expect(output).toContain('SENTINEL');
    }
  });
  it.each([
    (field: string) => `<!--${field}-->`,
    (field: string) => `<i a="${field}">`,
    (field: string) => `![${field}](x)`,
    (field: string) => `\\href{${field}}{}`,
  ])('protects an overlong owned pending header', (owner) => {
    for (const length of [499, 500, 501, 502, 1000, 1100])
      for (const gap of [' ', '\t', '\n']) {
        const output = sanitizePublishedText(
          `before ${owner('A'.repeat(length) + 'secret=')}${gap}"FIRSTPART SECRETTARGET" SENTINEL`,
          { maxLength: 65535 },
        );
        expect(output).not.toContain('SECRETTARGET');
        expect(output).toContain('before');
        expect(output).toContain('SENTINEL');
      }
  });
});

describe('owned complete credential keys followed by an outside delimiter', () => {
  it.each([
    (field: string) => `<!--${field}-->`,
    (field: string) => `<i a='${field}' b="note">`,
    (field: string) => `![${field}](x "note")`,
    (field: string) => `\\href{${field}}{}`,
    (field: string) => `[](${field})`,
  ])('recognizes complete quoted keys only with an outside delimiter', (owner) => {
    for (const quote of ['&quot;', '&#34;', '&#39;', '"'])
      for (const length of [0, 501])
        for (const delimiter of ['=', ':']) {
          const key = `${quote}${'A'.repeat(length)}password${quote}`;
          const output = sanitizePublishedText(
            `${owner(key)} ${delimiter} "SECRETTARGET" SENTINEL`,
            { maxLength: 65535 },
          );
          expect(output).not.toContain('SECRETTARGET');
          expect(output).toContain('SENTINEL');
          const control = sanitizePublishedText(`${owner(key)} ordinary evidence SENTINEL`, {
            maxLength: 65535,
          });
          expect(control).toContain('ordinary evidence');
          expect(control).toContain('SENTINEL');
        }
  });
  it.each([
    (field: string) => `<!-- ${field} -->`,
    (field: string) => `<i a="${field}">`,
    (field: string) => `![${field}](x)`,
    (field: string) => `\\href{${field}}{}`,
  ])('protects a credential value following an owned key', (owner) => {
    for (const length of [0, 500, 501, 510])
      for (const delimiter of ['=', ':'])
        for (const gap of ['', ' ', '\t'])
          for (const value of ['SYNTHETIC_VALUE_7931', '"SYNTHETIC_VALUE_7931"']) {
            const key = 'A'.repeat(length) + 'password' + 'B'.repeat(length);
            const result = sanitizePublishedText(
              `${owner(key)}${gap}${delimiter}${value} KEEP_EVIDENCE_4826`,
              { maxLength: 65535 },
            );
            expect(result).not.toContain('SYNTHETIC');
            expect(result).toContain('KEEP');
            expect(result).toContain('EVIDENCE');
          }
  });
  it('does not redact following ordinary prose without a delimiter', () => {
    const result = sanitizePublishedText('<!--password--> ordinary evidence SENTINEL');
    expect(result).toContain('ordinary evidence');
    expect(result).toContain('SENTINEL');
  });
  it('retains quoted-key sensitivity when an adjacent installation token consumes the owner', () => {
    for (const owner of [
      (field: string) => `<!--${field}-->`,
      (field: string) => `<i a='${field}'>`,
      (field: string) => `![${field}](x)`,
      (field: string) => `\\href{${field}}{}`,
    ]) {
      const result = sanitizePublishedText(
        `ghs_${'A'.repeat(30)}${owner('&quot;password&quot;')} = "SECRETTARGET" SENTINEL`,
      );
      expect(result).not.toContain('SECRETTARGET');
      expect(result).toContain('SENTINEL');
    }
  });
});

describe('escaped quotes at removed destination boundaries', () => {
  it.each([
    String.raw`before \href{password="first \"}{} PRIVATETAIL7931" SENTINEL`,
    String.raw`before [label](password="\") PRIVATETAIL7931" SENTINEL`,
    String.raw`before ![label](password="\") PRIVATETAIL7931" SENTINEL`,
    String.raw`before \href{password="first &bsol;"}{} PRIVATETAIL7931" SENTINEL`,
    String.raw`before \href{password="first \"}{} PRIVATETAIL7931" SENTINEL https://example.test/path user@example.test`,
  ])('keeps raw pending values private: %s', (input) => {
    const output = sanitizePublishedText(input);
    expect(output).not.toContain('PRIVATETAIL7931');
    expect(output).toContain('SENTINEL');
  });
});

it('preserves completed attributes and public prose beside global URL removal', () => {
  const output = sanitizePublishedText(
    `before <input password='&quot;'> "ordinary evidence" SENTINEL https://example.test/path user@example.test`,
  );
  expect(output).toContain('ordinary evidence');
  expect(output).toContain('SENTINEL');
  expect(output).not.toContain('example.test');
});
