import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { TextDecoder } from 'node:util';

export interface IdentityKeyring {
  readonly activeKeyId: string;
  /** Canonical standard base64 encoding of exactly 32 bytes per key. */
  readonly keys: Readonly<Record<string, string>>;
}

export type IdentityCipherPurpose =
  'oauth_state' | 'oauth_token' | 'state_cookie' | 'session_cookie';

export interface IdentityCipher {
  seal(purpose: IdentityCipherPurpose, context: string, plaintext: string): string;
  open(purpose: IdentityCipherPurpose, context: string, envelope: string): string;
}

const PURPOSES = new Set(['oauth_state', 'oauth_token', 'state_cookie', 'session_cookie']);
const KEY_ID = /^[A-Za-z0-9_-]{1,32}$/;
const MAX_PLAINTEXT_BYTES = 16_384;
const MAX_CONTEXT_BYTES = 1024;
const MAX_ENVELOPE_BYTES = 22_000;
const unavailable = () => new Error('Identity cipher unavailable');

function validText(value: unknown, maxBytes: number, allowEmpty: boolean): value is string {
  return (
    typeof value === 'string' &&
    (allowEmpty || value.length > 0) &&
    value.length <= maxBytes &&
    Buffer.byteLength(value, 'utf8') <= maxBytes &&
    // Reject lone UTF-16 surrogates instead of silently encrypting replacement characters.
    Buffer.from(value, 'utf8').toString('utf8') === value
  );
}

function associatedData(purpose: IdentityCipherPurpose, context: string, keyId: string): Buffer {
  if (!PURPOSES.has(purpose) || !validText(context, MAX_CONTEXT_BYTES, false)) throw unavailable();
  // JSON boundaries prevent collisions between purpose, context and key identifier.
  return Buffer.from(JSON.stringify(['ctr-identity', 'v1', purpose, context, keyId]), 'utf8');
}

function decode(part: string, maximumBytes: number, exactBytes?: number): Buffer {
  if (!/^[A-Za-z0-9_-]*$/.test(part)) throw unavailable();
  const bytes = Buffer.from(part, 'base64url');
  if (
    bytes.length > maximumBytes ||
    (exactBytes !== undefined && bytes.length !== exactBytes) ||
    bytes.toString('base64url') !== part
  )
    throw unavailable();
  return bytes;
}

/**
 * Server-owned encryption. Callers bind context to their app, tenant and record identity.
 * Keys are copied once; later mutations of the configuration cannot change this cipher.
 * Every failure has a fixed message, including authentication and malformed input errors.
 */
export function createIdentityCipher(keyring: IdentityKeyring): IdentityCipher {
  let activeKeyId: string;
  const keys = new Map<string, Buffer>();
  try {
    if (!keyring || typeof keyring !== 'object') throw unavailable();
    const configuredActive = keyring.activeKeyId;
    const configuredKeys = keyring.keys;
    if (typeof configuredActive !== 'string' || !KEY_ID.test(configuredActive)) throw unavailable();
    activeKeyId = configuredActive;
    if (!configuredKeys || typeof configuredKeys !== 'object' || Array.isArray(configuredKeys))
      throw unavailable();
    const entries = Object.entries(configuredKeys);
    if (entries.length < 1 || entries.length > 8) throw unavailable();
    for (const [id, encoded] of entries) {
      if (!KEY_ID.test(id) || typeof encoded !== 'string' || !/^[A-Za-z0-9+/]{43}=$/.test(encoded))
        throw unavailable();
      const key = Buffer.from(encoded, 'base64');
      if (key.length !== 32 || key.toString('base64') !== encoded) throw unavailable();
      keys.set(id, key);
    }
    if (!keys.has(activeKeyId)) throw unavailable();
  } catch {
    throw unavailable();
  }

  return Object.freeze({
    seal(purpose: IdentityCipherPurpose, context: string, plaintext: string): string {
      try {
        const aad = associatedData(purpose, context, activeKeyId);
        if (!validText(plaintext, MAX_PLAINTEXT_BYTES, true)) throw unavailable();
        const nonce = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', keys.get(activeKeyId)!, nonce, {
          authTagLength: 16,
        });
        cipher.setAAD(aad);
        const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
        return [
          'v1',
          activeKeyId,
          nonce.toString('base64url'),
          encrypted.toString('base64url'),
          cipher.getAuthTag().toString('base64url'),
        ].join('.');
      } catch {
        throw unavailable();
      }
    },
    open(purpose: IdentityCipherPurpose, context: string, envelope: string): string {
      try {
        if (
          typeof envelope !== 'string' ||
          envelope.length > MAX_ENVELOPE_BYTES ||
          !/^[A-Za-z0-9_.-]+$/.test(envelope)
        )
          throw unavailable();
        const parts = envelope.split('.');
        if (parts.length !== 5 || parts[0] !== 'v1') throw unavailable();
        const [, keyId, noncePart, encryptedPart, tagPart] = parts;
        if (!keyId || !KEY_ID.test(keyId)) throw unavailable();
        const key = keys.get(keyId);
        if (!key) throw unavailable();
        const aad = associatedData(purpose, context, keyId);
        const nonce = decode(noncePart!, 12, 12);
        const encrypted = decode(encryptedPart!, MAX_PLAINTEXT_BYTES);
        const tag = decode(tagPart!, 16, 16);
        const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: 16 });
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        const plaintext = Buffer.concat([decipher.update(encrypted), decipher.final()]);
        try {
          return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(plaintext);
        } finally {
          plaintext.fill(0);
        }
      } catch {
        throw unavailable();
      }
    },
  });
}
