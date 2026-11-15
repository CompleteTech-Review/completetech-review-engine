import { KMSClient, GenerateDataKeyCommand, DecryptCommand } from '@aws-sdk/client-kms';
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { SecretsManagerClient, GetSecretValueCommand } from '@aws-sdk/client-secrets-manager';
import { MAX_ENVELOPE_BYTES, type KeyService } from './envelope.js';
import type { EvidenceObjectStore } from './runtime.js';

export class EvidenceAdapterError extends Error {
  constructor(readonly reason: 'invalid' | 'unavailable') {
    super(`Evidence adapter ${reason}`);
    this.name = 'EvidenceAdapterError';
  }
}

export interface AwsEvidenceOptions {
  region: string;
  bucket: string;
  keyId: string;
  /** Explicit local-reference topology; never accepted as AWS qualification. */
  localEndpoint?: string;
}

function endpoint(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new EvidenceAdapterError('invalid');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new EvidenceAdapterError('invalid');
  }
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !url.port ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  )
    throw new EvidenceAdapterError('invalid');
  return url.origin;
}

async function bounded<T>(
  signal: AbortSignal | undefined,
  operation: (signal: AbortSignal) => Promise<T>,
  discard?: (value: T) => void,
): Promise<T> {
  if (signal?.aborted) throw new EvidenceAdapterError('unavailable');
  const deadline = AbortSignal.timeout(20_000);
  const combined = signal ? AbortSignal.any([signal, deadline]) : deadline;
  try {
    const result = await operation(combined);
    if (combined.aborted) {
      discard?.(result);
      throw new EvidenceAdapterError('unavailable');
    }
    return result;
  } catch {
    throw new EvidenceAdapterError('unavailable');
  }
}

/** Credentials use the SDK workload-identity chain; only local reference uses documented test credentials. */
export function createAwsEvidenceAdapters(options: AwsEvidenceOptions) {
  if (
    !/^[a-z]{2}(?:-[a-z]+)+-\d$/.test(options.region) ||
    !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(options.bucket) ||
    options.bucket.includes('..') ||
    !/^arn:aws(?:-us-gov|-cn)?:kms:[a-z0-9-]+:\d{12}:key\/(?:[a-f0-9-]{36}|mrk-[a-f0-9]{32})$/.test(
      options.keyId,
    )
  )
    throw new EvidenceAdapterError('invalid');
  const localEndpoint = endpoint(options.localEndpoint);
  const keyId = options.keyId;
  const bucket = options.bucket;
  const config = {
    region: options.region,
    maxAttempts: 1,
    ...(localEndpoint
      ? {
          endpoint: localEndpoint,
          credentials: { accessKeyId: 'test', secretAccessKey: 'test' },
        }
      : {}),
  };
  const s3 = new S3Client({ ...config, forcePathStyle: !!localEndpoint });
  const kms = new KMSClient(config);
  const secrets = new SecretsManagerClient(config);
  const keys: KeyService = {
    generate(context, signal) {
      return bounded(
        signal,
        async (abortSignal) => {
          const result = await kms.send(
            new GenerateDataKeyCommand({
              KeyId: keyId,
              KeySpec: 'AES_256',
              EncryptionContext: { ...context },
            }),
            { abortSignal },
          );
          if (
            !result.Plaintext ||
            result.Plaintext.byteLength !== 32 ||
            !result.CiphertextBlob ||
            result.CiphertextBlob.byteLength < 1 ||
            result.CiphertextBlob.byteLength > 8192 ||
            result.KeyId !== keyId
          ) {
            result.Plaintext?.fill(0);
            throw new EvidenceAdapterError('unavailable');
          }
          return { plaintext: result.Plaintext, wrapped: result.CiphertextBlob, keyId };
        },
        (result) => result.plaintext.fill(0),
      );
    },
    unwrap(wrapped, requestedKeyId, context, signal) {
      if (requestedKeyId !== keyId) return Promise.reject(new EvidenceAdapterError('invalid'));
      return bounded(
        signal,
        async (abortSignal) => {
          const result = await kms.send(
            new DecryptCommand({
              KeyId: keyId,
              CiphertextBlob: wrapped,
              EncryptionContext: { ...context },
            }),
            { abortSignal },
          );
          if (!result.Plaintext || result.Plaintext.byteLength !== 32 || result.KeyId !== keyId) {
            result.Plaintext?.fill(0);
            throw new EvidenceAdapterError('unavailable');
          }
          return result.Plaintext;
        },
        (result) => result.fill(0),
      );
    },
  };
  const objects: EvidenceObjectStore = {
    putIfAbsent(key, bytes, signal) {
      if (bytes.byteLength > MAX_ENVELOPE_BYTES)
        return Promise.reject(new EvidenceAdapterError('invalid'));
      return bounded(signal, async (abortSignal) => {
        try {
          await s3.send(
            new PutObjectCommand({
              Bucket: bucket,
              Key: key,
              Body: bytes,
              IfNoneMatch: '*',
              ContentType: 'application/json',
            }),
            { abortSignal },
          );
          return 'created' as const;
        } catch (error) {
          if (
            error &&
            typeof error === 'object' &&
            '$metadata' in error &&
            (error.$metadata as { httpStatusCode?: number }).httpStatusCode === 412
          )
            return 'exists' as const;
          throw new EvidenceAdapterError('unavailable');
        }
      });
    },
    read(key, signal) {
      return bounded(signal, async (abortSignal) => {
        let result;
        try {
          result = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }), {
            abortSignal,
          });
        } catch (error) {
          if (
            error &&
            typeof error === 'object' &&
            '$metadata' in error &&
            (error.$metadata as { httpStatusCode?: number }).httpStatusCode === 404
          )
            return undefined;
          throw new EvidenceAdapterError('unavailable');
        }
        const body = result.Body;
        if (
          !body ||
          result.ContentLength === undefined ||
          result.ContentLength < 1 ||
          result.ContentLength > MAX_ENVELOPE_BYTES
        ) {
          if (body && 'destroy' in body && typeof body.destroy === 'function') body.destroy();
          throw new EvidenceAdapterError('unavailable');
        }
        let total = 0;
        const chunks: Buffer[] = [];
        try {
          for await (const chunk of body as AsyncIterable<Uint8Array>) {
            const bytes = Buffer.from(chunk);
            total += bytes.byteLength;
            if (abortSignal.aborted || total > MAX_ENVELOPE_BYTES)
              throw new EvidenceAdapterError('unavailable');
            chunks.push(bytes);
          }
          if (total !== result.ContentLength) throw new EvidenceAdapterError('unavailable');
          return Buffer.concat(chunks);
        } finally {
          if ('destroy' in body && typeof body.destroy === 'function') body.destroy();
        }
      });
    },
  };
  return {
    keys,
    objects,
    async readSecret(reference: string, signal?: AbortSignal): Promise<string> {
      if (
        !/^arn:aws(?:-us-gov|-cn)?:secretsmanager:[a-z0-9-]+:\d{12}:secret:[A-Za-z0-9/_+=.@-]+$/.test(
          reference,
        )
      )
        throw new EvidenceAdapterError('invalid');
      return bounded(signal, async (abortSignal) => {
        const value = await secrets.send(new GetSecretValueCommand({ SecretId: reference }), {
          abortSignal,
        });
        if (!value.SecretString || Buffer.byteLength(value.SecretString) > 8192)
          throw new EvidenceAdapterError('unavailable');
        return value.SecretString;
      });
    },
    close() {
      s3.destroy();
      kms.destroy();
      secrets.destroy();
    },
  };
}
