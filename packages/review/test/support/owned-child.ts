import { spawn, type SpawnOptions, type ChildProcess } from 'node:child_process';
import { onTestFinished } from 'vitest';

/** Own one child for the lifetime of the current test, including Vitest timeouts. */
export function ownedChild(
  command: string,
  args: string[],
  options: SpawnOptions,
): {
  child: ChildProcess;
  closed: Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>;
} {
  const child = spawn(command, args, options);
  let error: Error | undefined;
  child.on('error', (cause) => {
    error = cause;
  });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null; error?: Error }>(
    (resolve) => {
      child.once('close', (code, signal) => resolve({ code, signal, ...(error ? { error } : {}) }));
    },
  );
  let didClose = false;
  void closed.then(() => {
    didClose = true;
  });
  onTestFinished(async () => {
    if (!didClose && child.pid !== undefined) child.kill('SIGKILL');
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        closed,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('Owned child did not close within 3 seconds')),
            3000,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }, 4000);
  return { child, closed };
}
