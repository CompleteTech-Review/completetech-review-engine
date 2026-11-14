type CleanupPhase = 'tenant pool close' | 'metadata pool close' | 'fixture close';
type PhaseState = {
  phase: CleanupPhase | 'supervisor exit';
  state: 'pending' | 'passed' | 'failed';
  started: number;
  elapsedMs?: number;
};

/** Fixed phase names and durations only: never emit connection data or errors. */
export function webhookCleanupDiagnostics(
  emit: (snapshot: unknown) => void = (snapshot) =>
    console.error('Webhook cleanup diagnostics:', JSON.stringify(snapshot)),
  now: () => number = () => performance.now(),
) {
  const phases: PhaseState[] = [];
  const begin = (phase: PhaseState['phase']) => {
    const entry: PhaseState = { phase, state: 'pending', started: now() };
    phases.push(entry);
    return entry;
  };
  const finish = (entry: PhaseState, state: 'passed' | 'failed') => {
    entry.state = state;
    entry.elapsedMs = Math.round(now() - entry.started);
  };
  return {
    async run(phase: CleanupPhase, action: () => Promise<void> | undefined): Promise<void> {
      const entry = begin(phase);
      try {
        await action();
        finish(entry, 'passed');
      } catch (error) {
        finish(entry, 'failed');
        throw error;
      }
    },
    observeSupervisor(exited: Promise<unknown> | undefined): void {
      if (!exited) return;
      const entry = begin('supervisor exit');
      void exited.then(
        () => finish(entry, 'passed'),
        () => finish(entry, 'failed'),
      );
    },
    report(
      hookFailed: boolean,
      cleanupPhases?: () => { phase: string; elapsedMs: number }[],
    ): void {
      // Called by aroundAll after the runner has processed afterAll, including
      // its timeout. No additional timer competes with the unchanged hook limit.
      if (!hookFailed) return;
      emit({
        hookFailed,
        ...(cleanupPhases ? { fixturePhases: cleanupPhases() } : {}),
        phases: phases.map((entry) => ({
          phase: entry.phase,
          state: entry.state,
          elapsedMs: entry.elapsedMs ?? Math.round(now() - entry.started),
        })),
      });
    },
  };
}
