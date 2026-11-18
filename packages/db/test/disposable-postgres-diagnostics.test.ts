import { constants } from 'node:os';
import { describe, expect, it } from 'vitest';
import {
  errorClass,
  fixedError,
  safeSend,
  startupDiagnostics,
  storageDiagnosis,
  supervisorMessage,
  validatedDiagnostics,
  watchdogMessage,
} from './support/disposable-postgres-diagnostics.mjs';

describe('disposable PostgreSQL startup diagnostics', () => {
  it('keeps first recognized trigger and first readiness and spawn/exit records', () => {
    const records = startupDiagnostics();
    records.phase('readiness');
    records.trigger('pool-error');
    records.trigger('watchdog-exit');
    records.readiness({ code: 'ECONNREFUSED', message: 'secret' });
    records.readiness({ code: '57P03' });
    records.postmaster({ event: 'spawn' });
    records.postmaster({ event: 'spawn-error' });
    records.postmaster({ event: 'exit', code: 0, signal: null, payload: 'secret' });
    records.postmaster({ event: 'exit', code: 1, signal: 'SIGTERM' });
    expect(records.snapshot()).toEqual({
      phase: 'readiness',
      trigger: 'pool-error',
      readiness: { class: 'ECONNREFUSED', sqlstate: 'unknown' },
      spawn: 'spawn',
      exit: { code: 0, signal: null },
      reason: 'unavailable',
    });
  });
  it('never reads accessors, propagates secrets, or trusts proxy traps', () => {
    const poison = {
      get code() {
        throw new Error('must not read');
      },
    };
    const proxy = new Proxy(
      {},
      {
        getOwnPropertyDescriptor() {
          throw new Error('secret');
        },
      },
    );
    expect(errorClass(poison)).toEqual({ class: 'unknown', sqlstate: 'unknown' });
    expect(fixedError(proxy)).toBe('disposable PostgreSQL startup failed');
    expect(supervisorMessage(proxy)).toEqual({ kind: 'invalid' });
    expect(
      validatedDiagnostics({
        phase: 'secret',
        trigger: 'secret',
        exit: { code: -1, signal: 'secret', secret: 'secret' },
        extra: 'secret',
      }),
    ).toEqual({ spawn: 'unavailable', exit: { code: null, signal: null }, reason: 'unavailable' });
    expect(errorClass({ code: '57P03' })).toEqual({ class: 'unknown', sqlstate: '57P03' });
    expect(errorClass({ code: 'password' })).toEqual({ class: 'unknown', sqlstate: 'unknown' });
  });
  it('dispatches early telemetry separately from settings and records unavailable exit', () => {
    const records = startupDiagnostics();
    expect(watchdogMessage({ type: 'telemetry', event: 'spawn' }, records)).toEqual({
      kind: 'telemetry',
    });
    expect(
      watchdogMessage({ type: 'startup', host: '/socket', serverPid: 7 }, records),
    ).toMatchObject({ kind: 'startup', serverPid: 7 });
    expect(
      watchdogMessage(
        {
          type: 'startup',
          get host() {
            throw new Error('secret');
          },
        },
        records,
      ),
    ).toEqual({ kind: 'invalid' });
    expect(records.snapshot()).toMatchObject({
      spawn: 'spawn',
      exit: 'unavailable',
      reason: 'unavailable',
    });
    expect(
      supervisorMessage({ type: 'error', error: 'secret', diagnostics: { extra: 'secret' } }),
    ).toEqual({
      kind: 'error',
      error: 'disposable PostgreSQL startup failed',
      diagnostics: { spawn: 'unavailable', exit: 'unavailable', reason: 'unavailable' },
    });
    expect(
      supervisorMessage({ type: 'error', error: 'disposable PostgreSQL exited during startup' }),
    ).toMatchObject({ kind: 'error', error: 'disposable PostgreSQL exited during startup' });
  });
  it('recognizes libuv storage errnos without depending on error text', () => {
    expect(storageDiagnosis({ errno: -constants.errno.EDQUOT })).toBe('user-quota-exhausted');
    expect(storageDiagnosis({ errno: -constants.errno.ENOSPC })).toBe('filesystem-space-exhausted');
  });

  it('validates storage diagnoses at both startup protocol boundaries', () => {
    const records = startupDiagnostics();
    const storage = 'user-quota-exhausted';
    expect(watchdogMessage({ type: 'error', storage }, records)).toEqual({
      kind: 'error',
      storage,
    });
    expect(supervisorMessage({ type: 'error', storage })).toHaveProperty('storage', storage);
    expect(watchdogMessage({ type: 'error', storage: '/synthetic/path' }, records)).toEqual({
      kind: 'error',
    });
    expect(supervisorMessage({ type: 'error', storage: '/synthetic/path' })).not.toHaveProperty(
      'storage',
    );
  });
  it('does not let disconnected, throwing, async-error or backpressured sends interrupt the caller', async () => {
    let sends = 0;
    let deliverError: (() => void) | undefined;
    safeSend(
      {
        connected: false,
        send() {
          throw new Error('should not send');
        },
      },
      {},
    );
    safeSend(
      {
        connected: true,
        send() {
          throw new Error('broken');
        },
      },
      {},
    );
    safeSend(
      {
        connected: true,
        send(_message: unknown, callback: (error: Error) => void) {
          sends++;
          deliverError = () => callback(new Error('broken'));
          return false;
        },
      },
      {},
    );
    expect(sends).toBe(1);
    await new Promise<void>((resolve, reject) => {
      setImmediate(() => {
        try {
          deliverError?.();
          resolve();
        } catch (error) {
          reject(error);
        }
      });
    });
  });
});
