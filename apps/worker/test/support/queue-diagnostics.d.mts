export function queueDiagnostic(value: unknown): { kind: string; phase: string; category: string; code?: number; signal?: string } | undefined;
export function formatQueueDiagnostic(value: unknown): string | undefined;
