import type { PoolConfig } from 'pg';
export function data(object: unknown, key: string): unknown;
export function fixedError(error: unknown): string;
export function safeSend(channel: unknown, message: unknown): void;
export function validatedDiagnostics(value: unknown): Record<string, unknown>;
export function errorClass(error: unknown): { class: string; sqlstate: string };
export function startupDiagnostics(): {
  phase(value: unknown): void;
  trigger(value: unknown): void;
  readiness(error: unknown): void;
  postmaster(value: unknown): void;
  snapshot(): Record<string, unknown>;
};
export function watchdogMessage(
  message: unknown,
  diagnostics: ReturnType<typeof startupDiagnostics>,
): { kind: string };
export function supervisorMessage(message: unknown):
  | {
      kind: 'startup';
      admin: PoolConfig;
      worker: PoolConfig;
      schema: string;
      supervisorPid: number;
      watchdogPid: number;
      serverPid: number;
    }
  | { kind: 'error'; error: string; diagnostics: Record<string, unknown> }
  | { kind: 'invalid' };
