import { describe, expect, it } from 'vitest';
import { sanitizePublishedText } from '../src/sanitize.js';

const first = 'syntheticfirstvalue';
const second = 'syntheticsecondvalue';

describe('credential name boundaries (#1117)', () => {
  it('protects adjacent values across the bounded-name edge', () => {
    for (const length of [499, 500, 501, 502, 1001, 1101, 4096]) {
      for (const name of [`${'A'.repeat(length)}secret`, `secret${'A'.repeat(length)}`]) {
        for (const key of [name, `"${name}"`, `'${name}'`, `"db/${name}"`]) {
          for (const separator of [',', ';', ', ', ';\n']) {
            for (const delimiter of ['=', ' = ', ':\t']) {
              for (const value of [second, `"${second}"`, `'${second}'`, `["${second}"]`]) {
                for (const previous of [
                  `password=${first}`,
                  `"password"="${first}"`,
                  `'password'='${first}'`,
                ]) {
                  const input = `${previous}${separator}${key}${delimiter}${value} END`;
                  const result = sanitizePublishedText(input, { maxLength: 65535 });
                  expect(result, input).not.toContain(first);
                  expect(result, input).not.toContain(second);
                  expect(result, input).not.toContain('CTRNAME');
                  expect(result, input).toContain('REDACTED');
                }
              }
            }
          }
        }
      }
    }
  }, 20_000);

  it('redacts after decoding delimiters, quotes and private controls', () => {
    const key = `${'A'.repeat(501)}secret`;
    for (const input of [
      `password=${first},${key} = &quot;${second}&quot;`,
      `password=${first},${key} &#61; "${second}"`,
      `password=${first},"${'A'.repeat(501)} secret" &#61; "${second}"`,
      `password=${first},'${'A'.repeat(501)} secret' &#61; "${second}"`,
      `password=${first},${key} = \\"${second}\\"`,
      `password=${first},${key.replace('secret', 'se&#x200b;cret')} = "${second}"`,
      `\`password=${first},${key} = "${second}"\``,
      `\n\n\`\`\`text\npassword=${first},${key} = "${second}"\n\`\`\``,
    ]) {
      for (const maxLength of [31, 1000, 4000, 65535]) {
        const result = sanitizePublishedText(input, { maxLength });
        expect(result, input).not.toContain(first);
        expect(result, input).not.toContain(second);
        expect(result, input).not.toContain('CTRNAME');
      }
    }
  });

  it('redacts complete multiword scalar values across quote encodings and presentation boundaries', () => {
    const tail = 'synthetictailvalue';
    const quotes = ['"', "'", '&quot;', '&apos;', '&#34;', '&#39;', '&#x22;', '&#x27;'];
    for (const length of [0, 499, 500, 501, 502, 1101]) {
      const name = `${'A'.repeat(length)}secret`;
      for (const key of [name, `"${name}"`, `'${name}'`]) {
        for (const quote of quotes) {
          const assignment = `password=${first},${key} = ${quote}${second} ${tail}${quote}, keep=evidence END`;
          for (const input of [
            assignment,
            `**${assignment}**`,
            `\`${assignment}\``,
            `\`\`\`text\n${assignment}\n\`\`\``,
          ]) {
            for (const maxLength of [31, 500, 4000, 65535]) {
              const output = sanitizePublishedText(input, { maxLength });
              expect(output, input).not.toContain(first);
              expect(output, input).not.toContain(second);
              expect(output, input).not.toContain(tail);
              expect(output, input).not.toContain('CTRNAME');
              expect(Array.from(output).length).toBeLessThanOrEqual(maxLength);
              if (maxLength >= 4000) expect(output, input).toContain('keep=evidence END');
            }
          }
        }
      }
    }
  }, 20_000);

  it('recognizes mixed quote encodings and escaped quotes inside complete scalar values', () => {
    for (const [open, close] of [
      ['"', '&quot;'],
      ["'", '&#39;'],
      ['&#34;', '"'],
      ['&apos;', "'"],
      ['&quot;', '&#x22;'],
    ]) {
      for (const name of ['secret', `${'A'.repeat(501)}secret`, `"${'A'.repeat(501)}secret"`]) {
        for (const middle of ['plain', String.raw`\${open}`, `&#92;${open}`, `&#x5c;${open}`]) {
          const input = `password=${first},${name}=${open}${second} ${middle} synthetictailvalue${close} keep=evidence END`;
          const result = sanitizePublishedText(input);
          expect(result, input).not.toContain(first);
          expect(result, input).not.toContain(second);
          expect(result, input).not.toContain('synthetictailvalue');
          expect(result, input).toContain('keep=evidence END');
        }
      }
    }
  });

  it('keeps encoded quote scanning local to credential values', () => {
    for (const [quote, displayed] of [
      ['&quot;', '&amp;quot;'],
      ['&apos;', '&amp;apos;'],
      ['&#034;', '&amp;\\#\u200B034;'],
      ['&#039;', '&amp;\\#\u200B039;'],
      ['&#x022;', '&amp;\\#x022;'],
      ['&#X027;', '&amp;\\#X027;'],
    ]) {
      const input = `secret=${quote}${second} synthetictailvalue${quote}, keep=evidence END`;
      expect(sanitizePublishedText(input)).toBe('secret=\\[REDACTED\\] keep=evidence END');
      const ordinary = `\`keep=${quote}ordinary evidence${quote}\``;
      expect(sanitizePublishedText(ordinary)).toBe(
        `keep=${displayed}ordinary evidence${displayed}`,
      );
    }
    expect(sanitizePublishedText('The &quot;ordinary evidence&quot; remains.')).toBe(
      'The "ordinary evidence" remains.',
    );
  });

  it('redacts an encoded quoted value when the raw input bound cuts off its closing quote', () => {
    const input = `secret=&quot;${second} ${'synthetictailvalue '.repeat(3000)}&quot;`;
    for (const maxLength of [31, 500, 4000]) {
      const result = sanitizePublishedText(input, { maxLength });
      expect(result).not.toContain(second);
      expect(result).not.toContain('synthetictailvalue');
      expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
    }
  });

  it('withholds assignments embedded inside aliased quoted credential names', () => {
    for (const length of [500, 501, 502, 1101]) {
      for (const quote of ['"', "'"]) {
        for (const delimiter of ['=', ':', '&#61;']) {
          for (const name of [
            `${'A'.repeat(length)}secret password${delimiter}CanaryEmbedded`,
            `secret password${delimiter}CanaryEmbedded ${'A'.repeat(length)}`,
          ]) {
            const result = sanitizePublishedText(`${quote}${name}${quote}=value keep=evidence`);
            expect(result).not.toContain('CanaryEmbedded');
            expect(result).toContain('keep=evidence');
          }
          const ordinary = `db:${'A'.repeat(length)}secret ordinary name`;
          expect(
            sanitizePublishedText(`${quote}${ordinary}${quote}=value keep=evidence`),
          ).toContain(ordinary);
        }
      }
    }
  });

  it('preserves long names and ordinary evidence after complete values', () => {
    const key = `${'A'.repeat(501)}secret`;
    expect(sanitizePublishedText(`${key}="${second}" END`)).toBe(`${key}=\\[REDACTED\\] END`);
    expect(sanitizePublishedText(`"${key}"="${second}", "keep": "evidence"`)).toContain(
      '"keep": "evidence"',
    );
    const ordinary = `ordinary${'A'.repeat(1500)} = evidence`;
    expect(sanitizePublishedText(ordinary)).toBe(ordinary);
    expect(sanitizePublishedText('safe \uE000CTRNAME0\uE001secret text')).not.toContain('\uE000');
  });

  it('keeps long keyword-bearing scalar continuations private without an assignment delimiter', () => {
    const continuation = `${'A'.repeat(501)}secret`;
    for (const input of [
      `password=first,${continuation} END`,
      `password="first",${continuation} END`,
      `password=first,"${continuation}" END`,
      `"password"="first";${continuation} END`,
    ]) {
      expect(sanitizePublishedText(input)).not.toContain(continuation);
    }
  });

  it('retains the one-second resource bound on long keyword-free and overlong-key inputs', () => {
    for (const input of [
      'a'.repeat(200_000),
      `"${'A'.repeat(501)}secret"${' '.repeat(190_000)}`,
      `password=${first},${'A'.repeat(190_000)}secret = "${second}"`,
      `password=${first},secret${'A'.repeat(190_000)} = "${second}"`,
      `secret=&quot;${'&#92;&#34; '.repeat(18_000)}${second}&quot;`,
      `secret=&apos;${'&'.repeat(190_000)}${second}`,
      `secret=&quot;${second} tail&quot;; `.repeat(3000),
    ]) {
      const start = performance.now();
      const result = sanitizePublishedText(input, { maxLength: 65535 });
      expect(performance.now() - start).toBeLessThan(1000);
      expect(result).not.toContain(first);
      expect(result).not.toContain(second);
    }
  });
});

