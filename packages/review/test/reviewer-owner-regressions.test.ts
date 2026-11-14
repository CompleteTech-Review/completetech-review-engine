import { describe, expect, it } from 'vitest';
import {
  MOCK_AGENT,
  MockModelGateway,
  renderDryRunPayload,
  runMockReview,
  type MockGatewayResponse,
} from '../src/index.js';

const headSha = '1'.repeat(40);
const owners = [
  (value: string) => `<!--${value}-->`,
  (value: string) => `<i a="${value}">`,
  (value: string) => `![${value}](x)`,
  (value: string) => `\\href{${value}}{}`,
];
class Gateway extends MockModelGateway {
  constructor(private readonly input: string) {
    super();
  }
  override async complete(): Promise<MockGatewayResponse> {
    return {
      findings: [
        {
          id: 'owner',
          fingerprint: 'owner',
          agentId: MOCK_AGENT.key,
          title: this.input.length <= 200 ? this.input : 'owner regression',
          body: this.input,
          severity: 'blocker',
          evidenceLevel: 'static_tool',
          confidence: 1,
          file: 'src/example.ts',
          line: 1,
          status: 'open',
          headSha,
        },
      ],
      usage: { inputTokens: 1, outputTokens: 1 },
    };
  }
}
async function publish(input: string): Promise<string> {
  const result = await runMockReview(
    {
      tenantId: 'reviewer',
      repository: 'CompleteTech-Review/sandbox',
      pullRequestNumber: 1088,
      headSha,
      files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
    },
    new Gateway(input),
  );
  const payload = renderDryRunPayload(result);
  expect(payload.review.comments).toHaveLength(1);
  return JSON.stringify(payload);
}
describe('removed owners in actual publication', () => {
  it.each(owners)('protects adjacent Bearer fields and hidden token bodies', async (owner) => {
    for (const header of ['Bearer ', 'B&#101;arer '])
      for (const separator of ['', ' '])
        for (const gap of [' ', '\t', '\n']) {
          const result = await publish(
            `before ghs_${'a'.repeat(24)}${separator}${owner(header)}${gap}HIDDENSECRETXYZ9 SENTINEL`,
          );
          expect(result).not.toContain('HIDDENSECRETXYZ9');
          expect(result).toContain('SENTINEL');
        }
    for (const body of ['A'.repeat(40), '&#65;'.repeat(40)]) {
      const result = await publish(`before ghs_123_${owner(body)}VISIBLETAIL99 SENTINEL`);
      expect(result).not.toContain('VISIBLETAIL99');
      expect(result).toContain('SENTINEL');
    }
  });
  it('retains benign short token-like prose', async () => {
    const result = await publish('before ghs_123_short SENTINEL');
    expect(result).toContain('ghs');
    expect(result).toContain('SENTINEL');
  });
});

describe('owned generic boundaries on actual publication', () => {
  it.each(owners)('protects assignments after long preceding text', async (owner) => {
    for (const length of [500, 501, 700])
      for (const header of ['password=', 'pass&#119;ord=', 'api_key=', 'password=&quot;']) {
        const result = await publish(
          `${'a'.repeat(length)}${owner(header)}HIDDENSECRETXYZ9" SENTINEL`,
        );
        expect(result).not.toContain('HIDDENSECRETXYZ9');
        expect(result).toContain('a'.repeat(length));
        expect(result).toContain('SENTINEL');
      }
  });
});

describe('parser accepted destination credentials', () => {
  it.each(['![]', '[]'])('protects %s destination continuations on publication', async (label) => {
    for (const [opener, closer] of [
      ['"', '"'],
      ['&quot;', '"'],
      ['{', '}'],
      ['[', ']'],
    ])
      for (const gap of [' ', '\t', '\n']) {
        const result = await publish(
          `before ${label}(password=${opener})${gap}FIRSTPART HIDDENSECRETXYZ9${closer} SENTINEL`,
        );
        expect(result).not.toContain('FIRSTPART');
        expect(result).not.toContain('HIDDENSECRETXYZ9');
        expect(result).toContain('before');
        expect(result).toContain('SENTINEL');
      }
  });
});

