import { createHash } from 'node:crypto';
import { Worker } from 'node:worker_threads';

export type SymbolKind = 'function' | 'class' | 'interface' | 'type' | 'enum' | 'variable';
export interface SymbolFileInput {
  readonly tenantId: string;
  readonly runId: string;
  readonly snapshotId: string;
  readonly headSha: string;
  readonly captureContentHash: string;
  readonly path: string;
  readonly content: string;
}
export interface SymbolFileItem {
  readonly id: string;
  readonly file: string;
  readonly kind: SymbolKind;
  readonly label: string;
  readonly startLine: number;
  readonly endLine: number;
}
export interface SymbolFileObservation {
  readonly formatVersion: 1;
  readonly scope: 'supplied-head-file';
  readonly binding: Readonly<Omit<SymbolFileInput, 'content'>>;
  readonly parser: 'typescript-5.9.3';
  readonly sourceDigest: string;
  readonly symbols: readonly Readonly<SymbolFileItem>[];
}
type Reason = 'invalid_input' | 'unsupported' | 'resource_limit' | 'unavailable';
export class SymbolFileError extends Error {
  constructor(readonly reason: Reason) {
    super(`Symbol file ${reason}`);
    this.name = 'SymbolFileError';
  }
}
const keys = [
  'tenantId',
  'runId',
  'snapshotId',
  'headSha',
  'captureContentHash',
  'path',
  'content',
] as const;
const kinds = new Set(['function', 'class', 'interface', 'type', 'enum', 'variable']);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
let admitted = 0;
// Retain handles after rejected termination: the slot is deliberately never reused.
const quarantined = new Set<Worker>();
function error(reason: Reason): never {
  throw new SymbolFileError(reason);
}
function validUnicode(value: string): boolean {
  return !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value);
}
function input(value: unknown): SymbolFileInput {
  const out: Record<string, string> = Object.create(null) as Record<string, string>;
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return error('invalid_input');
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return error('invalid_input');
    const actual = Reflect.ownKeys(value);
    if (
      actual.length !== keys.length ||
      actual.some((k) => typeof k !== 'string' || !keys.includes(k as (typeof keys)[number]))
    )
      return error('invalid_input');
    for (const key of keys) {
      const d = Object.getOwnPropertyDescriptor(value, key);
      if (!d || !('value' in d) || !d.enumerable || typeof d.value !== 'string')
        return error('invalid_input');
      out[key] = d.value;
    }
  } catch {
    return error('invalid_input');
  }
  for (const k of ['tenantId', 'runId', 'snapshotId'])
    if (out[k]!.length !== 36) return error('invalid_input');
  if (out.headSha!.length !== 40 || out.captureContentHash!.length !== 64)
    return error('invalid_input');
  if (out.path!.length > 4096 || out.content!.length > 524288) return error('resource_limit');
  if (keys.some((k) => !validUnicode(out[k]!))) return error('invalid_input');
  if (
    !uuid.test(out.tenantId!) ||
    !uuid.test(out.runId!) ||
    !uuid.test(out.snapshotId!) ||
    !/^[a-f0-9]{40}$/.test(out.headSha!) ||
    !/^[a-f0-9]{64}$/.test(out.captureContentHash!)
  )
    return error('invalid_input');
  const path = out.path!;
  if (
    !path ||
    /[\p{Cc}\\]/u.test(path) ||
    path.startsWith('/') ||
    path.split('/').some((part) => !part || part === '.' || part === '..')
  )
    return error('invalid_input');
  if (
    Buffer.byteLength(path) > 4096 ||
    Buffer.byteLength(out.content!) > 524288 ||
    keys.filter((k) => k !== 'content').reduce((sum, k) => sum + Buffer.byteLength(out[k]!), 0) >
      8192
  )
    return error('resource_limit');
  if (!/\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/i.test(path)) return error('unsupported');
  return {
    tenantId: out.tenantId!,
    runId: out.runId!,
    snapshotId: out.snapshotId!,
    headSha: out.headSha!,
    captureContentHash: out.captureContentHash!,
    path,
    content: out.content!,
  };
}
function lineStarts(content: string): number[] {
  const starts = [0];
  for (let i = 0; i < content.length; i++) {
    const c = content.charCodeAt(i);
    if (c === 13) {
      if (content.charCodeAt(i + 1) === 10) i++;
      starts.push(i + 1);
    } else if (c === 10 || c === 0x2028 || c === 0x2029) starts.push(i + 1);
  }
  return starts;
}
function lineAt(starts: number[], offset: number): number {
  let lo = 0,
    hi = starts.length;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid]! <= offset) lo = mid;
    else hi = mid;
  }
  return lo + 1;
}

