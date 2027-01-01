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

function readBoundedLength(value: unknown, max: number): number {
  let isArray: boolean;
  try {
    isArray = Array.isArray(value);
  } catch {
    throw new FingerprintAnchorError('INVALID_INPUT');
  }
  if (!isArray) throw new FingerprintAnchorError('RESOURCE_LIMIT');
  let length: unknown;
  try {
    length = (value as { length: unknown }).length;
  } catch {
    throw new FingerprintAnchorError('INVALID_INPUT');
  }
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0)
    throw new FingerprintAnchorError('INVALID_INPUT');
  if (length > max) throw new FingerprintAnchorError('RESOURCE_LIMIT');
  return length;
}

function captureAnchorFiles(files: readonly ReviewFile[]): { path: string; content: string }[] {
  const length = readBoundedLength(files, 100);
  const paths = new Set<string>();
  const captured: { path: string; content: string }[] = [];
  let total = 0;
  for (let i = 0; i < length; i++) {
    let path: unknown;
    let content: unknown;
    try {
      if (!Object.hasOwn(files, i)) throw new FingerprintAnchorError('INVALID_INPUT');
      const file = files[i];
      if (!file || typeof file !== 'object') throw new FingerprintAnchorError('INVALID_INPUT');
      path = file.path;
      content = file.content;
    } catch (error) {
      if (error instanceof FingerprintAnchorError) throw error;
      throw new FingerprintAnchorError('INVALID_INPUT');
    }
    if (
      typeof path !== 'string' ||
      !path ||
      path.length > 65536 ||
      typeof content !== 'string' ||
      paths.has(path)
    ) {
      throw new FingerprintAnchorError('INVALID_INPUT');
    }
    paths.add(path);
    const bytes = Buffer.byteLength(content, 'utf8') + Buffer.byteLength(path, 'utf8');
    total += bytes;
    if (bytes > 1024 * 1024 || total > 8 * 1024 * 1024)
      throw new FingerprintAnchorError('RESOURCE_LIMIT');
    captured.push({ path, content });
  }
  return captured;
}

function captureAnchorSpecs(specs: readonly AnchorSpec[]): AnchorSpec[] {
  const length = readBoundedLength(specs, 10000);
  const captured: AnchorSpec[] = [];
  for (let i = 0; i < length; i++) {
    let file: unknown;
    let rule: unknown;
    let line: unknown;
    let column: unknown;
    let discriminator: unknown;
    try {
      if (!Object.hasOwn(specs, i)) throw new FingerprintAnchorError('INVALID_INPUT');
      const spec = specs[i];
      if (!spec || typeof spec !== 'object') throw new FingerprintAnchorError('INVALID_INPUT');
      file = spec.file;
      rule = spec.rule;
      line = spec.line;
      column = spec.column;
      discriminator = spec.discriminator;
    } catch (error) {
      if (error instanceof FingerprintAnchorError) throw error;
      throw new FingerprintAnchorError('INVALID_INPUT');
    }
    if (
      typeof file !== 'string' ||
      !file ||
      file.length > 65536 ||
      typeof rule !== 'string' ||
      !rule ||
      rule.length > 1024 ||
      (line !== undefined &&
        (typeof line !== 'number' || !Number.isSafeInteger(line) || line < 1)) ||
      (column !== undefined &&
        (typeof column !== 'number' || !Number.isSafeInteger(column) || column < 1)) ||
      (discriminator !== undefined &&
        (typeof discriminator !== 'string' || discriminator.length > 1024))
    ) {
      throw new FingerprintAnchorError('INVALID_INPUT');
    }
    captured.push({ file, rule, line, column, discriminator });
  }
  return captured;
}

export function validateAnchorFiles(files: readonly ReviewFile[]): void {
  captureAnchorFiles(files);
}

let admitted = 0;
const MAX_ADMITTED = 4;
/** Bound admission, worker lifetime and heap; this is not an operating system sandbox. */
export async function extractAnchors(
  files: readonly ReviewFile[],
  specs: readonly AnchorSpec[],
  mock = false,
): Promise<readonly (SourceAnchor | null)[]> {
  const capturedFiles = captureAnchorFiles(files);
  const capturedSpecs = captureAnchorSpecs(specs);
  const lineCounts = new Map(
    capturedFiles.map((file) => [file.path, 1 + (file.content.match(/\n/g)?.length ?? 0)]),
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
            files: capturedFiles,
            specs: capturedSpecs,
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
          message.result.length !== capturedSpecs.length ||
          Array.from(message.result).some((item, index) =>
            item === null
              ? !mock
              : !item ||
                typeof item !== 'object' ||
                !Number.isSafeInteger(item.line) ||
                item.line < 1 ||
                item.line > (lineCounts.get(capturedSpecs[index]?.file ?? '') ?? 0) ||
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