describe('additional owned credential continuations on publication', () => {
  it.each([
    '<!--password=&quot;-->FIRSTPART HIDDENSECRETXYZ9&quot; SENTINEL',
    '<!--password=--><i>"FIRSTPART HIDDENSECRETXYZ9" SENTINEL',
    'before ![x][ref] FIRSTPART HIDDENSECRETXYZ9" SENTINEL\n\n[ref]: password="',
    'before [FIRSTPART HIDDENSECRETXYZ9" SENTINEL][ref]\n\n[ref]: password=&quot;',
  ])('protects actual inline publication', async (input) => {
    const result = await publish(input);
    expect(result).not.toContain('HIDDENSECRETXYZ9');
    expect(result).toContain('SENTINEL');
  });
});

describe('pending fields and empty attributes on publication', () => {
  it.each(owners)('protects a pending value through an intervening owner', async (owner) => {
    for (const gap of [' ', '\t', '\n'])
      for (const [open, close] of [
        ['"', '"'],
        ['&quot;', '&quot;'],
        ['{', '}'],
        ['[', ']'],
      ]) {
        const result = await publish(
          `before ${owner('password=')}<i>${gap}${open}FIRSTPART HIDDENSECRETXYZ9${close} SENTINEL`,
        );
        expect(result).not.toContain('HIDDENSECRETXYZ9');
        expect(result).toContain('SENTINEL');
      }
  });
  it.each(['<input password="">', "<input password=''>", '<i token="">', "<i token=''>"])(
    'preserves evidence after %s',
    async (owner) => {
      for (const before of ['before ', '']) {
        const result = await publish(`${before}${owner} PUBLIC_EVIDENCE SENTINEL`);
        expect(result).toContain('PUBLIC');
        expect(result).toContain('EVIDENCE');
        expect(result).toContain('SENTINEL');
      }
    },
  );
});

it('conservatively redacts an ambiguous quoted continuation in publication', async () => {
  const result = await publish(
    '<!--password=--><span title="private"> "ordinary evidence" SENTINEL',
  );
  expect(result).not.toContain('ordinary evidence');
  expect(result).toContain('SENTINEL');
});

describe('formatted hidden installation bodies and complete HTML attributes', () => {
  it('protects a formatted image body on actual publication surfaces', async () => {
    const result = await publish(
      'before ghs_123_![AAA**BBB**.CCC**DDD**.EEE**FFF**](x)SECRETTAIL9 SENTINEL',
    );
    expect(result).not.toContain('SECRETTAIL9');
    expect(result).toContain('SENTINEL');
  });
  it.each([' ', '\t', '&#32;', '&Tab;', '&nbsp;', '&#x200b;', '&quot;'])(
    'retains evidence after a closed attribute containing %s',
    async (value) => {
      const result = await publish(`before <input password='${value}'> PUBLIC_EVIDENCE SENTINEL`);
      expect(result).toContain('PUBLIC');
      expect(result).toContain('EVIDENCE');
      expect(result).toContain('SENTINEL');
    },
  );
});

describe('nested image alt on actual publication', () => {
  it.each([
    [
      'before ghs_123_![![AAA**BBB**.CCC**DDD**.EEE**FFF**](x)](x)SECRETTAIL9 SENTINEL',
      'SECRETTAIL9',
    ],
    ['before ![![pass**word**=](x)](x)HIDDENSECRETXYZ9 SENTINEL', 'HIDDENSECRETXYZ9'],
    ['before ![![pass`word`=](x)](x)HIDDENSECRETXYZ9 SENTINEL', 'HIDDENSECRETXYZ9'],
    ['before ![![B**earer** ](x)](x)HIDDENSECRETXYZ9 SENTINEL', 'HIDDENSECRETXYZ9'],
  ])('protects a nested image credential', async (input, secret) => {
    const result = await publish(input);
    expect(result).not.toContain(secret);
    expect(result).toContain('before');
    expect(result).toContain('SENTINEL');
  });
});

