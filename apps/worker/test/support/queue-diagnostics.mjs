const phases = new Set([
  'setup', 'temporal-ready', 'fixture', 'worker-ready', 'api-ready', 'roundtrip',
  'wrapper', 'replay', 'command-replay', 'lease-retry', 'recovery', 'cancel-command', 'cleanup',
]);
const categories = new Set([
  'failure', 'command-deadline', 'child-exit', 'child-signal', 'child-launch',
  'child-output-limit', 'cleanup-failure',
]);
const signals = new Set(['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT', 'SIGSEGV', 'SIGHUP']);

// Construct a new object; never forward fields or error text from an input object.
export function queueDiagnostic(value) {
  if (!value || typeof value !== 'object') return undefined;
  const { kind, phase, category, code, signal } = value;
  if (!['operation', 'cleanup', 'wrapper'].includes(kind) || !phases.has(phase) || !categories.has(category))
    return undefined;
  if ((kind === 'cleanup') !== (phase === 'cleanup')) return undefined;
  if ((kind === 'wrapper') !== (phase === 'wrapper')) return undefined;
  const result = { kind, phase, category };
  if (Number.isInteger(code) && code >= 0 && code <= 255) result.code = code;
  if (signals.has(signal)) result.signal = signal;
  return result;
}

export function formatQueueDiagnostic(value) {
  const safe = queueDiagnostic(value);
  if (!safe) return undefined;
  return `kind=${safe.kind} phase=${safe.phase} category=${safe.category}${safe.code === undefined ? '' : ` code=${safe.code}`}${safe.signal === undefined ? '' : ` signal=${safe.signal}`}`;
}
