type Phase = { phase: string; elapsedMs: number };
type Marker =
  'callback-complete' | 'cleanup-start' | 'close-start' | 'close-settled' | 'cleanup-settled';

// Only fixed labels and timings are reported. The snapshot comes from the fixture's
// allowlisted phase collector; no SQL, stderr, connection details, or errors are logged.
export function inverseCleanupDiagnostics(
  onTestFailed: (callback: () => void) => void,
  now: () => number = () => performance.now(),
  emit: (report: unknown) => void = (report) =>
    console.error('Inverse cleanup diagnostics:', report),
) {
  const started = now();
  const markers: { phase: Marker; elapsedMs: number }[] = [];
  let phases: () => Phase[] = () => [];
  let failed = false;
  const report = (event: 'test-failed' | 'cleanup-settled') =>
    emit({
      event,
      elapsedMs: Math.round(now() - started),
      markers: [...markers],
      phases: phases(),
    });
  onTestFailed(() => {
    failed = true;
    report('test-failed');
  });
  return {
    observe(snapshot: () => Phase[]) {
      phases = snapshot;
    },
    mark(phase: Marker) {
      markers.push({ phase, elapsedMs: Math.round(now() - started) });
      if (phase === 'cleanup-settled' && failed) report('cleanup-settled');
    },
    async close<T>(action: () => Promise<T>): Promise<T> {
      this.mark('close-start');
      try {
        return await action();
      } finally {
        this.mark('close-settled');
      }
    },
  };
}
export type InverseCleanupDiagnostics = ReturnType<typeof inverseCleanupDiagnostics>;
