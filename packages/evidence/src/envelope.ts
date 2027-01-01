import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';

export const MAX_EVIDENCE_PLAINTEXT_BYTES = 4 * 1024 * 1024;
export const MAX_ENVELOPE_BYTES = 6 * 1024 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const DIGEST = /^[0-9a-f]{64}$/;
const CONTEXT_KEYS = [
  'tenantId',
  'reviewRunId',
  'headSha',
  'artifactId',
  'plaintextDigest',
  'expiresAt',
] as const;
const ENVELOPE_KEYS = ['version', 'context', 'keyId', 'wrappedKey', 'nonce', 'tag', 'ciphertext'];

export interface EnvelopeContext {
  tenantId: string;
  reviewRunId: string;
  headSha: string;
  artifactId: string;
  plaintextDigest: string;
  expiresAt: string;
}

/** Plaintext key buffers transfer to this module and are wiped after each operation. */
export interface KeyService {
  generate(
    context: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ): Promise<{ plaintext: Uint8Array; wrapped: Uint8Array; keyId: string }>;
  unwrap(
    wrapped: Uint8Array,
    keyId: string,
    context: Readonly<Record<string, string>>,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
}

/** Rewraps only the opaque data-key ciphertext; implementations must honor the supplied IDs. */
export type RewrapOperation = (
  wrapped: Uint8Array,
  sourceKeyId: string,
  destinationKeyId: string,
  context: Readonly<Record<string, string>>,
  signal?: AbortSignal,
) => Promise<Uint8Array>;

export class EnvelopeError extends Error {
  constructor(readonly reason: 'invalid_input' | 'unavailable' | 'cancelled') {
    super(`Evidence envelope ${reason}`);
    this.name = 'EnvelopeError';
  }
}

function checkCancellation(signal?: AbortSignal): void {
  if (signal?.aborted) throw new EnvelopeError('cancelled');
}

function objectWithKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  );
}

function copyContext(value: unknown): Readonly<EnvelopeContext> {
  if (!objectWithKeys(value, CONTEXT_KEYS)) throw new EnvelopeError('invalid_input');
  const { tenantId, reviewRunId, headSha, artifactId, plaintextDigest, expiresAt } = value;
  if (
    typeof tenantId !== 'string' ||
    !UUID.test(tenantId) ||
    typeof reviewRunId !== 'string' ||
    !UUID.test(reviewRunId) ||
    typeof artifactId !== 'string' ||
    !UUID.test(artifactId) ||
    typeof headSha !== 'string' ||
    !/^[0-9a-f]{40}$/.test(headSha) ||
    typeof plaintextDigest !== 'string' ||
    !DIGEST.test(plaintextDigest) ||
    typeof expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(expiresAt)) ||
    new Date(expiresAt).toISOString() !== expiresAt
  )
    throw new EnvelopeError('invalid_input');
  return Object.freeze({ tenantId, reviewRunId, headSha, artifactId, plaintextDigest, expiresAt });
}

function authenticationData(context: Readonly<EnvelopeContext>): Buffer {
  return Buffer.from(JSON.stringify({ version: 1, ...context }));
}

function keyContext(context: Readonly<EnvelopeContext>): Readonly<Record<string, string>> {
  return Object.freeze({ purpose: 'ctr-evidence-v1', ...context });
}

function validKeyId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 2048 &&
    [...value].every(
      (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
    )
  );
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

function decodeBase64(value: unknown, minimum: number, maximum: number): Buffer {
  if (
    typeof value !== 'string' ||
    value.length > Math.ceil(maximum / 3) * 4 ||
    value.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(value)
  )
    throw new EnvelopeError('invalid_input');
  const decoded = Buffer.from(value, 'base64');
  if (decoded.length < minimum || decoded.length > maximum || decoded.toString('base64') !== value)
    throw new EnvelopeError('invalid_input');
  return decoded;
}

