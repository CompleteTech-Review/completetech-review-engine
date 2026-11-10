import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import ts from 'typescript';
import { expect, it } from 'vitest';

it('rejects equal-sized overlapping candidates at a column', async () => {
  // Inject a duplicate after normal AST candidate selection to exercise the defensive tie guard.
  // Equal spans cannot be relied on to arise from the current supported TypeScript node kinds.
  const source = readFileSync(new URL('../src/fingerprint-worker.ts', import.meta.url), 'utf8');
  const marker = '        if (\n          candidates.length > 1 &&';
  expect(source.split(marker)).toHaveLength(2);
  const instrumented = source.replace(
    marker,
    '        candidates.push(candidates[0]!);\n' + marker,
  );
  const javascript = ts.transpileModule(instrumented, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const directory = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), '../.tie-test-'));
  try {
    const entry = join(directory, 'worker.mjs');
    writeFileSync(entry, javascript);
    const worker = new Worker(entry, {
      workerData: {
        files: [{ path: 'a.js', content: 'eval(1);' }],
        specs: [{ file: 'a.js', rule: 'security/no-eval', line: 1, column: 1 }],
        mock: false,
      },
    });
    try {
      const message = await new Promise<unknown>((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
        worker.once('exit', (code) => {
          if (code !== 0) reject(new Error('worker exit'));
        });
      });
      expect(message).toEqual({ error: 'UNANCHORABLE' });
    } finally {
      await worker.terminate();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 20000);

it('fails closed when the loaded parser does not match the declared version', async () => {
  expect(ts.version).toBe('5.9.3');
  const source = readFileSync(new URL('../src/fingerprint-worker.ts', import.meta.url), 'utf8');
  const marker = "ts.version !== '5.9.3'";
  expect(source.split(marker)).toHaveLength(2);
  const javascript = ts.transpileModule(source.replace(marker, "ts.version !== '0.0.0'"), {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const directory = mkdtempSync(join(dirname(fileURLToPath(import.meta.url)), '../.version-test-'));
  try {
    const entry = join(directory, 'worker.mjs');
    writeFileSync(entry, javascript);
    const worker = new Worker(entry, { workerData: { files: [], specs: [], mock: false } });
    try {
      const message = await new Promise<unknown>((resolve, reject) => {
        worker.once('message', resolve);
        worker.once('error', reject);
      });
      expect(message).toEqual({ error: 'UNANCHORABLE' });
    } finally {
      await worker.terminate();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 20000);
