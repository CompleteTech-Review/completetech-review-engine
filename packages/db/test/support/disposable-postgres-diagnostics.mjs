// Startup telemetry is deliberately finite: never copy arbitrary error properties or payloads.
const phases = new Set(['watchdog-start', 'readiness', 'setup', 'complete']);
const triggers = new Set(['controller-disconnect', 'sigterm', 'sigint', 'watchdog-exit', 'pool-error']);
const classes = new Set(['ECONNREFUSED', 'ENOENT', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE']);
const states = new Set(['08001', '08006', '57P03', '53300', '53400', '58000', 'XX000']);
const signals = new Set(['SIGINT', 'SIGTERM', 'SIGKILL', 'SIGABRT', 'SIGSEGV', 'SIGQUIT']);
function data(object, key) {
  if (!object || typeof object !== 'object') return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}
export function errorClass(error) {
  const code = data(error, 'code');
  return { class: classes.has(code) ? code : 'unknown', sqlstate: states.has(code) ? code : 'unknown' };
}
export function startupDiagnostics() {
  const result = {};
  return {
    phase(value) { if (phases.has(value)) result.phase = value; },
    trigger(value) { if (!result.trigger && triggers.has(value)) result.trigger = value; },
    readiness(error) { if (!result.readiness) result.readiness = errorClass(error); },
    postmaster(value) {
      if (result.postmaster) return;
      const event = data(value, 'event');
      if (event !== 'spawn-error' && event !== 'exit') return;
      const code = data(value, 'code');
      const signal = data(value, 'signal');
      result.postmaster = {
        event,
        code: Number.isInteger(code) && code >= 0 && code <= 255 ? code : null,
        signal: signals.has(signal) ? signal : null,
      };
    },
    snapshot() { return JSON.parse(JSON.stringify(result)); },
  };
}
export function validatedDiagnostics(value) {
  const result = startupDiagnostics();
  result.phase(data(value, 'phase'));
  result.trigger(data(value, 'trigger'));
  const readiness = data(value, 'readiness');
  const cls = data(readiness, 'class');
  const state = data(readiness, 'sqlstate');
  if (classes.has(cls)) result.readiness({ code: cls });
  else if (states.has(state)) result.readiness({ code: state });
  else if (readiness && typeof readiness === 'object') result.readiness(null);
  result.postmaster(data(value, 'postmaster'));
  return result.snapshot();
}