describe('stateless installation token presentation boundaries (#1088)', () => {
  const prefix = `ghs_${'A'.repeat(36)}`;
  const tail = 'PayloadCanary_SignatureCanary-TrailingCanary';
  const cases = [
    `${prefix}&#46;${tail}`,
    `${prefix}&period;${tail}`,
    `${prefix}&#x5f;${tail}`,
    `${prefix}&#45;${tail}`,
    `${prefix}\\.${tail}`,
    `${prefix}\\_${tail}`,
    `${prefix}\\-${tail}`,
    `${prefix}**${tail}**`,
    `${prefix}*${tail}*`,
    `${prefix}~~${tail}~~`,
    `${prefix}\`${tail}\``,
    `${prefix}**PayloadCanary**.SignatureCanary-TrailingCanary`,
  ];
  it.each(cases)('keeps the complete raw/decoded token association for %s', (token) => {
    for (const input of [
      token,
      `**${token}**`,
      `\`${token}\``,
      `\n\n\`\`\`text\n${token}\n\`\`\`\n\n`,
    ]) {
      for (const maxLength of [31, 100, 500, 4000]) {
        const result = sanitizePublishedText(`Before ${input}, keep=evidence END`, { maxLength });
        expect(result).not.toContain('PayloadCanary');
        expect(result).not.toContain('SignatureCanary');
        expect(result).not.toContain('TrailingCanary');
        expect(result).not.toContain('AAAA');
        expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
        if (maxLength >= 500) expect(result).toContain('keep=evidence END');
      }
    }
  });

  it('redacts a formatted token tail when the raw bound cuts off its closing marker', () => {
    const input = `${prefix}**${'PayloadCanary'.repeat(1000)}**`;
    for (const maxLength of [31, 100, 500]) {
      const result = sanitizePublishedText(input, { maxLength });
      expect(result).not.toContain('PayloadCanary');
      expect(result).not.toContain('AAAA');
      expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
    }
  });

  it('protects every raw-cut split of flat span closers and encoded token units', () => {
    for (const maxLength of [100, 500, 4000]) {
      const rawLimit = Math.max(1000, maxLength * 4);
      for (const marker of ['**', '***', '~~', '`'.repeat(2), '`'.repeat(4), '`'.repeat(20)]) {
        for (const unit of [marker, '&#46;', '&#95;', '&#x2e;', '&period;', String.raw`\_`]) {
          for (let split = 0; split < unit.length; split++) {
            const start = `${prefix}${marker}PayloadCanary`;
            const input =
              start + 'X'.repeat(rawLimit - 1 - split - start.length) + unit + `Tail${marker} END`;
            const result = sanitizePublishedText(input, { maxLength });
            expect(result, `${marker}/${unit}/${split}/${maxLength}`).not.toContain(
              'PayloadCanary',
            );
            expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
          }
        }
      }
    }
  });

  it('recognizes complete matching code runs of arbitrary bounded width', () => {
    for (const width of [1, 2, 3, 4, 5, 20, 501]) {
      const ticks = '`'.repeat(width);
      const result = sanitizePublishedText(`${prefix}${ticks}${tail}${ticks}, keep=evidence END`);
      expect(result).not.toContain('PayloadCanary');
      expect(result).not.toContain('SignatureCanary');
      expect(result).toContain('keep=evidence END');
    }
  });

  it.each(['**', '`'.repeat(4), '`'.repeat(20)])(
    'preserves separated prose inside a flat %s span',
    (marker) => {
      for (const separator of [
        ' ',
        ', ',
        '; ',
        ': ',
        '&#32;',
        '&#44;',
        '&colon;',
        String.raw`\;`,
      ]) {
        const suffix = `${separator}ordinary evidence${marker} keep=evidence`;
        const input = `${prefix}${marker}PayloadCanary${suffix}`;
        expect(sanitizePublishedText(input)).toBe(sanitizePublishedText(`[REDACTED]${suffix}`));
      }
    },
  );

  it.each(['\u200b', '\ue000'])('tracks pre-bound cuts after removing %j controls', (control) => {
    for (const maxLength of [100, 500, 4000]) {
      const rawLimit = Math.max(1000, maxLength * 4);
      const input = `${prefix}**PayloadCanary${`X${control}${control}`.repeat(rawLimit)}** END`;
      expect(sanitizePublishedText(input, { maxLength })).not.toContain('PayloadCanary');
      for (const unit of ['**', '&#46;', '&period;']) {
        for (let split = 0; split < unit.length; split++) {
          const start = `${prefix}**PayloadCanary${control.repeat(rawLimit + 1)}`;
          const cut = start + 'X'.repeat(rawLimit * 2 - split - start.length) + unit + 'Tail** END';
          const result = sanitizePublishedText(cut, { maxLength });
          expect(result).not.toContain('PayloadCanary');
          expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
        }
      }
    }
  });

  it('retains actual cut positions when markup decoding reveals the token prefix', () => {
    const encoded = `g&#104;s_${'A'.repeat(36)}**PayloadCanary`;
    for (const [input, maxLength] of [
      [`${encoded}${'X'.repeat(5000)}** END`, 65535],
      [`${encoded}${'X\u200b\u200b'.repeat(1000)}** END`, 100],
      [`g&#104;s_${'A'.repeat(36)}\`\`\`\` PayloadCanary${'X'.repeat(5000)} \`\`\`\` END`, 65535],
    ] as const) {
      const result = sanitizePublishedText(input, { maxLength });
      expect(result).not.toContain('PayloadCanary');
      expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
    }
  });

  it.each([1, 2, 4, 20])('recognizes normalized code padding at backtick width %i', (width) => {
    const ticks = '`'.repeat(width);
    for (const padding of [' ', '\n']) {
      for (const suffix of ['', 'TrailingCanary']) {
        const input = `${prefix}${ticks}${padding}PayloadCanary${padding}${ticks}${suffix}, keep=evidence`;
        expect(sanitizePublishedText(input)).toBe('\\[REDACTED\\], keep=evidence');
      }
    }
    const cut = `${prefix}${ticks} PayloadCanary${'X\u200b\u200b'.repeat(1000)} ${ticks} END`;
    expect(sanitizePublishedText(cut, { maxLength: 100 })).not.toContain('PayloadCanary');
    for (const prose of ['  ordinary evidence  ', '\tordinary evidence\t', ' ordinary evidence']) {
      const tail = `${ticks}${prose}${ticks}, keep=evidence`;
      expect(sanitizePublishedText(`${prefix}${tail}`)).toBe(
        sanitizePublishedText(`[REDACTED]${tail}`),
      );
    }
  });

  it.each(['!', '?', '/', '(', ')', '@', '&#33;', String.raw`\!`])(
    'preserves punctuation %s after a token in a flat span',
    (punctuation) => {
      for (const marker of ['**', '`'.repeat(4)]) {
        const suffix = `${punctuation} ordinary evidence${marker}, keep=evidence`;
        expect(sanitizePublishedText(`${prefix}${marker}PayloadCanary${suffix}`)).toBe(
          sanitizePublishedText(`[REDACTED]${suffix}`),
        );
      }
    },
  );

  it('keeps long encoded token scans within the existing one-second bound', () => {
    for (const input of [
      `${prefix}${'&#46;PayloadCanary'.repeat(12_000)}`,
      `${prefix}**${'PayloadCanary'.repeat(14_000)}**`,
      `${prefix}**PayloadCanary** `.repeat(3000),
      `${prefix}\` PayloadCanary \`, `.repeat(2000),
    ]) {
      const start = performance.now();
      const result = sanitizePublishedText(input, { maxLength: 65535 });
      expect(performance.now() - start).toBeLessThan(1000);
      expect(result).not.toContain('PayloadCanary');
      expect(Array.from(result).length).toBeLessThanOrEqual(65535);
    }
  });
});