describe('nested fields and empty formatting gaps on publication', () => {
  it.each([
    'before ![![x](x "password=&quot;")](x) FIRSTPART HIDDENSECRETXYZ9&quot; SENTINEL',
    'before ![<i a="password=&quot;">](x) FIRSTPART HIDDENSECRETXYZ9&quot; SENTINEL',
    'before <!--password=--><i> HIDDENSECRETXYZ9 SENTINEL',
    'before <!--Bearer --><i>\tHIDDENSECRETXYZ9 SENTINEL',
    'before ![password=](x)<i>\nHIDDENSECRETXYZ9 SENTINEL',
    'before <i title="password="><i> HIDDENSECRETXYZ9 SENTINEL',
  ])('protects actual inline publication', async (input) => {
    const result = await publish(input);
    expect(result).not.toContain('HIDDENSECRETXYZ9');
    expect(result).toContain('before');
    expect(result).toContain('SENTINEL');
  });
  it('preserves unrelated evidence after a completed nested attribute', async () => {
    const result = await publish('before ![<i password=" ">](x) PUBLIC_EVIDENCE SENTINEL');
    expect(result).toContain('PUBLIC');
    expect(result).toContain('EVIDENCE');
    expect(result).toContain('SENTINEL');
  });
});

describe('partially hidden quoted credentials on publication', () => {
  it.each([
    (value: string) => `<!--${value}-->`,
    (value: string) => `<i a="${value.replaceAll('"', '&quot;')}">`,
    (value: string) => `![${value}](x)`,
    (value: string) => `\\href{${value}}{}`,
  ])('protects a quoted continuation on the actual inline surface', async (owner) => {
    for (const quote of ['"', "'", '&quot;', '&#39;'])
      for (const gap of ['', ' ', '\t', '\n'])
        for (const prefix of ['', 'ghs_' + 'a'.repeat(24)]) {
          const close = quote === '&quot;' ? '"' : quote === '&#39;' ? "'" : quote;
          const result = await publish(
            `before ${prefix}${owner(`password=${quote}first part `)}${gap}SECRETTARGET${close} SENTINEL`,
          );
          expect(result).not.toContain('SECRETTARGET');
          expect(result).toContain('before');
          expect(result).toContain('SENTINEL');
        }
  });
});

describe('formatting and escaped payloads on publication', () => {
  it('protects installation credentials across an emphasized link label', async () => {
    const result = await publish(
      'before ghs[_123_](x)AbCdEf0123456789AbCdEf.PAYLOADsecretXYZ987.SIGNATUREsecretXYZ987 SENTINEL',
    );
    expect(result).not.toContain('secretXYZ987');
    expect(result).toContain('before');
    expect(result).toContain('SENTINEL');
  });
  it.each(['&bsol;', '&#92;', '&#x5c;'])('protects escaped quote state for %s', async (escape) => {
    for (const prefix of ['', 'ghs_' + 'a'.repeat(24)]) {
      const result = await publish(
        `before ${prefix}\\href{password="first ${escape}"inner }{} SECRETTARGET" SENTINEL`,
      );
      expect(result).not.toContain('SECRETTARGET');
      expect(result).toContain('SENTINEL');
    }
  });
  it.each(['<!--password=-->', '<!--Bearer -->', '![password=](x)', '<i title="password=">'])(
    'protects a scalar after attributed formatting for %s',
    async (owner) => {
      for (const attr of ['class=""', 'class="diagnostic"'])
        for (const gap of [' ', '\t', '\n']) {
          const result = await publish(
            `before ${owner}<span ${attr}>${gap}HIDDENSECRETXYZ9</span> SENTINEL`,
          );
          expect(result).not.toContain('HIDDENSECRETXYZ9');
          expect(result).toContain('before');
          expect(result).toContain('SENTINEL');
        }
    },
  );
});

describe('immutable parser-accepted payloads on publication', () => {
  it.each([
    (prefix: string) =>
      `${prefix}\\href{password=&quot;first &amp;quot; }{} SECRETTARGET" SENTINEL`,
    (prefix: string) =>
      `${prefix}![x](x "password=&quot;first &amp;quot; ") SECRETTARGET" SENTINEL`,
    (prefix: string) => `${prefix}[x](x "password=&quot;first &amp;quot; ") SECRETTARGET" SENTINEL`,
    (prefix: string) =>
      `${prefix}![x][ref] SECRETTARGET" SENTINEL\n\n[ref]: x "password=&quot;first &amp;quot; "`,
  ])('protects a real inline finding', async (owner) => {
    for (const prefix of ['', 'ghs_' + 'a'.repeat(24)]) {
      const result = await publish(`before ${owner(prefix)}`);
      expect(result).not.toContain('SECRETTARGET');
      expect(result).toContain('before');
      expect(result).toContain('SENTINEL');
    }
  });
});

