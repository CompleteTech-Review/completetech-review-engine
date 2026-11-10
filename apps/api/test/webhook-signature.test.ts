import { createHmac } from 'node:crypto';
import type * as NodeCrypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyWebhookSignature } from '../src/webhook-signature.js';

/**
 * Counts every constant-time comparison the verifier makes. The real primitive still runs,
 * so results are unchanged; only the call count is observed.
 */
const comparisons = vi.hoisted(() => ({ calls: 0 }));

vi.mock('node:crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeCrypto>();
  return {
    ...actual,
    timingSafeEqual: (a: NodeJS.ArrayBufferView, b: NodeJS.ArrayBufferView): boolean => {
      comparisons.calls += 1;
      return actual.timingSafeEqual(a, b);
    },
  };
});

/** Known vectors from the primary sources, checked against node:crypto before use. */
const GITHUB_SECRET = "It's a Secret to Everybody";
const GITHUB_PAYLOAD = Buffer.from('Hello, World!');
const GITHUB_SIGNATURE = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';
/** RFC 4231 section 4.3 (test case 2). */
const RFC4231_KEY = 'Jefe';
const RFC4231_DATA = Buffer.from('what do ya want for nothing?');
const RFC4231_SIGNATURE = 'sha256=5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843';

const KEY_A = 'webhook-key-alpha-0001';
const KEY_B = 'webhook-key-bravo-0002';
const KEY_C = 'webhook-key-charlie-03';

function sign(key: string, body: Buffer): string {
  return `sha256=${createHmac('sha256', key).update(body).digest('hex')}`;
}

function sha1Signature(key: string, body: Buffer): string {
  return createHmac('sha1', key).update(body).digest('hex');
}

beforeEach(() => {
  comparisons.calls = 0;
});

describe('verifyWebhookSignature: known vectors', () => {
  it('accepts the GitHub documented example', () => {
    expect(verifyWebhookSignature([GITHUB_SECRET], GITHUB_PAYLOAD, GITHUB_SIGNATURE)).toBe(true);
  });

  it('accepts the RFC 4231 HMAC-SHA-256 test case 2 through the same primitive', () => {
    expect(verifyWebhookSignature([RFC4231_KEY], RFC4231_DATA, RFC4231_SIGNATURE)).toBe(true);
  });

  it('rejects the GitHub example under a different key or a different payload', () => {
    expect(verifyWebhookSignature([KEY_A], GITHUB_PAYLOAD, GITHUB_SIGNATURE)).toBe(false);
    expect(
      verifyWebhookSignature([GITHUB_SECRET], Buffer.from('Hello, World'), GITHUB_SIGNATURE),
    ).toBe(false);
  });
});

describe('verifyWebhookSignature: header format', () => {
  const body = Buffer.from('{"action":"opened"}');
  const valid = sign(KEY_A, body);
  const hex = valid.slice('sha256='.length);

  it('accepts exactly sha256= plus 64 lowercase hex characters', () => {
    expect(verifyWebhookSignature([KEY_A], body, valid)).toBe(true);
  });

  it.each([
    ['a missing header', undefined],
    ['an empty header', ''],
    ['the prefix alone', 'sha256='],
    ['a bare digest without the prefix', hex],
    ['an uppercase prefix', `SHA256=${hex}`],
    ['an uppercase digest', `sha256=${hex.toUpperCase()}`],
    ['a digest one character short', `sha256=${hex.slice(1)}`],
    ['a digest one character long', `${valid}0`],
    ['a non-hex character', `sha256=${'g'}${hex.slice(1)}`],
    ['surrounding whitespace', ` ${valid} `],
    ['a repeated value joined by a comma', `${valid}, ${valid}`],
    ['a header array', [valid]],
    ['a number', 1234],
  ])('rejects %s', (_label, header) => {
    expect(verifyWebhookSignature([KEY_A], body, header)).toBe(false);
  });

  it('rejects a SHA-1 HMAC, which is never a fallback', () => {
    const legacy = sha1Signature(KEY_A, body);
    expect(verifyWebhookSignature([KEY_A], body, `sha1=${legacy}`)).toBe(false);
    expect(verifyWebhookSignature([KEY_A], body, `sha256=${legacy}`)).toBe(false);
  });

  it('rejects a header whose digest differs in one bit', () => {
    const lastNibble = hex.at(-1) === '0' ? '1' : '0';
    expect(verifyWebhookSignature([KEY_A], body, `sha256=${hex.slice(0, -1)}${lastNibble}`)).toBe(
      false,
    );
  });
});