function safeError(error: unknown, signal?: AbortSignal): EnvelopeError {
  if (signal?.aborted) return new EnvelopeError('cancelled');
  return error instanceof EnvelopeError ? error : new EnvelopeError('unavailable');
}

/** Encrypts one bounded payload. Expiry is authenticated; the caller enforces its clock policy. */
export async function sealEnvelope(
  plaintext: Uint8Array,
  context: EnvelopeContext,
  keys: KeyService,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let source: Buffer | undefined;
  let suppliedKey: Uint8Array | undefined;
  let ownedKey: Buffer | undefined;
  try {
    checkCancellation(signal);
    const binding = copyContext(context);
    if (
      !(plaintext instanceof Uint8Array) ||
      plaintext.byteLength < 1 ||
      plaintext.byteLength > MAX_EVIDENCE_PLAINTEXT_BYTES
    )
      throw new EnvelopeError('invalid_input');
    source = Buffer.from(plaintext);
    if (createHash('sha256').update(source).digest('hex') !== binding.plaintextDigest)
      throw new EnvelopeError('invalid_input');
    const generated = await keys.generate(keyContext(binding), signal);
    suppliedKey = generated?.plaintext;
    checkCancellation(signal);
    if (
      !(suppliedKey instanceof Uint8Array) ||
      suppliedKey.byteLength !== 32 ||
      !(generated.wrapped instanceof Uint8Array) ||
      generated.wrapped.byteLength < 1 ||
      generated.wrapped.byteLength > 8192 ||
      !validKeyId(generated.keyId)
    )
      throw new EnvelopeError('invalid_input');
    ownedKey = Buffer.from(suppliedKey);
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', ownedKey, nonce);
    cipher.setAAD(authenticationData(binding));
    const ciphertext = Buffer.concat([cipher.update(source), cipher.final()]);
    const envelope = Buffer.from(
      JSON.stringify({
        version: 1,
        context: binding,
        keyId: generated.keyId,
        wrappedKey: Buffer.from(generated.wrapped).toString('base64'),
        nonce: nonce.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'),
        ciphertext: ciphertext.toString('base64'),
      }),
    );
    if (envelope.byteLength > MAX_ENVELOPE_BYTES) throw new EnvelopeError('invalid_input');
    checkCancellation(signal);
    return envelope;
  } catch (error) {
    throw safeError(error, signal);
  } finally {
    source?.fill(0);
    ownedKey?.fill(0);
    if (suppliedKey instanceof Uint8Array) suppliedKey.fill(0);
  }
}

/** Authenticates the complete binding and digest before any plaintext leaves this module. */
export async function openEnvelope(
  bytes: Uint8Array,
  expectedContext: EnvelopeContext,
  keys: KeyService,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let suppliedKey: Uint8Array | undefined;
  let ownedKey: Buffer | undefined;
  let plaintext: Buffer | undefined;
  let returned = false;
  try {
    checkCancellation(signal);
    const expected = copyContext(expectedContext);
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength < 1 ||
      bytes.byteLength > MAX_ENVELOPE_BYTES
    )
      throw new EnvelopeError('invalid_input');
    let envelope: unknown;
    try {
      envelope = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw new EnvelopeError('invalid_input');
    }
    if (
      !objectWithKeys(envelope, ENVELOPE_KEYS) ||
      envelope.version !== 1 ||
      !validKeyId(envelope.keyId)
    )
      throw new EnvelopeError('invalid_input');
    const actual = copyContext(envelope.context);
    if (CONTEXT_KEYS.some((field) => expected[field] !== actual[field]))
      throw new EnvelopeError('invalid_input');
    const wrapped = decodeBase64(envelope.wrappedKey, 1, 8192);
    const nonce = decodeBase64(envelope.nonce, 12, 12);
    const tag = decodeBase64(envelope.tag, 16, 16);
    const ciphertext = decodeBase64(envelope.ciphertext, 1, MAX_EVIDENCE_PLAINTEXT_BYTES);
    suppliedKey = await keys.unwrap(wrapped, envelope.keyId, keyContext(expected), signal);
    checkCancellation(signal);
    if (!(suppliedKey instanceof Uint8Array) || suppliedKey.byteLength !== 32)
      throw new EnvelopeError('invalid_input');
    ownedKey = Buffer.from(suppliedKey);
    const decipher = createDecipheriv('aes-256-gcm', ownedKey, nonce);
    decipher.setAAD(authenticationData(expected));
    decipher.setAuthTag(tag);
    let pending: Buffer | undefined;
    try {
      pending = decipher.update(ciphertext);
      plaintext = Buffer.concat([pending, decipher.final()]);
    } catch {
      throw new EnvelopeError('invalid_input');
    } finally {
      pending?.fill(0);
    }
    if (createHash('sha256').update(plaintext).digest('hex') !== expected.plaintextDigest)
      throw new EnvelopeError('invalid_input');
    checkCancellation(signal);
    returned = true;
    return plaintext;
  } catch (error) {
    throw safeError(error, signal);
  } finally {
    ownedKey?.fill(0);
    if (suppliedKey instanceof Uint8Array) suppliedKey.fill(0);
    if (!returned) plaintext?.fill(0);
  }
}