describe('valueless break tags on publication', () => {
  it.each(['<br>', '<br/>', '<wbr>', '<wbr/>'])(
    'protects pending scalar through %s',
    async (tag) => {
      for (const header of ['<!--password=-->', '<!--Bearer -->'])
        for (const gap of [' ', '\t', '\n']) {
          const result = await publish(`before ${header}${tag}${gap}SECRETTARGET SENTINEL`);
          expect(result).not.toContain('SECRETTARGET');
          expect(result).toContain('before');
          expect(result).toContain('SENTINEL');
        }
    },
  );
});

describe('empty formatting gaps on publication', () => {
  it.each(['<span/>', '<i/>', '<span />', '<span class="diagnostic"/>', '<!---->', '<!-- -->'])(
    'protects pending credentials through %s',
    async (gapOwner) => {
      for (const header of ['password=', 'Bearer ', 'pass&#119;ord=', 'B&#101;arer '])
        for (const prefix of ['', 'ghs_' + 'a'.repeat(24)]) {
          const result = await publish(
            `before ${prefix}<!--${header}-->${gapOwner} SECRETTARGET SENTINEL`,
          );
          expect(result).not.toContain('SECRETTARGET');
          expect(result).toContain('before');
          expect(result).toContain('SENTINEL');
        }
    },
  );
});

describe('recognition-empty owned comments on publication', () => {
  it.each(['&#x200b;', '&#32;', '&Tab;', '&#9;', '&#xE000;CTRQK0&#xE001;'])(
    'protects continuation after %s',
    async (payload) => {
      for (const header of ['password=', 'Bearer ', 'pass&#119;ord=', 'B&#101;arer '])
        for (const prefix of ['', 'ghs_' + 'a'.repeat(24)]) {
          const result = await publish(
            `before ${prefix}<!--${header}--><!--${payload}--> SECRETTARGET SENTINEL`,
          );
          expect(result).not.toContain('SECRETTARGET');
          expect(result).toContain('before');
          expect(result).toContain('SENTINEL');
        }
    },
  );
  it('preserves evidence following an established nonempty removed comment value', async () => {
    const result = await publish('before <!--password=--><!--ordinary--> FOLLOWING SENTINEL');
    expect(result).toContain('FOLLOWING');
    expect(result).toContain('SENTINEL');
  });
});

describe('visible headers and recognition-empty CDATA on publication', () => {
  it.each(['password=', 'Bearer ', 'pass**word**=', 'B**earer** '])(
    'protects %s through empty formatting',
    async (header) => {
      for (const owner of ['<!---->', '<i>', '<br>', '<!--&#32;-->'])
        for (const gap of [' ', '\t', '\n'])
          for (const value of header.replaceAll('*', '').startsWith('Bearer')
            ? ['SECRETTARGET']
            : ['SECRETTARGET', '"FIRSTPART SECRETTARGET"']) {
            const result = await publish(`before ${header}${owner}${gap}${value} SENTINEL`);
            expect(result).not.toContain('SECRETTARGET');
            expect(result).toContain('before');
            expect(result).toContain('SENTINEL');
          }
    },
  );
  it.each(['', ' ', '&#32;', '&#x200b;', '&#xE000;CTRQK0&#xE001;'])(
    'protects a pending value through empty CDATA %s',
    async (payload) => {
      for (const header of ['password=', 'Bearer ', 'pass&#119;ord='])
        for (const prefix of ['', 'ghs_' + 'a'.repeat(24)])
          for (const gap of [' ', '\t', '\n']) {
            const result = await publish(
              `before ${prefix}<!--${header}--><![CDATA[${payload}]]>${gap}SECRETTARGET SENTINEL`,
            );
            expect(result).not.toContain('SECRETTARGET');
            expect(result).toContain('before');
            expect(result).toContain('SENTINEL');
          }
    },
  );
});

it.each(['class=""', 'class="diagnostic"', 'id="detail"'])(
  'protects visible pending credentials through presentation attributes %s',
  async (attribute) => {
    for (const header of ['password=', 'Bearer ']) {
      const result = await publish(
        `before ${header}<span ${attribute}> SECRETTARGET</span> SENTINEL`,
      );
      expect(result).not.toContain('SECRETTARGET');
      expect(result).toContain('before');
      expect(result).toContain('SENTINEL');
    }
  },
);

