export interface SupervisorLifecycleOptions {
  phase(label: string): void;
  failure(): void;
  endPool(): void | PromiseLike<void>;
  stopWatchdog(): void | PromiseLike<void>;
  disconnect(): void;
}
export function createSupervisorLifecycle(options: SupervisorLifecycleOptions): {
  readonly stopping: boolean;
  stop(): Promise<{ complete: boolean }>;
  finishInitialization(): void;
};