describe('installation-token removable control entities (#1186)', () => {
  const entities = ['&#x200b;', '&#8203;', '&ZeroWidthSpace;', '&#xE000;', '&#173;', '&#xFE0F;'];
  const prefix = `ghs_${'A'.repeat(36)}`;
  const tail = 'EntityPayloadCanary_EntitySignatureCanary';
  const ticks = '`'.repeat(4);

  it.each(entities)(
    'redacts removable control entity %s without losing the token tail',
    (entity) => {
      for (const token of [
        `${prefix}${entity}${tail}`,
        `${prefix}**${entity}${tail}**`,
        `${prefix}${ticks}${entity}${tail}${ticks}`,
        `**${prefix}${entity}${tail}**`,
        `\`${prefix}${entity}${tail}\``,
        `${prefix}${entity.repeat(3)}${tail}`,
      ]) {
        const input = `${token}, keep=evidence END`;
        const output = sanitizePublishedText(input);
        expect(output, input).not.toContain('EntityPayloadCanary');
        expect(output, input).not.toContain('EntitySignatureCanary');
        expect(output, input).toContain('REDACTED');
        expect(output, input).toContain('keep=evidence END');
      }
    },
  );

  it.each(entities)('crosses transparent formatting controls encoded as %s', (entity) => {
    for (const marker of ['**', ticks]) {
      const input = `${prefix}${marker}${entity}${marker}${tail}, keep=evidence END`;
      expect(sanitizePublishedText(input), input).toBe('\\[REDACTED\\], keep=evidence END');
    }
  });

  it('does not count removable control entities toward the token body minimum', () => {
    const short = `ghs_${'A'.repeat(19)}`;
    for (const entity of entities) {
      for (const token of [`${short}${entity.repeat(25)}`, `${short}**${entity}**`]) {
        const output = sanitizePublishedText(`${token}, keep=evidence END`);
        expect(output).not.toContain('REDACTED');
        expect(output).toContain('A'.repeat(19));
        expect(output).toContain('keep=evidence END');
      }
    }
  });

  it('keeps visible entity and whitespace boundaries separate from token bodies', () => {
    for (const boundary of ['&times;', '&nbsp;', '&#33;', ' ']) {
      const input = `${prefix}${boundary}ordinary evidence END`;
      expect(sanitizePublishedText(input)).toBe(
        sanitizePublishedText(`[REDACTED]${boundary}ordinary evidence END`),
      );
    }
    for (const entity of entities) {
      expect(sanitizePublishedText(`${prefix}${entity} ordinary evidence END`)).toBe(
        '\\[REDACTED\\] ordinary evidence END',
      );
    }
  });

  it('bounds removable control entity scanning without losing separated evidence', () => {
    const input = `${prefix}${'&#x200b;'.repeat(10000)}${tail}, keep=evidence END`;
    const start = performance.now();
    const output = sanitizePublishedText(input, { maxLength: 65535 });
    expect(performance.now() - start).toBeLessThan(1000);
    expect(output).not.toContain('EntityPayloadCanary');
    expect(output).not.toContain('EntitySignatureCanary');
    expect(output).toContain('keep=evidence END');
  });
});