describe('overlong credential key on actual publication', () => {
  it.each([499, 500, 501, 502, 1000, 1100])(
    'protects neighboring assignment values at %s characters',
    async (length) => {
      for (const separator of [',', ';']) {
        const result = await publish(
          `before password=one${separator}${'A'.repeat(length)}secret = "SECRETTARGET" SENTINEL`,
        );
        expect(result).not.toContain('SECRETTARGET');
        expect(result).toContain('before');
        expect(result).toContain('SENTINEL');
      }
    },
  );
});

describe('overlong projected and owned keys on actual publication', () => {
  it.each(['<i>secret', '<!---->secret', '**A**secret', '[secret](x)'])(
    'protects projected key through %s',
    async (join) => {
      for (const length of [500, 501, 1000]) {
        const result = await publish(
          `before password=one,${'A'.repeat(length)}${join} = "SECRETTARGET" SENTINEL`,
        );
        expect(result).not.toContain('SECRETTARGET');
        expect(result).toContain('before');
        expect(result).toContain('SENTINEL');
      }
    },
  );
  it.each([
    (field: string) => `<!--${field}-->`,
    (field: string) => `<i a="${field}">`,
    (field: string) => `![${field}](x)`,
    (field: string) => `\\href{${field}}{}`,
  ])('protects an owned pending overlong key', async (owner) => {
    for (const length of [500, 501, 1000]) {
      const result = await publish(
        `before ${owner('A'.repeat(length) + 'secret=')} "FIRSTPART SECRETTARGET" SENTINEL`,
      );
      expect(result).not.toContain('SECRETTARGET');
      expect(result).toContain('before');
      expect(result).toContain('SENTINEL');
    }
  });
});

describe('owned keys with an outside delimiter on publication', () => {
  it('protects the quoted key next to an installation token in an inline finding', async () => {
    const result = await publish(
      `ghs_${'A'.repeat(30)}<!--&quot;password&quot;--> = "SECRETTARGET" SENTINEL`,
    );
    expect(result).not.toContain('SECRETTARGET');
    expect(result).toContain('SENTINEL');
  });
  it.each([
    (field: string) => `<!--${field}-->`,
    (field: string) => `<i a='${field}' b="note">`,
    (field: string) => `![${field}](x "note")`,
    (field: string) => `\\href{${field}}{}`,
  ])('protects quoted owned keys in an actual finding', async (owner) => {
    for (const quote of ['&quot;', '&#39;', '"'])
      for (const length of [0, 501])
        for (const delimiter of ['=', ':']) {
          const key = `${quote}${'A'.repeat(length)}password${quote}`;
          const result = await publish(`${owner(key)} ${delimiter} "SECRETTARGET" SENTINEL`);
          expect(result).not.toContain('SECRETTARGET');
          expect(result).toContain('SENTINEL');
          const control = await publish(`${owner(key)} ordinary evidence SENTINEL`);
          expect(control).toContain('ordinary evidence');
        }
  });
  it.each([
    (field: string) => `<!-- ${field} -->`,
    (field: string) => `<i a="${field}">`,
    (field: string) => `![${field}](x)`,
    (field: string) => `\\href{${field}}{}`,
  ])('protects an actual inline finding', async (owner) => {
    for (const length of [0, 500, 501, 510])
      for (const spelling of ['password', 'pass&#119;ord'])
        for (const value of ['SYNTHETIC_VALUE_7931', '"SYNTHETIC_VALUE_7931"']) {
          const key = 'A'.repeat(length) + spelling + 'B'.repeat(length);
          const result = await publish(`${owner(key)}=${value} KEEP_EVIDENCE_4826`);
          expect(result).not.toContain('SYNTHETIC');
          expect(result).toContain('KEEP');
          expect(result).toContain('EVIDENCE');
        }
  });
});

describe('escaped destination quote publication', () => {
  it.each([
    String.raw`before \href{password="first \"}{} PRIVATETAIL7931" SENTINEL`,
    String.raw`before [label](password="\") PRIVATETAIL7931" SENTINEL`,
    String.raw`before ![label](password="\") PRIVATETAIL7931" SENTINEL`,
  ])('protects every publication surface: %s', async (input) => {
    const output = await publish(input);
    expect(output).not.toContain('PRIVATETAIL7931');
    expect(output).toContain('SENTINEL');
  });
});
