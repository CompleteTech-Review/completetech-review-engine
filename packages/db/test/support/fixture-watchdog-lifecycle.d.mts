import type { ChildProcess } from 'node:child_process';

export type WatchdogObservation = {
  initialization: 'fulfilled' | 'rejected' | 'timeout';
  serverExit?: 'fulfilled' | 'rejected' | 'timeout';
  completion?: 'fulfilled' | 'rejected' | 'timeout';
  complete: boolean;
};
export function createWatchdogLifecycle(options: {
  phase: (name: string) => void;
  failure: () => void;
  remove: (root: string) => Promise<void>;
  disconnect: () => void;
}): {
  readonly stopping: boolean;
  readonly failures: unknown[];
  setRoot(root: string): void;
  setOperation(child: ChildProcess | undefined): void;
  setServer(child: ChildProcess, exited: Promise<boolean>): void;
  finishInitialization(): void;
  stop(): Promise<WatchdogObservation>;
};