describe('encoded escape associations and known token cuts (#1186)', () => {
  const slashes = ['&bsol;', '&#92;', '&#x5c;', '&#X05C;'];
  const controls = ['', '&#x200b;', '&ZeroWidthSpace;', '&#173;'];

  it.each(slashes)('keeps scalar escape state through %s and removed controls', (slash) => {
    for (const [literal, encoded] of [
      ['"', '&quot;'],
      ["'", '&apos;'],
    ]) {
      for (const opener of [literal, encoded]) {
        for (const closer of [literal, encoded]) {
          for (const innerQuote of [literal, encoded]) {
            for (const control of controls) {
              const input = `secret=${opener}ScalarHeadCanary ${slash}${control}${innerQuote}quoted ScalarTailCanary${closer} keep=evidence END`;
              const result = sanitizePublishedText(input);
              expect(result, input).not.toContain('ScalarHeadCanary');
              expect(result, input).not.toContain('ScalarTailCanary');
              expect(result, input).toContain('keep=evidence END');
            }
          }
        }
      }
    }
  });

  it.each(slashes)('keeps an encoded token escape %s attached to the prefix', (slash) => {
    for (const length of [19, 20, 36]) {
      for (const punctuation of ['_', '-', '.', '&#95;', '&lowbar;', '&#45;', '&period;']) {
        for (const control of controls) {
          const token = `ghs_${'A'.repeat(length)}${slash}${control}${punctuation}EscapedTokenCanary`;
          for (const input of [token, `**${token}**`, '`'.repeat(4) + token + '`'.repeat(4)]) {
            const result = sanitizePublishedText(`${input}, keep=evidence END`);
            expect(result, input).not.toContain('EscapedTokenCanary');
            expect(result, input).toContain('REDACTED');
            expect(result, input).toContain('keep=evidence END');
          }
        }
      }
    }
  });

  it('does not use escape encoding length to satisfy the token minimum or bridge whitespace', () => {
    for (const slash of slashes) {
      const short = `ghs_${'A'.repeat(18)}${slash}_`;
      expect(sanitizePublishedText(`${short}, keep=evidence END`)).not.toContain('REDACTED');
      const separated = `ghs_${'A'.repeat(20)}${slash} ordinary evidence END`;
      expect(sanitizePublishedText(separated)).toContain('ordinary evidence END');
    }
  });

  it('preserves escaped credential-name punctuation across adjacent assignments', () => {
    for (const name of [
      'api\\_key',
      'api\\-key',
      'access\\_key',
      'private\\_key',
      'database\\_url',
    ]) {
      for (const key of [name, `"${name}"`, `'${name}'`]) {
        for (const separator of [',', ';', ', ']) {
          for (const delimiter of [' = ', ': ']) {
            const input = `password=EarlierValueCanary${separator}${key}${delimiter}"EscapedNameCanary NameTailCanary", keep=evidence END`;
            const result = sanitizePublishedText(input);
            for (const canary of ['EarlierValueCanary', 'EscapedNameCanary', 'NameTailCanary']) {
              expect(result, input).not.toContain(canary);
            }
            expect(result, input).not.toContain('CTRNAME');
            expect(result, input).toContain('keep=evidence END');
          }
        }
      }
    }
    expect(sanitizePublishedText('ordinary\\_field = "ordinary evidence" END')).toContain(
      'ordinary evidence',
    );
  });

  it('redacts short retained token fragments only when they intersect a known raw cut', () => {
    for (const maxLength of [31, 100, 500, 1000]) {
      const rawLimit = Math.min(Math.max(maxLength * 4, 1000), 200_000);
      for (const retained of [0, 1, 18, 19]) {
        const prefix = '<!--' + 'X'.repeat(rawLimit - 12 - retained) + '-->';
        const result = sanitizePublishedText(`${prefix}ghs_${'A'.repeat(36)}UnseenTokenCanary`, {
          maxLength,
        });
        expect(result).toContain('REDACTED');
        expect(result).not.toContain('ghs');
        expect(Array.from(result).length).toBeLessThanOrEqual(maxLength);
      }
    }
    const short = `ghs_${'A'.repeat(19)}`;
    expect(sanitizePublishedText(short)).not.toContain('REDACTED');
    expect(
      sanitizePublishedText(`${short} ordinary evidence ${'x'.repeat(2000)}`, { maxLength: 100 }),
    ).not.toContain('REDACTED');
  });

  it('keeps a partial encoded escape private at the known raw cut', () => {
    for (const partial of ['&', '&bso', '&#9', '&#x5', '\\']) {
      const prefix = '<!--' + 'X'.repeat(1000 - 12 - 18 - partial.length) + '-->';
      const result = sanitizePublishedText(
        `${prefix}ghs_${'A'.repeat(18)}${partial}TailTokenCanary`,
        { maxLength: 100 },
      );
      expect(result, partial).toContain('REDACTED');
      expect(result, partial).not.toContain('ghs');
    }
  });
});

