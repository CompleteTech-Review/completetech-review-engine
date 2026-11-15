import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  createIdentityCipher,
  type IdentityCipherPurpose,
  type IdentityKeyring,
} from '../src/identity-crypto.js';

const key = () => randomBytes(32).toString('base64');
const context = 'review:123:tenant-1:session-1';
const purposes: IdentityCipherPurpose[] = [
  'oauth_state',
  'oauth_token',
  'state_cookie',
  'session_cookie',
];
const make = () => createIdentityCipher({ activeKeyId: 'current', keys: { current: key() } });
const fixedFailure = (operation: () => unknown) =>
  expect(operation).toThrowError(/^Identity cipher unavailable$/);

describe('identity authenticated encryption', () => {
  it.each(purposes)('roundtrips %s and emits only URL-safe envelope components', (purpose) => {
    const cipher = make();
    const plaintext = '\uFEFFcredential:🌈 café 中文\nsecond line';
    const envelope = cipher.seal(purpose, context, plaintext);
    expect(envelope).toMatch(/^v1\.current\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(envelope).not.toContain('credential');
    expect(cipher.open(purpose, context, envelope)).toBe(plaintext);
  });

  it('uses distinct fresh nonces for identical plaintext', () => {
    const cipher = make();
    const envelopes = Array.from({ length: 100 }, () =>
      cipher.seal('oauth_token', context, 'token'),
    );
    expect(new Set(envelopes).size).toBe(100);
    expect(new Set(envelopes.map((envelope) => envelope.split('.')[2])).size).toBe(100);
    for (const envelope of envelopes)
      expect(cipher.open('oauth_token', context, envelope)).toBe('token');
  });

  it('authenticates the purpose and complete app/tenant/session context', () => {
    const cipher = make();
    const envelope = cipher.seal('oauth_token', context, 'credential');
    for (const purpose of purposes.filter((purpose) => purpose !== 'oauth_token'))
      fixedFailure(() => cipher.open(purpose, context, envelope));
    for (const otherContext of [
      'planner:123:tenant-1:session-1',
      'review:124:tenant-1:session-1',
      'review:123:tenant-2:session-1',
      'review:123:tenant-1:session-2',
    ])
      fixedFailure(() => cipher.open('oauth_token', otherContext, envelope));
  });

  it('authenticates field boundaries rather than concatenated context values', () => {
    const cipher = make();
    const envelope = cipher.seal('oauth_token', 'x,session_cookie,y', 'credential');
    fixedFailure(() => cipher.open('session_cookie', 'x,oauth_token,y', envelope));
  });

  it('decrypts an old key after rotation but encrypts only with the active key', () => {
    const old = key();
    const current = key();
    const before = createIdentityCipher({ activeKeyId: 'old', keys: { old } });
    const rotated = createIdentityCipher({ activeKeyId: 'current', keys: { old, current } });
    const envelope = before.seal('session_cookie', context, 'session');
    expect(rotated.open('session_cookie', context, envelope)).toBe('session');
    const renewed = rotated.seal('session_cookie', context, 'new session');
    expect(renewed.split('.')[1]).toBe('current');
    fixedFailure(() => before.open('session_cookie', context, renewed));
    const retired = createIdentityCipher({ activeKeyId: 'current', keys: { current } });
    fixedFailure(() => retired.open('session_cookie', context, envelope));
  });

  it('snapshots the keyring before caller mutation', () => {
    const original = key();
    const options = { activeKeyId: 'active', keys: { active: original } };
    const cipher = createIdentityCipher(options);
    const envelope = cipher.seal('oauth_token', context, 'credential');
    options.activeKeyId = 'replacement';
    options.keys.active = key();
    expect(cipher.open('oauth_token', context, envelope)).toBe('credential');
    const next = cipher.seal('oauth_token', context, 'second');
    expect(next.split('.')[1]).toBe('active');
    expect(
      createIdentityCipher({ activeKeyId: 'active', keys: { active: original } }).open(
        'oauth_token',
        context,
        next,
      ),
    ).toBe('second');
    expect(Object.isFrozen(cipher)).toBe(true);
  });

  it('rejects wrong keys and authenticates the envelope key identifier', () => {
    const bytes = key();
    const cipher = createIdentityCipher({ activeKeyId: 'a', keys: { a: bytes, b: bytes } });
    const envelope = cipher.seal('oauth_token', context, 'credential');
    fixedFailure(() => cipher.open('oauth_token', context, envelope.replace('v1.a.', 'v1.b.')));
    fixedFailure(() => make().open('oauth_token', context, envelope));
    const wrong = createIdentityCipher({ activeKeyId: 'a', keys: { a: key() } });
    fixedFailure(() => wrong.open('oauth_token', context, envelope));
  });

  it('rejects tampered nonce, ciphertext and tag bytes', () => {
    const cipher = make();
    const envelope = cipher.seal('oauth_token', context, 'credential');
    for (const index of [2, 3, 4]) {
      const parts = envelope.split('.');
      const bytes = Buffer.from(parts[index]!, 'base64url');
      bytes[0] = bytes[0]! ^ 1;
      parts[index] = bytes.toString('base64url');
      fixedFailure(() => cipher.open('oauth_token', context, parts.join('.')));
    }
  });

  it('bounds plaintext and context by UTF-8 bytes and preserves an empty plaintext', () => {
    const cipher = make();
    for (const plaintext of ['', 'x'.repeat(16_384), 'é'.repeat(8192)]) {
      const envelope = cipher.seal('state_cookie', 'a'.repeat(1024), plaintext);
      expect(cipher.open('state_cookie', 'a'.repeat(1024), envelope)).toBe(plaintext);
    }
    for (const plaintext of ['x'.repeat(16_385), 'é'.repeat(8193)])
      fixedFailure(() => cipher.seal('state_cookie', context, plaintext));
    for (const invalid of ['', 'x'.repeat(1025), 'é'.repeat(513), '\uD800']) {
      fixedFailure(() => cipher.seal('state_cookie', invalid, 'value'));
      const envelope = cipher.seal('state_cookie', context, 'value');
      fixedFailure(() => cipher.open('state_cookie', invalid, envelope));
    }
    fixedFailure(() => cipher.seal('state_cookie', context, '\uD800'));
  });

  it('rejects malformed, noncanonical, truncated and oversized envelopes with one fixed error', () => {
    const cipher = make();
    const valid = cipher.seal('oauth_token', context, 'credential');
    const parts = valid.split('.');
    const tag = parts[4]!;
    const noncanonicalTag = tag.slice(0, -1) + (tag.endsWith('A') ? 'B' : 'R');
    for (const invalid of [
      '',
      'x'.repeat(22_001),
      `${valid}.extra`,
      valid.replace('v1.', 'v2.'),
      valid.replace('current', 'unknown'),
      valid.slice(0, -1),
      valid + '=',
      valid + '\n',
      valid.replace(parts[2]!, ''),
      valid.replace(parts[2]!, parts[2]! + '='),
      valid.replace(tag, noncanonicalTag),
      valid.replace(parts[3]!, 'A'),
    ])
      fixedFailure(() => cipher.open('oauth_token', context, invalid));
  });

  it('rejects authenticated bytes that are not valid UTF-8', () => {
    const rawKey = randomBytes(32);
    const nonce = randomBytes(12);
    const cipher = createIdentityCipher({
      activeKeyId: 'current',
      keys: { current: rawKey.toString('base64') },
    });
    const producer = createCipheriv('aes-256-gcm', rawKey, nonce, { authTagLength: 16 });
    producer.setAAD(
      Buffer.from(
        JSON.stringify(['ctr-identity', 'v1', 'oauth_token', context, 'current']),
        'utf8',
      ),
    );
    const bytes = Buffer.concat([producer.update(Buffer.from([0xc3, 0x28])), producer.final()]);
    const envelope = [
      'v1',
      'current',
      nonce.toString('base64url'),
      bytes.toString('base64url'),
      producer.getAuthTag().toString('base64url'),
    ].join('.');
    fixedFailure(() => cipher.open('oauth_token', context, envelope));
  });

  it('rejects invalid keyrings without reflecting configured secret material', () => {
    const valid = key();
    const invalid: unknown[] = [
      null,
      {},
      { activeKeyId: 'missing', keys: { current: valid } },
      { activeKeyId: 'current', keys: {} },
      { activeKeyId: 'bad.id', keys: { 'bad.id': valid } },
      { activeKeyId: 'current', keys: [] },
      { activeKeyId: 'current', keys: { current: 'private credential' } },
      { activeKeyId: 'current', keys: { current: randomBytes(31).toString('base64') } },
      { activeKeyId: 'current', keys: { current: randomBytes(33).toString('base64') } },
      { activeKeyId: 'current', keys: { current: valid.replace(/=$/, '') } },
      { activeKeyId: 'current', keys: { current: valid + '\n' } },
      {
        activeKeyId: 'k0',
        keys: Object.fromEntries(Array.from({ length: 9 }, (_, index) => [`k${index}`, valid])),
      },
    ];
    for (const options of invalid)
      fixedFailure(() => createIdentityCipher(options as IdentityKeyring));
  });

  it('fails closed on invalid runtime types and configuration getters', () => {
    const cipher = make();
    const valid = cipher.seal('oauth_token', context, 'credential');
    fixedFailure(() => cipher.seal('other' as IdentityCipherPurpose, context, 'credential'));
    fixedFailure(() => cipher.open('other' as IdentityCipherPurpose, context, valid));
    fixedFailure(() => cipher.seal('oauth_token', null as unknown as string, 'credential'));
    fixedFailure(() => cipher.seal('oauth_token', context, null as unknown as string));
    fixedFailure(() => cipher.open('oauth_token', context, {} as string));
    const options = {
      get activeKeyId(): string {
        throw new Error('configured secret must not escape');
      },
      keys: { current: key() },
    };
    fixedFailure(() => createIdentityCipher(options));
  });
});