/**
 * Verifies an envelope and changes only its wrapping key. The tenant and complete
 * artifact binding are supplied by the trusted caller and authenticated on both reads.
 */
export async function rotateEnvelope(
  bytes: Uint8Array,
  expectedContext: EnvelopeContext,
  approvedSourceKeyId: string,
  approvedDestinationKeyId: string,
  keys: KeyService,
  rewrap: RewrapOperation,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  let originalPlaintext: Uint8Array | undefined;
  let candidatePlaintext: Uint8Array | undefined;
  try {
    checkCancellation(signal);
    const expected = copyContext(expectedContext);
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.byteLength < 1 ||
      bytes.byteLength > MAX_ENVELOPE_BYTES ||
      !validKeyId(approvedSourceKeyId) ||
      !validKeyId(approvedDestinationKeyId) ||
      approvedSourceKeyId === approvedDestinationKeyId ||
      typeof rewrap !== 'function'
    )
      throw new EnvelopeError('invalid_input');

    let document: unknown;
    try {
      document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch {
      throw new EnvelopeError('invalid_input');
    }
    if (
      !objectWithKeys(document, ENVELOPE_KEYS) ||
      document.version !== 1 ||
      document.keyId !== approvedSourceKeyId
    )
      throw new EnvelopeError('invalid_input');

    originalPlaintext = await openEnvelope(bytes, expected, keys, signal);
    checkCancellation(signal);
    const sourceWrapped = decodeBase64(document.wrappedKey, 1, 8192);
    const destinationWrapped = await rewrap(
      sourceWrapped,
      approvedSourceKeyId,
      approvedDestinationKeyId,
      keyContext(expected),
      signal,
    );
    checkCancellation(signal);
    if (
      !(destinationWrapped instanceof Uint8Array) ||
      destinationWrapped.byteLength < 1 ||
      destinationWrapped.byteLength > 8192
    )
      throw new EnvelopeError('invalid_input');

    const candidate = Buffer.from(
      JSON.stringify({
        ...document,
        keyId: approvedDestinationKeyId,
        wrappedKey: Buffer.from(destinationWrapped).toString('base64'),
      }),
    );
    if (candidate.byteLength > MAX_ENVELOPE_BYTES) throw new EnvelopeError('invalid_input');
    candidatePlaintext = await openEnvelope(candidate, expected, keys, signal);
    checkCancellation(signal);
    if (!equalBytes(candidatePlaintext, originalPlaintext))
      throw new EnvelopeError('invalid_input');
    return candidate;
  } catch (error) {
    throw safeError(error, signal);
  } finally {
    originalPlaintext?.fill(0);
    candidatePlaintext?.fill(0);
  }
}
