import { Worker } from 'node:worker_threads';
import type { ReviewFile } from './types.js';

export interface AnchorSpec {
  readonly file: string;
  readonly rule: string;
  readonly line?: number | undefined;
  readonly column?: number | undefined;
  readonly discriminator?: string | undefined;
}
export interface SourceAnchor {
  readonly line: number;
  readonly anchor: string;
  readonly discriminator: string;
}

/** Content-free failures are safe to propagate through the review pipeline. */
export class FingerprintAnchorError extends Error {
  constructor(readonly code: 'INVALID_INPUT' | 'RESOURCE_LIMIT' | 'UNANCHORABLE') {
    super(`Fingerprint anchor error: ${code}`);
    this.name = 'FingerprintAnchorError';
  }
}

export function validateAnchorFiles(files: readonly ReviewFile[]): void {
  if (!Array.isArray(files) || files.length > 100)
    throw new FingerprintAnchorError('RESOURCE_LIMIT');
  const paths = new Set<string>();
  let total = 0;
  for (const file of files) {
    if (
      typeof file?.path !== 'string' ||
      !file.path ||
      typeof file.content !== 'string' ||
      paths.has(file.path)
    ) {
      throw new FingerprintAnchorError('INVALID_INPUT');
    }
    paths.add(file.path);
    const bytes = Buffer.byteLength(file.content, 'utf8') + Buffer.byteLength(file.path, 'utf8');
    total += bytes;
    if (bytes > 1024 * 1024 || total > 8 * 1024 * 1024)
      throw new FingerprintAnchorError('RESOURCE_LIMIT');
  }
}

let admitted = 0;
const MAX_ADMITTED = 4;
/** Bound admission, worker lifetime and heap; this is not an operating system sandbox. */
export async function extractAnchors(
  files: readonly ReviewFile[],
  specs: readonly AnchorSpec[],
  mock = false,
): Promise<readonly (SourceAnchor | null)[]> {
  validateAnchorFiles(files);
  if (!Array.isArray(specs) || specs.length > 10000)
    throw new FingerprintAnchorError('RESOURCE_LIMIT');
  if (
    specs.some(
      (spec) =>
        typeof spec.file !== 'string' ||
        typeof spec.rule !== 'string' ||
        spec.rule.length > 1024 ||
        (spec.discriminator !== undefined &&
          (typeof spec.discriminator !== 'string' || spec.discriminator.length > 1024)),
    )
  )
    throw new FingerprintAnchorError('INVALID_INPUT');
  if (admitted >= MAX_ADMITTED) throw new FingerprintAnchorError('RESOURCE_LIMIT');
  admitted++;
  try {
    return await new Promise((resolve, reject) => {
      const entry = import.meta.url.endsWith('.ts')
        ? './fingerprint-worker.ts'
        : './fingerprint-worker.js';
      let worker: Worker;
      try {
        worker = new Worker(new URL(entry, import.meta.url), {
          workerData: { files, specs, mock },
          execArgv: [],
          resourceLimits: { maxOldGenerationSizeMb: 128 },
        });
      } catch {
        reject(new FingerprintAnchorError('RESOURCE_LIMIT'));
        return;
      }
      let settled = false;
      const finish = (
        error?: FingerprintAnchorError,
        result?: readonly (SourceAnchor | null)[],
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.removeAllListeners();
        void worker.terminate().then(
          () => {
            if (error) reject(error);
            else resolve(result!);
          },
          () => reject(new FingerprintAnchorError('RESOURCE_LIMIT')),
        );
      };
      const timer = setTimeout(() => finish(new FingerprintAnchorError('RESOURCE_LIMIT')), 5000);
      worker.once('message', (message: { result?: (SourceAnchor | null)[]; error?: string }) => {
        if (!Array.isArray(message?.result) || message.result.length !== specs.length)
          finish(new FingerprintAnchorError('UNANCHORABLE'));
        else finish(undefined, message.result);
      });
      worker.once('error', () => finish(new FingerprintAnchorError('RESOURCE_LIMIT')));
      worker.once('exit', () => finish(new FingerprintAnchorError('RESOURCE_LIMIT')));
    });
  } finally {
    admitted--;
  }
}