describe('verifyWebhookSignature: exact raw bytes', () => {
  it('rejects a body changed by one byte', () => {
    const body = Buffer.from('{"action":"opened"}');
    const changed = Buffer.from('{"action":"openee"}');
    expect(verifyWebhookSignature([KEY_A], changed, sign(KEY_A, body))).toBe(false);
  });

  it('rejects a body that was parsed and re-serialized', () => {
    const compact = Buffer.from('{"action":"opened","n":1}');
    const pretty = Buffer.from(JSON.stringify(JSON.parse(compact.toString('utf8')), null, 2));
    expect(verifyWebhookSignature([KEY_A], pretty, sign(KEY_A, compact))).toBe(false);
    expect(verifyWebhookSignature([KEY_A], compact, sign(KEY_A, compact))).toBe(true);
  });

  it('verifies invalid UTF-8 bytes as bytes, not as a decoded string', () => {
    const raw = Buffer.from([0x7b, 0xff, 0xfe, 0x80, 0x00, 0x7d]);
    const decoded = Buffer.from(raw.toString('utf8'));
    expect(raw.equals(decoded)).toBe(false);
    expect(verifyWebhookSignature([KEY_A], raw, sign(KEY_A, raw))).toBe(true);
    expect(verifyWebhookSignature([KEY_A], decoded, sign(KEY_A, raw))).toBe(false);
  });

  it('keeps a UTF-8 byte order mark and CRLF line endings in the signed bytes', () => {
    const withBom = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from('{\r\n"a":1\r\n}'),
    ]);
    const withoutBom = withBom.subarray(3);
    expect(verifyWebhookSignature([KEY_A], withBom, sign(KEY_A, withBom))).toBe(true);
    expect(verifyWebhookSignature([KEY_A], withoutBom, sign(KEY_A, withBom))).toBe(false);
  });

  it('verifies an empty body only against the HMAC of zero bytes', () => {
    const empty = Buffer.alloc(0);
    expect(verifyWebhookSignature([KEY_A], empty, sign(KEY_A, empty))).toBe(true);
    expect(verifyWebhookSignature([KEY_A], empty, sign(KEY_A, Buffer.from(' ')))).toBe(false);
  });

  it('verifies a form-urlencoded body byte-for-byte', () => {
    const form = Buffer.from('payload=%7B%22action%22%3A%22opened%22%7D&x=1+2');
    expect(verifyWebhookSignature([KEY_A], form, sign(KEY_A, form))).toBe(true);
    expect(
      verifyWebhookSignature(
        [KEY_A],
        Buffer.from(form.toString('utf8').replace('+', ' ')),
        sign(KEY_A, form),
      ),
    ).toBe(false);
  });
});

describe('verifyWebhookSignature: configured keys', () => {
  const body = Buffer.from('{"action":"opened"}');

  it('accepts a signature from any configured key, in either position', () => {
    expect(verifyWebhookSignature([KEY_A, KEY_B], body, sign(KEY_A, body))).toBe(true);
    expect(verifyWebhookSignature([KEY_A, KEY_B], body, sign(KEY_B, body))).toBe(true);
  });

  it('rejects a signature from a key that is not configured', () => {
    expect(verifyWebhookSignature([KEY_A, KEY_B], body, sign(KEY_C, body))).toBe(false);
  });

  it('rejects everything when no key is configured', () => {
    expect(verifyWebhookSignature([], body, sign(KEY_A, body))).toBe(false);
    expect(verifyWebhookSignature([], body, sign('', body))).toBe(false);
  });

  it('compares every configured key once, whatever the outcome', () => {
    const keys = [KEY_A, KEY_B];
    const cases: Array<[string, string | undefined]> = [
      ['first key matches', sign(KEY_A, body)],
      ['second key matches', sign(KEY_B, body)],
      ['no key matches', sign(KEY_C, body)],
      ['header malformed', 'sha256=nothex'],
      ['header missing', undefined],
    ];
    for (const [label, header] of cases) {
      comparisons.calls = 0;
      verifyWebhookSignature(keys, body, header);
      expect(comparisons.calls, label).toBe(keys.length);
    }
  });

  it('makes a comparison for a single key and none for an empty key list', () => {
    comparisons.calls = 0;
    verifyWebhookSignature([KEY_A], body, sign(KEY_A, body));
    expect(comparisons.calls).toBe(1);

    comparisons.calls = 0;
    verifyWebhookSignature([], body, sign(KEY_A, body));
    expect(comparisons.calls).toBe(0);
  });
});