describe('compound token units at known input cuts (#1186)', () => {
  const tails = [
    ['&bsol;', '&bsol;_PayloadCanary'],
    ['&#92;', '&#92;_PayloadCanary'],
    ['&#x5c;', '&#x5c;&#95;PayloadCanary'],
    ['&bsol;&', '&bsol;&lowbar;PayloadCanary'],
    ['&bsol;&#9', '&bsol;&#95;PayloadCanary'],
    ['\\&#9', '\\&#95;PayloadCanary'],
    ['&bsol;&ZeroWidthSpace;', '&bsol;&ZeroWidthSpace;_PayloadCanary'],
    ['&bsol;&#x200b;&#9', '&bsol;&#x200b;&#95;PayloadCanary'],
    ['*', '*PayloadCanary*'],
    ['**', '**PayloadCanary**'],
    ['***', '***PayloadCanary***'],
    ['~', '~~PayloadCanary~~'],
    ['~~', '~~PayloadCanary~~'],
    ['`', '`PayloadCanary`'],
    ['``', '``PayloadCanary``'],
    ['````', '````PayloadCanary````'],
    ['` ', '` PayloadCanary `'],
    ['``\n', '``\nPayloadCanary\n``'],
    ['**&bsol;', '**&bsol;_PayloadCanary**'],
    ['``&bsol;&#9', '``&bsol;&#95;PayloadCanary``'],
  ];

  it.each(tails)(
    'withholds a short token cut after compound suffix %s',
    (retainedTail, fullTail) => {
      const retained = `ghs_${'A'.repeat(18)}${retainedTail}`;
      const comment = '<!--' + 'X'.repeat(999 - retained.length - 7) + '-->';
      const input = `${comment}ghs_${'A'.repeat(18)}${fullTail}`;
      const result = sanitizePublishedText(input, { maxLength: 100 });
      expect(result, retainedTail).toContain('REDACTED');
      expect(result, retainedTail).not.toContain('ghs');
      expect(result, retainedTail).not.toContain('A'.repeat(18));
      expect(result, retainedTail).not.toContain('PayloadCanary');
      expect(Array.from(result).length).toBeLessThanOrEqual(100);
    },
  );

  it('does not cross a proven visible or whitespace boundary to reach the cutoff', () => {
    for (const boundary of [' ', ',', '&nbsp;', '&times;', '&bsol;word']) {
      const input = `ghs_${'A'.repeat(18)}${boundary}${'ordinary'.repeat(1000)}`;
      expect(sanitizePublishedText(input, { maxLength: 100 })).not.toContain('REDACTED');
    }
  });
});

describe('normalization associations before credential redaction (#1186)', () => {
  it.each(['&#x200b;', '&ZeroWidthSpace;', '&#173;', '&#xE000;', '&#32;', '&Tab;', '&nbsp;'])(
    'retains a complete quoted scalar after leading %s',
    (padding) => {
      for (const key of ['secret', '"secret"', `${'A'.repeat(501)}secret`, 'se&#99;ret']) {
        for (const quote of ['"', "'", '&quot;', '&#39;', '&#x22;']) {
          for (const earlier of ['', 'password=EarlierValueCanary,']) {
            const input = `${earlier}${key}=${padding}${quote}PaddingHeadCanary PaddingTailCanary${quote} keep=evidence END`;
            const output = sanitizePublishedText(input, { maxLength: 65535 });
            for (const canary of ['EarlierValueCanary', 'PaddingHeadCanary', 'PaddingTailCanary']) {
              expect(output, input).not.toContain(canary);
            }
            expect(output, input).toContain('keep=evidence END');
          }
        }
      }
    },
  );

  it.each([
    'api&bsol;_key',
    'api&#92;_key',
    'api\\&#95;key',
    'api\\&#x200b;_key',
    'api&bsol;&#95;key',
    'api&bsol;&ZeroWidthSpace;&lowbar;key',
    'api&amp;bsol;_key',
    'api\\&amp;lowbar;key',
    'api&am&#112;;bsol;_key',
    'api&bsol;&bsol;_key',
  ])('retains adjacent scalar boundaries through combined key encoding %s', (name) => {
    for (const key of [name, `"${name}"`, `'${name}'`]) {
      for (const separator of [',', ';', ', ']) {
        const input = `password=EarlierValueCanary${separator}${key} = "NameHeadCanary NameTailCanary", keep=evidence END`;
        const output = sanitizePublishedText(input);
        for (const canary of ['EarlierValueCanary', 'NameHeadCanary', 'NameTailCanary']) {
          expect(output, input).not.toContain(canary);
        }
        expect(output, input).not.toContain('CTRNAME');
        expect(output, input).toContain('keep=evidence END');
      }
    }
  });

  it.each(['\u200b', '\u00ad', '\u034f', '\ue000', '\u{f0000}'])(
    'keeps literal removable control %j inside a transparent token span',
    (control) => {
      for (const marker of ['*', '**', '***', '~~', '`', '`'.repeat(4)]) {
        for (const prefix of [
          `ghs_${'A'.repeat(36)}`,
          `g${control}hs_${'A'.repeat(36)}`,
          `g&#104;s_${'A'.repeat(36)}`,
          `&#103;hs_${'A'.repeat(36)}`,
          `&#103;&#104;&#115;&#95;${'A'.repeat(36)}`,
        ]) {
          const input = `${prefix}${marker}${control.repeat(3)}${marker}LiteralPayloadCanary, keep=evidence END`;
          const output = sanitizePublishedText(input);
          expect(output, input).not.toContain('LiteralPayloadCanary');
          expect(output, input).toContain('REDACTED');
          expect(output, input).toContain('keep=evidence END');
        }
      }
    },
  );

  it('preserves ordinary evidence and uncut short token lengths with literal controls', () => {
    for (const marker of ['*', '**', '***', '~~', '`', '`'.repeat(4)]) {
      const ordinary = `ordinary${marker}\u200b${marker}evidence END`;
      expect(sanitizePublishedText(ordinary)).toBe(
        sanitizePublishedText(ordinary.replaceAll('\u200b', '')),
      );
      const short = `ghs_${'A'.repeat(19)}${marker}\u200b${marker}`;
      expect(sanitizePublishedText(`${short}, keep=evidence END`)).not.toContain('REDACTED');
      expect(sanitizePublishedText(`${short}, keep=evidence END`)).toContain('keep=evidence END');
    }
  });

  it('bounds deeply encoded credential-name normalization without losing adjacent values', () => {
    const name = 'api&' + 'amp;'.repeat(20000) + 'bsol;_key';
    const input = `password=EarlierValueCanary,${name} = "NameHeadCanary NameTailCanary", keep=evidence END`;
    const started = performance.now();
    const output = sanitizePublishedText(input, { maxLength: 65535 });
    expect(performance.now() - started).toBeLessThan(1000);
    for (const canary of ['EarlierValueCanary', 'NameHeadCanary', 'NameTailCanary']) {
      expect(output).not.toContain(canary);
    }
  });
});

