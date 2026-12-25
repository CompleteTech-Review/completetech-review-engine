import { createHash } from 'node:crypto';
import type { Reporter } from 'vitest/node';

const PREFIX = 'CTR_OWNED_FILE_MS_V1 ';
const MAX_LINE_BYTES = 4000;
const MAX_LOG_BYTES = 1024 * 1024;
const MAX_DURATION = 1_200_000;

// The same validation applies to data read from a log and to reporter output.
function encode(value: unknown): string | undefined {
  if (!Array.isArray(value) || !value.length) return;
  const ids = new Set<string>();
  for (const tuple of value) {
    if (!Array.isArray(tuple) || tuple.length !== 2) return;
    const [id, duration] = tuple as unknown[];
    if (typeof id !== 'string' || !/^[0-9a-f]{16}$/.test(id) || ids.has(id)) return;
    if (
      duration !== null &&
      (typeof duration !== 'number' ||
        !Number.isInteger(duration) ||
        duration < 0 ||
        duration > MAX_DURATION)
    )
      return;
    ids.add(id);
  }
  const line = PREFIX + JSON.stringify(value);
  return Buffer.byteLength(line) <= MAX_LINE_BYTES ? line : undefined;
}

export function parseTimingLine(output: string): string | undefined {
  if (Buffer.byteLength(output) > MAX_LOG_BYTES) return;
  let found: string | undefined;
  for (const line of output.split('\n')) {
    if (!line.includes(PREFIX.trimEnd())) continue;
    if (found !== undefined || !line.startsWith(PREFIX) || Buffer.byteLength(line) > MAX_LINE_BYTES)
      return;
    try {
      const canonical = encode(JSON.parse(line.slice(PREFIX.length)));
      if (!canonical || canonical !== line) return;
      found = canonical;
    } catch {
      return;
    }
  }
  return found;
}

export default class OwnedTimingReporter implements Reporter {
  onTestRunEnd: NonNullable<Reporter['onTestRunEnd']> = (modules, errors, reason) => {
    try {
      if (reason !== 'passed' || errors.length) return;
      const tuples: [string, number | null][] = [];
      for (const module of modules) {
        const id = module.relativeModuleId;
        if (!/^test\/[a-z0-9][a-z0-9.-]*\.test\.ts$/.test(id) || id.includes('..')) return;
        const state = module.state();
        if (state !== 'passed' && state !== 'skipped') return;
        let duration: number | null = null;
        if (state === 'passed') {
          const raw = module.diagnostic().duration;
          if (!Number.isFinite(raw) || raw < 0 || raw > MAX_DURATION) return;
          duration = Math.round(raw);
        }
        tuples.push([createHash('sha256').update(id).digest('hex').slice(0, 16), duration]);
      }
      const line = encode(tuples);
      if (line) process.stdout.write(`${line}\n`);
    } catch {
      // Timing is optional and must never change the test result.
    }
  };
}
