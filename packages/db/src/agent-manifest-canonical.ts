import { createHash } from 'node:crypto';

export const MANIFEST_DOMAIN = 'ctr-agent-manifest-v1-sha256-v1\n';
const MAX_BYTES = 1_048_576;
const MAX_NODES = 100_000;
const MAX_DEPTH = 32;

/** Canonicalizes a detached JSON-compatible data graph, without invoking getters. */
export function canonicalManifest(value: unknown): {
  snapshot: unknown;
  canonical: string;
  checksum: string;
} {
  let nodes = 0;
  let bytes = Buffer.byteLength(MANIFEST_DOMAIN);
  const pieces: string[] = [];
  const active = new Set<object>();
  const write = (piece: string) => {
    bytes += Buffer.byteLength(piece);
    if (bytes > MAX_BYTES) throw new Error('invalid data');
    pieces.push(piece);
  };
  const string = (s: string) => {
    if (
      s.length > MAX_BYTES ||
      s.includes(String.fromCharCode(0)) ||
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u.test(s)
    )
      throw new Error('invalid data');
    return JSON.stringify(s);
  };
  const walk = (v: unknown, depth: number): unknown => {
    if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new Error('invalid data');
    if (v === null) {
      write('null');
      return null;
    }
    if (typeof v === 'string') {
      write(string(v));
      return v;
    }
    if (typeof v === 'boolean') {
      write(v ? 'true' : 'false');
      return v;
    }
    if (typeof v === 'number') {
      if (!Number.isFinite(v) || Object.is(v, -0)) throw new Error('invalid data');
      write(JSON.stringify(v));
      return v;
    }
    if (typeof v !== 'object') throw new Error('invalid data');
    if (active.has(v)) throw new Error('invalid data');
    const proto = Object.getPrototypeOf(v);
    if (Array.isArray(v) ? proto !== Array.prototype : proto !== Object.prototype && proto !== null)
      throw new Error('invalid data');
    active.add(v);
    try {
      const keys = Reflect.ownKeys(v);
      if (keys.length > MAX_NODES || keys.some((k) => typeof k !== 'string'))
        throw new Error('invalid data');
      if (Array.isArray(v)) {
        const length = Object.getOwnPropertyDescriptor(v, 'length')?.value;
        if (!Number.isSafeInteger(length) || length > MAX_NODES || keys.length !== length + 1)
          throw new Error('invalid data');
        const result: unknown[] = [];
        write('[');
        for (let i = 0; i < length; i++) {
          if (i) write(',');
          const d = Object.getOwnPropertyDescriptor(v, String(i));
          if (!d || !('value' in d) || !d.enumerable) throw new Error('invalid data');
          result.push(walk(d.value, depth + 1));
        }
        write(']');
        return result;
      }
      const names = keys as string[];
      names.sort();
      const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      write('{');
      names.forEach((key, i) => {
        const d = Object.getOwnPropertyDescriptor(v, key);
        if (!d || !('value' in d) || !d.enumerable) throw new Error('invalid data');
        if (i) write(',');
        write(string(key));
        write(':');
        Object.defineProperty(result, key, {
          value: walk(d.value, depth + 1),
          enumerable: true,
          writable: true,
          configurable: true,
        });
      });
      write('}');
      return result;
    } finally {
      active.delete(v);
    }
  };
  const snapshot = walk(value, 0);
  const canonical = pieces.join('');
  return {
    snapshot,
    canonical,
    checksum: createHash('sha256')
      .update(MANIFEST_DOMAIN + canonical, 'utf8')
      .digest('hex'),
  };
}