describe('composed entity and escape token units (#1186)', () => {
  it.each(['\\\\_', '&bsol;&bsol;_', '&amp;bsol;_', '&am&#112;;bsol;_', '&fjlig;', '&amp;#x200b;'])(
    'keeps the full token body associated through %s',
    (unit) => {
      const prefix = `ghs_${'A'.repeat(36)}`;
      for (const token of [
        `${prefix}${unit}ComposedPayloadCanary`,
        `${prefix}**${unit}ComposedPayloadCanary**`,
        `${prefix}\`\`${unit}ComposedPayloadCanary\`\``,
      ]) {
        const output = sanitizePublishedText(`${token}, keep=evidence END`);
        expect(output, token).not.toContain('ComposedPayloadCanary');
        expect(output, token).toContain('REDACTED');
        expect(output, token).toContain('keep=evidence END');
      }
    },
  );

  it('counts decoded characters rather than escape or entity units at the minimum', () => {
    for (const unit of ['\\\\_', '&bsol;&bsol;_', '&amp;bsol;_']) {
      expect(
        sanitizePublishedText(`ghs_${'A'.repeat(18)}${unit}, keep=evidence END`),
      ).not.toContain('REDACTED');
      expect(sanitizePublishedText(`ghs_${'A'.repeat(19)}${unit}, keep=evidence END`)).toContain(
        'REDACTED',
      );
    }
    expect(sanitizePublishedText(`ghs_${'A'.repeat(18)}&fjlig;, keep=evidence END`)).toContain(
      'REDACTED',
    );
    expect(
      sanitizePublishedText(`ghs_${'A'.repeat(19)}&amp;#x200b;, keep=evidence END`),
    ).not.toContain('REDACTED');
  });

  it('retains visible and whitespace boundaries after repeated token escapes', () => {
    for (const boundary of [' ', '&nbsp;', '&amp;nbsp;', '&times;', '&amp;times;']) {
      const result = sanitizePublishedText(
        `ghs_${'A'.repeat(36)}&bsol;&bsol;${boundary}ordinary evidence END`,
      );
      expect(result).toContain('ordinary evidence END');
    }
  });
});

describe('composed scalar entities (#1186)', () => {
  it.each(['&amp;quot;', '&am&#112;;quot;', '&amp;#34;'])(
    'retains a multiword scalar through composed quote %s',
    (quote) => {
      const input = `password=EarlierValueCanary,secret=&amp;#x200b;${quote}ComposedHeadCanary ComposedTailCanary${quote} keep=evidence END`;
      const output = sanitizePublishedText(input);
      for (const canary of ['EarlierValueCanary', 'ComposedHeadCanary', 'ComposedTailCanary'])
        expect(output, input).not.toContain(canary);
      expect(output, input).toContain('keep=evidence END');
    },
  );
});

describe('normalized header and composed-cut boundaries (#1186)', () => {
  it.each([
    'api&lowbar;key&#x200b;',
    'api&lowbar;key&Tab;',
    '&quot;se&#99;ret&quot;',
    '&quot;db/se&#99;ret&quot;&#x200b;',
    '"se&#99;ret"&#x200b;',
    'api&#9&#x200b;5;key',
  ])('retains the complete normalized credential header %s', (key) => {
    const input = `password=FirstCanary,${key} = "HeaderHeadCanary HeaderTailCanary", keep=evidence END`;
    const output = sanitizePublishedText(input);
    for (const canary of ['FirstCanary', 'HeaderHeadCanary', 'HeaderTailCanary'])
      expect(output, input).not.toContain(canary);
    expect(output, input).toContain('keep=evidence END');
  });

  it.each([
    ['&amp;', '&amp;bsol;_PayloadCanary'],
    ['&amp;bso', '&amp;bsol;_PayloadCanary'],
    ['&amp;#9', '&amp;#95;PayloadCanary'],
    ['&am&#112;', '&am&#112;;bsol;_PayloadCanary'],
    ['&am&#112;;bso', '&am&#112;;bsol;_PayloadCanary'],
    ['&bsol;&amp;#9', '&bsol;&amp;#95;PayloadCanary'],
    ['**&amp;bso', '**&amp;bsol;_PayloadCanary**'],
  ])('retains actual cutoff association inside composed unit %s', (partial, whole) => {
    const retained = `ghs_${'A'.repeat(18)}${partial}`;
    const comment = '<!--' + 'X'.repeat(999 - retained.length - 7) + '-->';
    const output = sanitizePublishedText(`${comment}ghs_${'A'.repeat(18)}${whole}`, {
      maxLength: 100,
    });
    expect(output, partial).toContain('REDACTED');
    expect(output, partial).not.toContain('ghs');
    expect(output, partial).not.toContain('A'.repeat(18));
    expect(output, partial).not.toContain('PayloadCanary');
    expect(Array.from(output).length).toBeLessThanOrEqual(100);
  });

  it('recognizes entity syntax exposed by removable controls and multi-character padding', () => {
    for (const input of [
      'secret=&ThickSpace;&quot;HeaderHeadCanary HeaderTailCanary&quot; keep=evidence END',
      'secret=&quo&#x200b;t;HeaderHeadCanary HeaderTailCanary&quo&#x200b;t; keep=evidence END',
      `ghs_${'A'.repeat(36)}&am&#x200b;p;bsol;_HeaderTailCanary, keep=evidence END`,
      `ghs_${'A'.repeat(36)}&am&#x200b;p;#x200b;HeaderTailCanary, keep=evidence END`,
    ]) {
      const output = sanitizePublishedText(input);
      expect(output, input).not.toContain('HeaderHeadCanary');
      expect(output, input).not.toContain('HeaderTailCanary');
      expect(output, input).toContain('keep=evidence END');
    }
  });
});

