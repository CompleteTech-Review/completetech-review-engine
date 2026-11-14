import { freemem, loadavg, totalmem } from 'node:os';

// Keep the active phase visible when Vitest times out while an operation is pending.
// Report only fixed phase names and aggregate resource data, never SQL or connection details.
export function inverseDiagnostics(onTestFailed: (callback: () => void) => void) {
  const started = performance.now();
  let active = 'fixture startup';
  let phaseStarted = started;
  let failedPhase: string | undefined;
  const completed: { phase: string; ms: number }[] = [];
  const setPhase = (phase: string) => {
    const now = performance.now();
    completed.push({ phase: active, ms: Math.round(now - phaseStarted) });
    active = phase;
    phaseStarted = now;
  };
  onTestFailed(() => {
    const now = performance.now();
    console.error('Inverse fixture diagnostics:', {
      elapsedMs: Math.round(now - started),
      activePhase: active,
      failedPhase,
      activeMs: Math.round(now - phaseStarted),
      completed,
      processMemory: process.memoryUsage(),
      processCpu: process.cpuUsage(),
      loadAverage: loadavg(),
      systemMemory: { free: freemem(), total: totalmem() },
    });
  });
  return {
    setPhase,
    async callback<T>(action: () => Promise<T>): Promise<T> {
      try {
        return await action();
      } catch (error) {
        failedPhase = active;
        throw error;
      } finally {
        setPhase('fixture cleanup');
      }
    },
    async run<T>(phase: string, action: () => Promise<T>): Promise<T> {
      setPhase(phase);
      const result = await action();
      setPhase('between operations');
      return result;
    },
  };
}
