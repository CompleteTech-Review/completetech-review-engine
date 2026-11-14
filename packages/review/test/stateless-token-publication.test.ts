import { describe, expect, it } from 'vitest';
import {
  MOCK_AGENT,
  MockModelGateway,
  renderDryRunPayload,
  runMockReview,
  type MockGatewayResponse,
} from '../src/index.js';

const headSha = '1'.repeat(40);
const token = 'ghs_123_' + 'a'.repeat(180) + '.' + 'b'.repeat(180) + '.' + 'c'.repeat(150) + '-_';
// A shorter synthetic opaque shape fits the finding schema's 200-character title
// limit; the actual-length 520-character example is exercised in the finding body.
const titleToken = 'ghs_123_' + 'a'.repeat(20) + '.' + 'b'.repeat(20) + '.' + 'c'.repeat(20);

class TokenFindingGateway extends MockModelGateway {
  constructor(
    private readonly untrustedText: string,
    private readonly untrustedTitle: string,
  ) {
    super();
  }

  override async complete(): Promise<MockGatewayResponse> {
    return {
      findings: [
        {
          id: 'stateless-token-finding',
          fingerprint: 'stateless-token-finding',
          agentId: MOCK_AGENT.key,
          title: `Sensitive diagnostic ${this.untrustedTitle}`,
          body: `evidence ${this.untrustedText} retained context`,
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

describe('stateless installation tokens on actual publication surfaces', () => {
  it.each([
    (() => {
      const label = 'ghs_' + 'a'.repeat(1000) + ' KEEP_EVIDENCE';
      return `before ![${label}] after\n\n[${label}]: https://x.test`;
    })(),
    (() => {
      const raw = 'ghs_' + 'a'.repeat(24) + ' KEEP_EVIDENCE';
      const encoded = 'ghs_' + '&#97;'.repeat(24) + ' KEEP_EVIDENCE';
      return `before ![${raw}] after\n\n[${encoded}]: https://x.test`;
    })(),
  ])('retains unresolved reference evidence in an actual inline publication', async (text) => {
    const result = await runMockReview(
      {
        tenantId: 'tenant-token-regression',
        repository: 'CompleteTech-Review/sandbox',
        pullRequestNumber: 1088,
        headSha,
        files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
      },
      new TokenFindingGateway(text, 'safe'),
    );
    const payload = renderDryRunPayload(result);
    expect(payload.review.comments).toHaveLength(1);
    const body = payload.review.comments[0]!.body.replace(/\\/g, '');
    expect(body).toContain('KEEP_EVIDENCE');
    expect(body).not.toContain('image removed');
    expect(body).not.toContain('ghs_');
  });

  it.each([
    '\\href{gh&#xE000;CTRQK0&#xE001;s_Ab}{.PAYLOADsynthetic999.SIGNATUREsynthetic999 retained evidence} SENTINEL',
    '![gh&#57344;CTRQK42&#57345;s_Ab](x).PAYLOADsynthetic999.SIGNATUREsynthetic999 retained evidence SENTINEL',
    '<!--password=-->syntheticSecretTail9 retained evidence SENTINEL',
    '<i title="password=">syntheticSecretTail9 "retained evidence SENTINEL"',
    '<i title="pass&#119;ord=">syntheticSecretTail9 "retained evidence SENTINEL"',
    '<i title="Bearer ">syntheticSecretTail9 retained evidence SENTINEL',
    'before\n\n<!-- -----BEGIN RSA PRIVATE KEY----- -->\nSYNTHETIC_PRIVATE_KEY_BODY_99\n-----END RSA PRIVATE KEY-----\n\nretained evidence SENTINEL',
  ])('preserves complete hidden credential headers on composed surfaces: %s', async (text) => {
    const result = await runMockReview(
      {
        tenantId: 'tenant-token-regression',
        repository: 'CompleteTech-Review/sandbox',
        pullRequestNumber: 1088,
        headSha,
        files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
      },
      new TokenFindingGateway(text, text),
    );
    const payload = renderDryRunPayload(result);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.check.output.text).toBe(payload.review.body);
    for (const output of [
      payload.review.body,
      payload.check.output.text,
      payload.review.comments[0]!.body,
    ]) {
      const value = output.replace(/\\/g, '');
      expect(value).not.toContain('PAYLOAD');
      expect(value).not.toContain('SIGNATURE');
      expect(value).not.toContain('syntheticSecretTail9');
      expect(value).not.toContain('SYNTHETIC_PRIVATE_KEY_BODY_99');
      expect(value).toContain('retained evidence');
      expect(value).toContain('SENTINEL');
    }
  });
  it.each(['ghs&#95;Ab', 'g&#104;s_Ab', 'ghs\\_Ab', 'gh&#x200b;s_Ab', 'g&#104;', 'g&#x200b;h'])(
    'keeps encoded href target anchors effective on composed surfaces: %s',
    async (target) => {
      const prefix = target === 'g&#104;' || target === 'g&#x200b;h' ? 's_Ab' : '';
      const text = `\\href{${target}}{${prefix}.PAYLOADsynthetic999.SIGNATUREsynthetic999 retained evidence} SENTINEL`;
      const result = await runMockReview(
        {
          tenantId: 'tenant-token-regression',
          repository: 'CompleteTech-Review/sandbox',
          pullRequestNumber: 1088,
          headSha,
          files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
        },
        new TokenFindingGateway(text, text),
      );
      const payload = renderDryRunPayload(result);
      expect(payload.review.comments).toHaveLength(1);
      expect(payload.check.output.text).toBe(payload.review.body);
      for (const value of [
        payload.review.body,
        payload.check.output.text,
        payload.review.comments[0]!.body,
      ]) {
        expect(value).not.toContain('PAYLOAD');
        expect(value).not.toContain('SIGNATURE');
        expect(value).toContain('retained evidence');
        expect(value).toContain('SENTINEL');
      }
    },
  );
  it.each([
    [
      'whole removed generic value',
      'password=![private](https://example.invalid) SENTINEL evidence',
      '',
    ],
    [
      'hidden image anchor',
      '![ghs_' +
        'Ab'.repeat(30) +
        '](https://example.invalid).PAYLOADsynthetic999.SIGNATUREsynthetic999 SENTINEL evidence',
      'PAYLOAD',
    ],
    [
      'hidden href anchor',
      '\\href{ghs_' +
        'Ab'.repeat(30) +
        '}{.PAYLOADsynthetic999.SIGNATUREsynthetic999 SENTINEL evidence}',
      'PAYLOAD',
    ],
    [
      'partial hidden prefix',
      '![gh](https://example.invalid)s_.PAYLOADsynthetic999.SIGNATUREsynthetic999 SENTINEL evidence',
      'PAYLOAD',
    ],
  ])(
    'preserves evidence and credential privacy on composed surfaces: %s',
    async (_name, text, absent) => {
      const result = await runMockReview(
        {
          tenantId: 'tenant-token-regression',
          repository: 'CompleteTech-Review/sandbox',
          pullRequestNumber: 1088,
          headSha,
          files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
        },
        new TokenFindingGateway(text, text),
      );
      const payload = renderDryRunPayload(result);
      expect(payload.review.comments).toHaveLength(1);
      expect(payload.check.output.text).toBe(payload.review.body);
      for (const value of [
        payload.review.body,
        payload.check.output.text,
        payload.review.comments[0]!.body,
      ]) {
        expect(value).toContain('SENTINEL evidence');
        expect(value).not.toContain('SIGNATURE');
        if (absent) expect(value).not.toContain(absent);
      }
    },
  );
  it.each([
    [
      'inline code HTML attribute',
      '`<img title="' + token + '">`',
      '`<img title="' + titleToken + '">`',
    ],
    [
      'code fence HTML comment',
      '\n```html\n<!-- ' + token + ' -->\n```\n',
      '`<!-- ' + titleToken + ' -->`',
    ],
    [
      'link payload',
      token.replace('b'.repeat(180), '[' + 'b'.repeat(180) + '](https://example.invalid)'),
      titleToken.replace('b'.repeat(20), '[' + 'b'.repeat(20) + '](https://example.invalid)'),
    ],
    [
      'image payload',
      token.replace('b'.repeat(180), '![' + 'b'.repeat(180) + '](https://example.invalid)'),
      titleToken.replace('b'.repeat(20), '![' + 'b'.repeat(20) + '](https://example.invalid)'),
    ],
    [
      'removed inline image gap',
      token.replace('.', '![public hint](https://example.invalid).'),
      titleToken.replace('.', '![public hint](https://example.invalid).'),
    ],
    [
      'removed reference image gap',
      token.replace('.', '![public hint][ref].') + '\n\n[ref]: https://example.invalid',
      titleToken.replace('.', '![public hint][ref].') + '\n\n[ref]: https://example.invalid',
    ],
    ['raw', token, titleToken],
    [
      'Markdown escaped',
      token.replaceAll('_', '\\_').replaceAll('.', '\\.'),
      titleToken.replaceAll('_', '\\_').replaceAll('.', '\\.'),
    ],
    [
      'entity encoded',
      token.replaceAll('_', '&#95;').replaceAll('.', '&#46;'),
      titleToken.replaceAll('_', '&#95;').replaceAll('.', '&#46;'),
    ],
    ['selectively escaped dots', token.replaceAll('.', '\\.'), titleToken.replaceAll('.', '\\.')],
    [
      'selectively encoded dots',
      token.replaceAll('.', '&#46;'),
      titleToken.replaceAll('.', '&#46;'),
    ],
    ['escaped tail', token + '\\_', titleToken + '\\_'],
    [
      'emphasized body',
      token.replace('b'.repeat(180), '**' + 'b'.repeat(180) + '**'),
      titleToken.replace('b'.repeat(20), '**' + 'b'.repeat(20) + '**'),
    ],
    ['formatted prefix', token.replace('ghs', 'g**hs**'), titleToken.replace('ghs', 'g**hs**')],
    [
      'HTML with quoted attributes',
      token.replace('b'.repeat(180), '<span title="hint">' + 'b'.repeat(180) + '</span>'),
      titleToken.replace('b'.repeat(20), '<span title="hint">' + 'b'.repeat(20) + '</span>'),
    ],
    [
      'body entity after raw prefix',
      token.slice(0, 40) + '&#97;' + token.slice(41),
      titleToken.slice(0, 25) + '&#97;' + titleToken.slice(26),
    ],
  ])(
    'redacts the complete %s token from review, check and inline bodies',
    async (_shape, text, title) => {
      const result = await runMockReview(
        {
          tenantId: 'tenant-token-regression',
          repository: 'CompleteTech-Review/sandbox',
          pullRequestNumber: 1088,
          headSha,
          files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
        },
        new TokenFindingGateway(text, title),
      );
      const payload = renderDryRunPayload(result);
      // Non-vacuity: the same actual finding reaches all three publisher surfaces.
      expect(payload.review.comments).toHaveLength(1);
      expect(payload.check.output.text).toBe(payload.review.body);
      for (const body of [
        payload.review.body,
        payload.check.output.text,
        payload.review.comments[0]!.body,
      ]) {
        expect(body).toContain('REDACTED');
        expect(body).toContain('Sensitive diagnostic');
        // GitHub shorthand neutralization inserts U+200B in short hex runs.
        // Normalize those display controls so leaked title segments cannot hide
        // from the credential oracle while long body fixtures still detect them.
        const plain = body.replace(/[\u200b-\u200d\u2060\ufeff]/g, '');
        expect(plain).not.toContain('ghs');
        expect(plain).not.toMatch(/a{20}|b{20}|c{20}/);
      }
      expect(payload.review.comments[0]!.body).toContain('retained context');
    },
  );

  it.each([
    titleToken.replace('.', '![public hint](https://example.invalid).'),
    titleToken.replace('.', '![public hint][ref].') + '\n\n[ref]: https://example.invalid',
  ])(
    'independently rejects short title credential suffixes after neutralization',
    async (title) => {
      const result = await runMockReview(
        {
          tenantId: 'tenant-token-regression',
          repository: 'CompleteTech-Review/sandbox',
          pullRequestNumber: 1088,
          headSha,
          files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
        },
        new TokenFindingGateway('safe diagnostic', title),
      );
      const payload = renderDryRunPayload(result);
      expect(payload.review.comments).toHaveLength(1);
      expect(payload.check.output.text).toBe(payload.review.body);
      for (const value of [
        payload.review.body,
        payload.check.output.text,
        payload.review.comments[0]!.body,
      ]) {
        const plain = value.replace(/[\u200b-\u200d\u2060\ufeff]/g, '');
        expect(plain).toContain('Sensitive diagnostic \\[REDACTED\\]');
        expect(plain).not.toContain('ghs');
        expect(plain).not.toMatch(/a{20}|b{20}|c{20}/);
      }
      expect(payload.review.comments[0]!.body).toContain(
        'evidence safe diagnostic retained context',
      );
    },
  );

  it.each([
    'password=prefix<!-- hidden -->syntheticSecretTail9',
    'password=prefix![x](https://example.invalid)syntheticSecretTail9',
    'api_key=prefix[hint](https://example.invalid)syntheticSecretTail9',
    'Bearer prefix<span>syntheticSecretTail9',
    '{"db/password": "prefix![x](https://example.invalid)syntheticSecretTail9"}',
  ])(
    'redacts generic credentials across canonical markers on all actual surfaces (%s)',
    async (credential) => {
      const result = await runMockReview(
        {
          tenantId: 'tenant-token-regression',
          repository: 'CompleteTech-Review/sandbox',
          pullRequestNumber: 1088,
          headSha,
          files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
        },
        new TokenFindingGateway(credential, credential),
      );
      const payload = renderDryRunPayload(result);
      expect(payload.review.comments).toHaveLength(1);
      expect(payload.check.output.text).toBe(payload.review.body);
      for (const value of [
        payload.review.body,
        payload.check.output.text,
        payload.review.comments[0]!.body,
      ]) {
        expect(value).toContain('REDACTED');
        expect(value).not.toContain('syntheticSecretTail9');
      }
      expect(payload.review.comments[0]!.body).toContain('retained context');
    },
  );

  it.each([
    ['&lt;x title="safe" after', 'title="safe"', 'html removed'],
    ['&#33;[public hint](https://example.invalid after', 'public hint', 'image removed'],
  ])(
    'retains decoded literal syntax on actual publication surfaces (%s)',
    async (text, evidence, absentMarker) => {
      const result = await runMockReview(
        {
          tenantId: 'tenant-token-regression',
          repository: 'CompleteTech-Review/sandbox',
          pullRequestNumber: 1088,
          headSha,
          files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
        },
        new TokenFindingGateway(text, text),
      );
      const payload = renderDryRunPayload(result);
      expect(payload.review.comments).toHaveLength(1);
      for (const value of [
        payload.review.body,
        payload.check.output.text,
        payload.review.comments[0]!.body,
      ]) {
        expect(value).toContain(evidence);
        expect(value).not.toContain(absentMarker);
      }
    },
  );

  it.each([
    ['entity', '&#92;href{first argument evidence ' + titleToken + '}{important evidence}', true],
    ['code', '`\\href{first argument evidence ' + titleToken + '}{important evidence}`', true],
    [
      'raw prose',
      titleToken.replace('b'.repeat(20), '\\href{not-a-url}{' + 'b'.repeat(20) + '}'),
      false,
    ],
  ] as const)(
    'keeps href evidence and token privacy on actual surfaces (%s)',
    async (_kind, text, literal) => {
      const result = await runMockReview(
        {
          tenantId: 'tenant-token-regression',
          repository: 'CompleteTech-Review/sandbox',
          pullRequestNumber: 1088,
          headSha,
          files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
        },
        new TokenFindingGateway(text, text),
      );
      const payload = renderDryRunPayload(result);
      expect(payload.review.comments).toHaveLength(1);
      for (const value of [
        payload.review.body,
        payload.check.output.text,
        payload.review.comments[0]!.body,
      ]) {
        expect(value).toContain('REDACTED');
        expect(value).not.toMatch(/ghs_|a{20}|b{20}|c{20}/);
        if (literal) {
          expect(value).toContain('first argument evidence');
          expect(value).toContain('important evidence');
        } else {
          expect(value).not.toContain('not-a-url');
          expect(value).not.toContain('href');
        }
      }
    },
  );

  it('retains literal code punctuation evidence in the actual finding body', async () => {
    const evidence = 'Code `g*hs_' + 'a'.repeat(20) + '` remains evidence';
    const result = await runMockReview(
      {
        tenantId: 'tenant-token-regression',
        repository: 'CompleteTech-Review/sandbox',
        pullRequestNumber: 1088,
        headSha,
        files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
      },
      new TokenFindingGateway(evidence, 'safe diagnostic'),
    );
    const payload = renderDryRunPayload(result);
    expect(payload.review.comments).toHaveLength(1);
    expect(payload.review.comments[0]!.body).toContain('g\\*hs\\_' + 'a'.repeat(20));
    expect(payload.review.comments[0]!.body).toContain('remains evidence');
  });

  it('does not expose a raw-boundary token fragment in the actual inline body', async () => {
    const rawLimit = 16000;
    const preceding = (token + ' ').repeat(Math.floor((rawLimit - 21) / (token.length + 1)));
    // The gateway adds the nine-character `evidence ` prefix, so the final token
    // crosses the same raw boundary that the real publisher's sanitizer applies.
    const body = preceding + ' '.repeat(rawLimit - 21 - preceding.length) + token;
    const result = await runMockReview(
      {
        tenantId: 'tenant-token-regression',
        repository: 'CompleteTech-Review/sandbox',
        pullRequestNumber: 1088,
        headSha,
        files: [{ path: 'src/example.ts', content: 'export const answer = 42;\n' }],
      },
      new TokenFindingGateway(body, 'safe title'),
    );
    const payload = renderDryRunPayload(result);
    expect(payload.review.comments).toHaveLength(1);
    const published = payload.review.comments[0]!.body;
    expect(published).toContain('REDACTED');
    expect(published).not.toContain('ghs');
    expect(published).not.toMatch(/a{3}|b{3}|c{3}/);
  });
});
