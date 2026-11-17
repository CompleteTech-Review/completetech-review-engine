export type QueueDiagnostic = {
  kind: string;
  phase: string;
  category: string;
  code?: number;
  signal?: string;
};
export function queueDiagnostic(value: unknown): QueueDiagnostic | undefined;
export function formatQueueDiagnostic(value: unknown): string | undefined;
export function createQueueDiagnosticReceiver(): {
  receive(value: unknown): void;
  formatted(): string[];
};
export function sendQueueDiagnostic(
  send: (message: unknown, callback: () => void) => unknown,
  diagnostic: QueueDiagnostic,
): void;
