const phases = new Set([
  'setup',
  'temporal-ready',
  'fixture',
  'worker-ready',
  'api-ready',
  'roundtrip',
  'replay',
  'command-replay',
  'lease-retry',
  'recovery',
  'cancel-command',
  'cleanup',
  'wrapper',
]);
const categories = new Set([
  'failure',
  'command-deadline',
  'child-exit',
  'child-signal',
  'child-launch',
  'child-output-limit',
  'cleanup-failure',
]);
const signals = new Set(['SIGTERM', 'SIGKILL', 'SIGINT', 'SIGABRT', 'SIGSEGV', 'SIGHUP']);

// Inspect descriptors instead of reading properties, including for hostile proxies.
function record(value, required, optional = []) {
  try {
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
      return undefined;
    const keys = Reflect.ownKeys(value);
    if (keys.some((key) => typeof key !== 'string' || ![...required, ...optional].includes(key)))
      return undefined;
    const result = {};
    for (const key of keys) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !('value' in descriptor) || !descriptor.enumerable) return undefined;
      result[key] = descriptor.value;
    }
    if (required.some((key) => !Object.hasOwn(result, key))) return undefined;
    return result;
  } catch {
    return undefined;
  }
}

export function queueDiagnostic(value) {
  const fields = record(value, ['kind', 'phase', 'category'], ['code', 'signal']);
  if (!fields) return undefined;
  const { kind, phase, category } = fields;
  if (
    !['operation', 'cleanup', 'wrapper'].includes(kind) ||
    !phases.has(phase) ||
    !categories.has(category)
  )
    return undefined;
  if ((kind === 'cleanup') !== (phase === 'cleanup')) return undefined;
  if ((kind === 'wrapper') !== (phase === 'wrapper')) return undefined;
  if (
    Object.hasOwn(fields, 'code') &&
    (!Number.isInteger(fields.code) || fields.code < 0 || fields.code > 255)
  )
    return undefined;
  if (Object.hasOwn(fields, 'signal') && !signals.has(fields.signal)) return undefined;
  return fields;
}

export function formatQueueDiagnostic(value) {
  const safe = queueDiagnostic(value);
  if (!safe) return undefined;
  return `kind=${safe.kind} phase=${safe.phase} category=${safe.category}${safe.code === undefined ? '' : ` code=${safe.code}`}${safe.signal === undefined ? '' : ` signal=${safe.signal}`}`;
}

export function createQueueDiagnosticReceiver() {
  let operation;
  let cleanup;
  return {
    receive(value) {
      const envelope = record(value, ['queueDiagnostic']);
      const diagnostic = envelope && queueDiagnostic(envelope.queueDiagnostic);
      if (!diagnostic) return;
      if (diagnostic.kind === 'operation') operation ??= diagnostic;
      else if (diagnostic.kind === 'cleanup') cleanup ??= diagnostic;
    },
    formatted() {
      return [operation, cleanup].map(formatQueueDiagnostic).filter(Boolean);
    },
  };
}

export function sendQueueDiagnostic(send, diagnostic) {
  try {
    send({ queueDiagnostic: diagnostic }, () => {});
  } catch {
    // Failure to publish diagnostics must not replace the original failure.
  }
}
