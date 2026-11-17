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
      file.path.length > 65536 ||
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
        !spec ||
        typeof spec.file !== 'string' ||
        !spec.file ||
        spec.file.length > 65536 ||
        typeof spec.rule !== 'string' ||
        !spec.rule ||
        spec.rule.length > 1024 ||
        (spec.line !== undefined && (!Number.isSafeInteger(spec.line) || spec.line < 1)) ||
        (spec.column !== undefined && (!Number.isSafeInteger(spec.column) || spec.column < 1)) ||
        (spec.discriminator !== undefined &&
          (typeof spec.discriminator !== 'string' || spec.discriminator.length > 1024)),
    )
  )
    throw new FingerprintAnchorError('INVALID_INPUT');
  const lineCounts = new Map(
    files.map((file) => [file.path, 1 + (file.content.match(/\n/g)?.length ?? 0)]),
  );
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
          workerData: {
            files: files.map(({ path, content }) => ({ path, content })),
            specs: specs.map(({ file, rule, line, column, discriminator }) => ({
              file,
              rule,
              line,
              column,
              discriminator,
            })),
            mock,
          },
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
        // Keep the error listener installed until termination has completed.
        worker.on('error', () => {});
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
        if (message?.error === 'RESOURCE_LIMIT')
          finish(new FingerprintAnchorError('RESOURCE_LIMIT'));
        else if (
          !Array.isArray(message?.result) ||
          message.result.length !== specs.length ||
          Array.from(message.result).some((item, index) =>
            item === null
              ? !mock
              : !item ||
                typeof item !== 'object' ||
                !Number.isSafeInteger(item.line) ||
                item.line < 1 ||
                item.line > (lineCounts.get(specs[index]?.file ?? '') ?? 0) ||
                typeof item.anchor !== 'string' ||
                !item.anchor ||
                item.anchor.length > 65536 ||
                typeof item.discriminator !== 'string' ||
                !item.discriminator ||
                item.discriminator.length > 65536,
          )
        )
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

/** One bounded observer shares admission and termination responsibility with anchor extraction. */
export async function observeReconciliationTarget(
  path: string,
  prior: string,
  current: string,
  target: string,
): Promise<readonly [number | null, number | null]> {
  if (
    Buffer.byteLength(path) * 2 + Buffer.byteLength(prior) + Buffer.byteLength(current) >
    1024 * 1024
  )
    throw new FingerprintAnchorError('RESOURCE_LIMIT');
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
          workerData: {
            files: [
              { path: `prior/${path}`, content: prior },
              { path: `current/${path}`, content: current },
            ],
            specs: [],
            mock: false,
            observer: { path, target },
          },
          execArgv: [],
          resourceLimits: { maxOldGenerationSizeMb: 128 },
        });
      } catch {
        reject(new FingerprintAnchorError('RESOURCE_LIMIT'));
        return;
      }
      let settled = false;
      const finish = (
        value?: readonly [number | null, number | null],
        code: 'UNANCHORABLE' | 'RESOURCE_LIMIT' = 'UNANCHORABLE',
      ) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        worker.on('error', () => {});
        void worker.terminate().then(
          () => (value ? resolve(value) : reject(new FingerprintAnchorError(code))),
          () => reject(new FingerprintAnchorError('RESOURCE_LIMIT')),
        );
      };
      const timer = setTimeout(() => finish(undefined, 'RESOURCE_LIMIT'), 5000);
      worker.once('message', (message: { result?: unknown; error?: string }) => {
        if (message?.error === 'RESOURCE_LIMIT') {
          finish(undefined, 'RESOURCE_LIMIT');
          return;
        }
        const result = message?.result;
        if (
          !Array.isArray(result) ||
          result.length !== 2 ||
          result.some((n) => n !== null && (!Number.isSafeInteger(n) || n < 1))
        )
          finish();
        else finish([result[0] as number | null, result[1] as number | null]);
      });
      worker.once('error', () => finish());
      worker.once('exit', () => finish());
    });
  } finally {
    admitted--;
  }
}
