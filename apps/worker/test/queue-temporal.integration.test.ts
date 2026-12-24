import { fork } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  createQueueDiagnosticReceiver,
  formatQueueDiagnostic,
} from './support/queue-diagnostics.mjs';

const enabled = process.env['CTR_QUEUE_JOIN_TESTS'] === '1';

describe.skipIf(!enabled)('owned PostgreSQL, SQS and Temporal queue handoff', () => {
  it('executes the real queue/Temporal roundtrip and lease-retry paths with owned cleanup', async () => {
    if (!process.env['CTR_TEMPORAL_CLI'] || !process.env['CTR_QUEUE_JOIN_SQS_ENDPOINT'])
      throw new Error('Required queue integration configuration is missing');
    const script = fileURLToPath(new URL('./support/queue-temporal-owned.mjs', import.meta.url));
    const environment: NodeJS.ProcessEnv = { LANG: 'C.UTF-8' };
    for (const key of [
      'PATH',
      'TMPDIR',
      'CTR_TEST_PG_BINDIR',
      'CTR_QUEUE_JOIN_SQS_ENDPOINT',
      'CTR_TEMPORAL_CLI',
    ]) {
      if (process.env[key] !== undefined) environment[key] = process.env[key];
    }
    let leaseReady!: () => void;
    const checkpoint = new Promise<void>((resolve) => {
      leaseReady = resolve;
    });
    // Both fixtures share the same deadline. Even a late checkpoint leaves
    // 60 seconds for concurrent child cleanup before Vitest's 330 s timeout.
    const deadline = performance.now() + 240_000;
    const start = (mode: 'roundtrip' | 'lease-retry') => {
      if (performance.now() >= deadline) throw new Error('Owned queue handoff deadline exceeded');
      let stopChild: (message: string) => void = () => {};
      const result = new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
        const child = fork(script, [mode], {
          execPath: process.execPath,
          execArgv: ['--import', 'tsx'],
          env: environment,
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        });
        const stdout: Buffer[] = [];
        const stderr: Buffer[] = [];
        let stdoutBytes = 0;
        let stderrBytes = 0;
        let failure: string | undefined;
        const diagnostics = createQueueDiagnosticReceiver();
        child.on('message', (message) => {
          diagnostics.receive(message);
          if (
            mode === 'lease-retry' &&
            typeof message === 'object' &&
            message !== null &&
            'queueLeaseReady' in message &&
            message.queueLeaseReady === true
          )
            leaseReady();
        });
        let escalation: ReturnType<typeof setTimeout> | undefined;
        let closed = false;
        const stop = (message: string) => {
          if (failure || closed) return;
          failure = message;
          child.kill('SIGTERM');
          // The fixture owns IPC-disconnect cleanup and its Temporal server has
          // parent-death protection. Escalate only this exact forked owner if its
          // normal cleanup cannot complete; never scan or signal arbitrary PIDs.
          escalation = setTimeout(() => child.kill('SIGKILL'), 60_000);
        };
        stopChild = stop;
        const timer = setTimeout(
          () => stop('Owned queue handoff deadline exceeded'),
          Math.max(1, deadline - performance.now()),
        );
        child.stdout!.on('data', (chunk: Buffer) => {
          if (failure) return;
          const remaining = 128_000 - stdoutBytes;
          const admitted = Buffer.from(chunk.subarray(0, remaining));
          stdout.push(admitted);
          stdoutBytes += admitted.byteLength;
          if (chunk.byteLength > remaining) stop('Owned queue output limit exceeded');
        });
        child.stderr!.on('data', (chunk: Buffer) => {
          if (failure) return;
          const remaining = 128_000 - stderrBytes;
          const admitted = Buffer.from(chunk.subarray(0, remaining));
          stderr.push(admitted);
          stderrBytes += admitted.byteLength;
          if (chunk.byteLength > remaining) stop('Owned queue output limit exceeded');
        });
        child.once('error', () => stop('Owned queue integration launch failed'));
        child.once('close', (code, signal) => {
          closed = true;
          clearTimeout(timer);
          clearTimeout(escalation);
          if (failure) {
            const detail = diagnostics.formatted();
            reject(new Error(`${failure}${detail.length ? ` (${detail.join('; ')})` : ''}`));
          } else if (code !== 0 || signal) {
            const childDiagnostic = formatQueueDiagnostic({
              kind: 'wrapper',
              phase: 'wrapper',
              category: signal ? 'child-signal' : 'child-exit',
              ...(Number.isInteger(code) && code !== null && code >= 0 && code <= 255
                ? { code }
                : {}),
              ...(['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT', 'SIGSEGV', 'SIGHUP'].includes(
                signal ?? '',
              )
                ? { signal }
                : {}),
            });
            reject(
              new Error(
                `Owned queue integration failed (${[childDiagnostic, ...diagnostics.formatted()].filter(Boolean).join('; ')})`,
              ),
            );
          } else
            resolve({
              stdout: Buffer.concat(stdout).toString('utf8'),
              stderr: Buffer.concat(stderr).toString('utf8'),
            });
        });
      });
      return { result, stop: stopChild };
    };
    const lease = start('lease-retry');
    let roundtrip: ReturnType<typeof start> | undefined;
    try {
      // The owned lease child must reach its crash checkpoint before a second
      // fixture starts; this keeps the CPU-intensive setup sequential.
      await Promise.race([
        checkpoint,
        lease.result.then(() => {
          throw new Error('Owned lease checkpoint was not reached');
        }),
      ]);
      roundtrip = start('roundtrip');
      const outputs = await Promise.all([lease.result, roundtrip.result]);
      for (const output of outputs) {
        expect(output.stdout.trim().split('\n').at(-1)).toBe(
          'owned queue Temporal integration passed',
        );
        expect(output.stdout).not.toContain('queue-source-canary-');
        expect(output.stderr).not.toContain('queue-source-canary-');
        expect(output.stdout).not.toContain('ghs_');
        expect(output.stderr).not.toContain('ghs_');
      }
    } catch (error) {
      lease.stop('Owned sibling failed');
      roundtrip?.stop('Owned sibling failed');
      await Promise.allSettled([lease.result, ...(roundtrip ? [roundtrip.result] : [])]);
      throw error;
    }
  }, 330_000);
});