describe('source cutoff boundaries before Markdown removal (#1186)', () => {
  it.each([' '.repeat(4100), '\n'.repeat(4100), '\n\n[x]: /' + 'x'.repeat(4100)])(
    'preserves uncut short shapes before removed trailing material %#',
    (tail) => {
      for (const length of [0, 1, 18, 19]) {
        for (const marker of ['', '`', '**']) {
          const token = `ghs_${'A'.repeat(length)}`;
          for (const maxLength of [100, 65535]) {
            const output = sanitizePublishedText(`${marker}${token}${marker}${tail}`, {
              maxLength,
            });
            expect(output, `${length}/${marker}/${maxLength}`).not.toContain('REDACTED');
            expect(output).toContain('ghs');
            expect(output).toContain('A'.repeat(length));
          }
        }
      }
    },
  );
});

describe('adjacent quoted scalar association (#1186)', () => {
  it.each(['se&#99;ret', 'api&lowbar;key', 'se&amp;#99;ret', '"db/se&#99;ret"'])(
    'keeps encoded header %s separate from a preceding quoted value',
    (key) => {
      for (const previousKey of ['password', '"password"', "'password'"]) {
        for (const previousQuote of ['"', "'"]) {
          for (const previousValue of [
            'EarlierValueCanary',
            'EarlierSecretCanary',
            `${'A'.repeat(501)}secretValueCanary`,
          ]) {
            for (const separator of [',', ';', ', ', ';\n']) {
              const input = `${previousKey}=${previousQuote}${previousValue}${previousQuote}${separator}${key}="HeaderHeadCanary HeaderTailCanary" keep=evidence END`;
              const output = sanitizePublishedText(input, { maxLength: 65535 });
              for (const canary of [previousValue, 'HeaderHeadCanary', 'HeaderTailCanary']) {
                expect(output, input).not.toContain(canary);
              }
              expect(output, input).toContain('keep=evidence END');
              expect(output, input).not.toContain('CTRNAME');
            }
          }
        }
      }
    },
  );

  it.each([
    ['"', '&quot;'],
    ['&quot;', '"'],
    ["'", '&#39;'],
    ['&#x22;', '"'],
  ])('advances past a literal scalar before mixed quotes %s / %s', (open, close) => {
    for (const previousKey of ['password', '"password"', "'password'"]) {
      for (const previousQuote of ['"', "'"]) {
        for (const separator of [',', ';', ', ', ';\n']) {
          for (const key of ['secret', `${'A'.repeat(520)}secret`, `"${'A'.repeat(520)}secret"`]) {
            const input = `${previousKey}=${previousQuote}EarlierValueCanary${previousQuote}${separator}${key}=${open}ScalarHeadCanary ScalarTailCanary${close} keep=evidence END`;
            const output = sanitizePublishedText(input, { maxLength: 65535 });
            for (const canary of ['EarlierValueCanary', 'ScalarHeadCanary', 'ScalarTailCanary']) {
              expect(output, input).not.toContain(canary);
            }
            expect(output, input).toContain('keep=evidence END');
          }
        }
      }
    }
  });
});

describe('cutoffs inside unfinished inner entity units (#1186)', () => {
  it.each(['&am&', '&am&#', '&am&#1', '&am&#11', '&am&#112'])(
    'withholds the retained token when an inner unit ends at %s',
    (partial) => {
      for (const marker of ['', '**', '``']) {
        const retained = `ghs_${'A'.repeat(18)}${marker}${partial}`;
        const comment = '<!--' + 'X'.repeat(999 - retained.length - 7) + '-->';
        const token = `ghs_${'A'.repeat(18)}${marker}&am&#112;;bsol;_PayloadCanary${marker}`;
        const output = sanitizePublishedText(`${comment}${token}`, { maxLength: 100 });
        expect(output, partial).toContain('REDACTED');
        expect(output, partial).not.toContain('ghs');
        expect(output, partial).not.toContain('A'.repeat(18));
        expect(output, partial).not.toContain('PayloadCanary');
        expect(Array.from(output).length).toBeLessThanOrEqual(100);
      }
    },
  );

  it('preserves short shapes separated from the incomplete inner entity', () => {
    for (const separator of [' ', ',', ';', '&nbsp;']) {
      const retained = `ghs_${'A'.repeat(18)}${separator}&am&#11`;
      const comment = '<!--' + 'X'.repeat(999 - retained.length - 7) + '-->';
      const output = sanitizePublishedText(`${comment}${retained}2;;bsol;_ordinary`, {
        maxLength: 100,
      });
      expect(output, separator).not.toContain('REDACTED');
      expect(output, separator).toContain('A'.repeat(18));
    }
  });
});

