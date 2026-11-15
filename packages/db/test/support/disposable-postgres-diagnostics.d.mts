export function validatedDiagnostics(value: unknown): Record<string, unknown>;
export function errorClass(error: unknown): { class: string; sqlstate: string };
export function startupDiagnostics(): {
  phase(value: unknown): void;
  trigger(value: unknown): void;
  readiness(error: unknown): void;
  postmaster(value: unknown): void;
  snapshot(): Record<string, unknown>;
};