function shape(value: unknown, names: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === names.length &&
    names.every((k) => Object.hasOwn(value, k))
  );
}
function jsonStringBytes(text: string): number {
  let bytes = 2;
  for (const c of text) {
    const n = c.codePointAt(0)!;
    bytes +=
      n === 34 || n === 92
        ? 2
        : n < 32
          ? n === 8 || n === 9 || n === 10 || n === 12 || n === 13
            ? 2
            : 6
          : Buffer.byteLength(c);
  }
  return bytes;
}
function digest(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}
function response(value: unknown, data: SymbolFileInput): SymbolFileObservation {
  if (!shape(value, ['items']) || !Array.isArray(value.items) || value.items.length > 1000)
    return error('unavailable');
  const { tenantId, runId, snapshotId, headSha, captureContentHash, path, content } = data;
  const binding = Object.freeze({ tenantId, runId, snapshotId, headSha, captureContentHash, path });
  const sourceDigest = digest(content);
  const starts = lineStarts(content);
  const symbols: SymbolFileItem[] = [];
  const labels = new Set<string>(),
    ids = new Set<string>();
  // Reserve conservatively before serializing each bounded tuple and item.
  let budget = Buffer.byteLength(
    JSON.stringify({
      formatVersion: 1,
      scope: 'supplied-head-file',
      binding,
      parser: 'typescript-5.9.3',
      sourceDigest,
      symbols: [],
    }),
  );
  for (const raw of value.items) {
    if (
      !shape(raw, ['kind', 'label', 'start', 'end', 'startLine', 'endLine']) ||
      typeof raw.kind !== 'string' ||
      !kinds.has(raw.kind) ||
      typeof raw.label !== 'string' ||
      !raw.label ||
      raw.label.length > 1024 ||
      !validUnicode(raw.label) ||
      Buffer.byteLength(raw.label) > 1024 ||
      !Number.isSafeInteger(raw.start) ||
      !Number.isSafeInteger(raw.end) ||
      !Number.isSafeInteger(raw.startLine) ||
      !Number.isSafeInteger(raw.endLine)
    )
      return error('unavailable');
    const start = raw.start as number,
      end = raw.end as number;
    if (
      start < 0 ||
      start >= end ||
      end > content.length ||
      raw.startLine !== lineAt(starts, start) ||
      raw.endLine !== lineAt(starts, end - 1) ||
      labels.has(raw.label)
    )
      return error('unavailable');
    labels.add(raw.label);
    // Exact item size is counted before encoding, including fixed keys, ID and comma.
    const itemBytes =
      (symbols.length ? 1 : 0) +
      Buffer.byteLength('{"id":"') +
      64 +
      Buffer.byteLength('","file":') +
      jsonStringBytes(path) +
      Buffer.byteLength(',"kind":') +
      jsonStringBytes(raw.kind) +
      Buffer.byteLength(',"label":') +
      jsonStringBytes(raw.label) +
      Buffer.byteLength(',"startLine":') +
      String(raw.startLine).length +
      Buffer.byteLength(',"endLine":') +
      String(raw.endLine).length +
      1;
    if (budget + itemBytes > 1048576) return error('resource_limit');
    const id = digest(
      'ctr-symbol-file-item-v1\n' + JSON.stringify([path, raw.kind, raw.label, start, end]),
    );
    if (ids.has(id)) return error('unsupported');
    ids.add(id);
    const item = Object.freeze({
      id,
      file: path,
      kind: raw.kind as SymbolKind,
      label: raw.label,
      startLine: raw.startLine as number,
      endLine: raw.endLine as number,
    });
    budget += itemBytes;
    symbols.push(item);
  }
  symbols.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return Object.freeze({
    formatVersion: 1 as const,
    scope: 'supplied-head-file' as const,
    binding,
    parser: 'typescript-5.9.3' as const,
    sourceDigest,
    symbols: Object.freeze(symbols),
  });
}
export async function observeSymbolFile(
  value: unknown,
  signal?: AbortSignal,
): Promise<Readonly<SymbolFileObservation>> {
  signal?.throwIfAborted();
  const data = input(value);
  if (admitted >= 4) return error('resource_limit');
  admitted++;
  let worker: Worker;
  try {
    worker = new Worker(
      new URL(
        import.meta.url.endsWith('.ts') ? './symbol-file-worker.ts' : './symbol-file-worker.js',
        import.meta.url,
      ),
      {
        workerData: { path: data.path, content: data.content },
        execArgv: [],
        resourceLimits: { maxOldGenerationSizeMb: 128 },
      },
    );
  } catch {
    admitted--;
    return error('unavailable');
  }
  return await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (reason?: Reason, result?: SymbolFileObservation, aborted = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      const failed = () => {
        quarantined.add(worker);
        reject(new SymbolFileError('unavailable'));
      };
      try {
        void worker.terminate().then(() => {
          admitted--;
          if (aborted) reject(signal!.reason);
          else if (reason) reject(new SymbolFileError(reason));
          else resolve(result!);
        }, failed);
      } catch {
        failed();
      }
    };
    const onAbort = () => finish(undefined, undefined, true);
    const timer = setTimeout(() => finish('unavailable'), 5000);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    worker.on('error', () => finish('unavailable'));
    worker.on('exit', () => finish('unavailable'));
    worker.on('message', (message: unknown) => {
      try {
        if (
          shape(message, ['reason']) &&
          (message.reason === 'unsupported' || message.reason === 'resource_limit')
        ) {
          finish(message.reason);
          return;
        }
        finish(undefined, response(message, data));
      } catch (e) {
        finish(e instanceof SymbolFileError ? e.reason : 'unavailable');
      }
    });
  });
}
