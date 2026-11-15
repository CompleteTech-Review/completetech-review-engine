import { describe, expect, it } from 'vitest';
import { errorClass, startupDiagnostics, validatedDiagnostics } from './support/disposable-postgres-diagnostics.mjs';

describe('disposable PostgreSQL startup diagnostics', () => {
  it('keeps only the first trigger, readiness failure and postmaster event', () => {
    const records = startupDiagnostics();
    records.phase('readiness');
    records.trigger('pool-error');
    records.trigger('watchdog-exit');
    records.readiness({ code: 'ECONNREFUSED', message: 'secret' });
    records.readiness({ code: '57P03' });
    records.postmaster({ event: 'exit', code: 0, signal: null, payload: 'secret' });
    records.postmaster({ event: 'exit', code: 1, signal: 'SIGTERM' });
    expect(records.snapshot()).toEqual({ phase: 'readiness', trigger: 'pool-error', readiness: { class: 'ECONNREFUSED', sqlstate: 'unknown' }, postmaster: { event: 'exit', code: 0, signal: null } });
  });
  it('ignores accessors, unknown values and extra payloads', () => {
    const poison = { get code() { throw new Error('must not read'); } };
    expect(errorClass(poison)).toEqual({ class: 'unknown', sqlstate: 'unknown' });
    expect(validatedDiagnostics({ phase: 'secret', trigger: 'secret', postmaster: { event: 'exit', code: -1, signal: 'secret', secret: 'secret' }, extra: 'secret' })).toEqual({ postmaster: { event: 'exit', code: null, signal: null } });
    expect(validatedDiagnostics({ get phase() { throw new Error('must not read'); } })).toEqual({});
  });
  it('recognizes a fixed SQLSTATE without copying arbitrary codes', () => {
    expect(errorClass({ code: '57P03' })).toEqual({ class: 'unknown', sqlstate: '57P03' });
    expect(errorClass({ code: 'password' })).toEqual({ class: 'unknown', sqlstate: 'unknown' });
  });
});
