// Accept only fixed labels; neither arbitrary stderr nor connection information is exposed.
const allowed = new Set([
  'supervisor stop',
  'supervisor pool-start',
  'supervisor pool-end',
  'supervisor watchdog-disconnect',
  'supervisor watchdog-exit',
  'supervisor shutdown-end',
  'watchdog stop',
  'watchdog sigint',
  'watchdog sigkill',
  'watchdog server-exit',
  'watchdog remove-start',
  'watchdog remove-end',
]);

export function fixturePhases(now: () => number = () => performance.now()) {
  let pending = '';
  const seen = new Set<string>();
  const events: { phase: string; elapsedMs: number }[] = [];
  const started = now();
  return {
    add(chunk: string): void {
      pending = (pending + chunk).slice(-2048);
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      for (const line of lines) {
        if (!line.startsWith('CTR_FIXTURE_PHASE ')) continue;
        const phase = line.slice('CTR_FIXTURE_PHASE '.length);
        if (allowed.has(phase) && !seen.has(phase)) {
          seen.add(phase);
          events.push({ phase, elapsedMs: Math.round(now() - started) });
        }
      }
    },
    snapshot() {
      return events.map((event) => ({ ...event }));
    },
  };
}