describe('complete scalar quote envelopes (#1186)', () => {
  it.each([
    ['"', '&quot;'],
    ['"', '&#34;'],
    ['"', '&#x22;'],
    ["'", '&apos;'],
    ["'", '&#39;'],
    ["'", '&#x27;'],
    ['&quot;', '"'],
    ['&#34;', '&quot;'],
    ['&apos;', "'"],
  ])('keeps a complete %s scalar intact around an inner %s quote', (outer, inner) => {
    for (const key of ['secret', '"secret"', 'se&#99;ret', `${'A'.repeat(501)}secret`]) {
      const input = `password="EarlierValueCanary",${key}=${outer}ScalarHeadCanary ${inner} ScalarTailCanary${outer} keep=evidence END`;
      const output = sanitizePublishedText(input, { maxLength: 65535 });
      for (const canary of ['EarlierValueCanary', 'ScalarHeadCanary', 'ScalarTailCanary']) {
        expect(output, input).not.toContain(canary);
      }
      expect(output, input).toContain('keep=evidence END');
    }
  });

  it('preserves following quoted fields and adjacent credentials after mixed quote pairs', () => {
    for (const [open, close] of [
      ['"', '&quot;'],
      ['&quot;', '"'],
      ['&#34;', '&quot;'],
      ["'", '&#39;'],
    ]) {
      for (const separator of [' ', ', ', ';']) {
        for (const key of ['keep', '"keep"', "'keep'"]) {
          const input = `secret=${open}ScalarHeadCanary ScalarTailCanary${close}${separator}${key}=${open}ordinary evidence${open} END`;
          const output = sanitizePublishedText(input);
          expect(output, input).not.toContain('ScalarHeadCanary');
          expect(output, input).not.toContain('ScalarTailCanary');
          expect(output, input).toContain('keep');
          expect(output, input).toContain('ordinary evidence');
          expect(output, input).toContain('END');
        }
        const input = `password=${open}EarlierValueCanary${close}${separator}secret=${open}ScalarHeadCanary ScalarTailCanary${close} keep=evidence END`;
        const output = sanitizePublishedText(input);
        for (const canary of ['EarlierValueCanary', 'ScalarHeadCanary', 'ScalarTailCanary']) {
          expect(output, input).not.toContain(canary);
        }
        expect(output, input).toContain('keep=evidence END');
      }
    }
  });
});

describe('literal punctuation within flat code token spans (#1186)', () => {
  it.each([1, 2, 4])('preserves ordinary text after a longer inner backtick run (%i)', (width) => {
    const outer = '`'.repeat(width);
    const inner = '`'.repeat(width + 1);
    const input = `ghs_${'A'.repeat(36)}${outer}PayloadCanary${inner}ordinary evidence${outer} keep=evidence END`;
    const output = sanitizePublishedText(input);
    expect(output).not.toContain('PayloadCanary');
    expect(output).not.toContain('A'.repeat(36));
    expect(output).toContain('ordinary evidence');
    expect(output).toContain('keep=evidence END');
  });
});

describe('normalized ordinary headers and padded quoted prose (#1186)', () => {
  it.each([
    'se&#99;ret="PrivateHead PrivateTail&quot; keep=evidence END " OrdinaryEvidence prose "',
    'secret="PrivateHead PrivateTail&quot; keep=public END " OrdinaryEvidence "',
    'secret=&quot;PrivateHead PrivateTail" keep=public END &quot; OrdinaryEvidence &quot;',
    "secret='PrivateHead PrivateTail&#39; keep=public END ' OrdinaryEvidence '",
    'se&#99;ret="PrivateHead PrivateTail&quot; keep\\_label="OrdinaryEvidence" END',
    'secret="PrivateHead PrivateTail&quot; keep\\-label="OrdinaryEvidence" END',
    'secret="PrivateHead PrivateTail&quot; keep\\.label="OrdinaryEvidence" END',
    'secret=&quot;PrivateHead PrivateTail" keep&#92;_label=&quot;OrdinaryEvidence&quot; END',
  ])('preserves normalized following material: %s', (input) => {
    const output = sanitizePublishedText(input);
    expect(output).not.toContain('PrivateHead');
    expect(output).not.toContain('PrivateTail');
    expect(output).toContain('keep');
    expect(output).toContain('OrdinaryEvidence');
    expect(output).toContain('END');
  });
});

describe('mixed scalar boundaries before later ordinary quotes (#1186)', () => {
  it.each([
    [
      'secret="ScalarHeadCanary ScalarTailCanary&quot; keep=public label="OrdinaryEvidence" END',
      'keep=public',
    ],
    [
      'secret="ScalarHeadCanary ScalarTailCanary&#34; keep=public label="OrdinaryEvidence" END',
      'keep=public',
    ],
    [
      'secret="ScalarHeadCanary ScalarTailCanary&quot; keep=public label=" OrdinaryEvidence " END',
      'keep=public',
    ],
    [
      'secret=&quot;ScalarHeadCanary ScalarTailCanary" keep=public label=&quot; OrdinaryEvidence &quot; END',
      'keep=public',
    ],
    ['secret="ScalarHeadCanary ScalarTailCanary&quot; k&#101;ep="OrdinaryEvidence" END', 'keep='],
    [
      'secret="ScalarHeadCanary ScalarTailCanary&quot; keep=evidence END "OrdinaryEvidence prose"',
      'keep=evidence',
    ],
    [
      "secret='ScalarHeadCanary ScalarTailCanary&apos; keep=evidence END 'OrdinaryEvidence prose'",
      'keep=evidence',
    ],
  ])('preserves following fields and quoted prose: %s', (input, field) => {
    const output = sanitizePublishedText(input);
    expect(output).not.toContain('ScalarHeadCanary');
    expect(output).not.toContain('ScalarTailCanary');
    expect(output).toContain(field);
    expect(output).toContain('OrdinaryEvidence');
    expect(output).toContain('END');
  });

  it('keeps field-like content inside complete scalar envelopes private', () => {
    for (const input of [
      'secret="ScalarHeadCanary &quot; keep=ScalarTailCanary" keep=evidence END',
      'secret=&quot;ScalarHeadCanary " keep=ScalarTailCanary&quot; keep=evidence END',
      'secret="ScalarHeadCanary &quot; keep=\'ScalarTailCanary\' end" keep=evidence END',
      'secret="ScalarHeadCanary &quot; keep=ScalarTailCanary " keep=evidence "OrdinaryEvidence" END',
    ]) {
      const output = sanitizePublishedText(input);
      expect(output, input).not.toContain('ScalarHeadCanary');
      expect(output, input).not.toContain('ScalarTailCanary');
      expect(output, input).toContain('keep=evidence');
      expect(output, input).toContain('END');
    }
  });
});
