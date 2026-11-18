import { constants } from 'node:os';

// Only fixed, bounded values cross the diagnostic boundary.
const phases = new Set(['watchdog-start', 'readiness', 'setup', 'complete']);
const triggers = new Set([
  'controller-disconnect',
  'sigterm',
  'sigint',
  'watchdog-exit',
  'pool-error',
]);
const classes = new Set(['ECONNREFUSED', 'ENOENT', 'ECONNRESET', 'ETIMEDOUT', 'EPIPE']);
const states = new Set(['08001', '08006', '57P03', '53300', '53400', '58000', 'XX000']);
const signals = new Set(['SIGINT', 'SIGTERM', 'SIGKILL', 'SIGABRT', 'SIGSEGV', 'SIGQUIT']);
const errors = new Set([
  'disposable PostgreSQL exited during startup',
  'disposable PostgreSQL did not start',
  'fixture controller disconnected',
  'disposable PostgreSQL watchdog startup failed',
  'invalid owned PostgreSQL root',
  'disposable PostgreSQL startup failed',
]);
export function data(object, key) {
  if (!object || typeof object !== 'object') return undefined;
  try {
    const descriptor = Object.getOwnPropertyDescriptor(object, key);
    return descriptor && 'value' in descriptor ? descriptor.value : undefined;
  } catch {
    return undefined;
  }
}
const storageFailures = new Set(['user-quota-exhausted', 'filesystem-space-exhausted']);

function validatedStorage(value) {
  return storageFailures.has(value) ? value : undefined;
}

export function classifyStorageFailure(text) {
  if (/EDQUOT|disk quota exceeded/i.test(text)) return 'user-quota-exhausted';
  if (/ENOSPC|no space left on device/i.test(text)) return 'filesystem-space-exhausted';
  return undefined;
}

export function storageDiagnosis(error) {
  const code = data(error, 'code');
  const reported = validatedStorage(data(error, 'storage'));
  if (reported) return reported;
  // libuv can expose EDQUOT as a numeric errno with an unknown symbolic code.
  const errno = data(error, 'errno');
  if (code === 'EDQUOT' || errno === -constants.errno.EDQUOT) return 'user-quota-exhausted';
  if (code === 'ENOSPC' || code === '53100' || errno === -constants.errno.ENOSPC)
    return 'filesystem-space-exhausted';
  return undefined;
}

export function fixedError(error) {
  const message = data(error, 'message');
  return errors.has(message) ? message : 'disposable PostgreSQL startup failed';
}
export function errorClass(error) {
  const code = data(error, 'code');
  return {
    class: classes.has(code) ? code : 'unknown',
    sqlstate: states.has(code) ? code : 'unknown',
  };
}
// A callback consumes asynchronous IPC errors; a synchronous throw and backpressure
// never alter cleanup. There are only finitely many telemetry sends, with no retry.
export function safeSend(channel, message) {
  try {
    if (channel.connected && typeof channel.send === 'function') channel.send(message, () => {});
  } catch {
    /* Channel failure must not interrupt cleanup. */
  }
}
export function startupDiagnostics() {
  const result = { spawn: 'unavailable', exit: 'unavailable', reason: 'unavailable' };
  let spawnSeen = false;
  let exitSeen = false;
  return {
    phase(value) {
      if (phases.has(value)) result.phase = value;
    },
    trigger(value) {
      if (!result.trigger && triggers.has(value)) result.trigger = value;
    },
    readiness(error) {
      if (!result.readiness) result.readiness = errorClass(error);
    },
    postmaster(value) {
      const event = data(value, 'event');
      if (!spawnSeen && (event === 'spawn' || event === 'spawn-error')) {
        spawnSeen = true;
        result.spawn = event;
      }
      if (!exitSeen && event === 'exit') {
        exitSeen = true;
        const code = data(value, 'code');
        const signal = data(value, 'signal');
        result.exit = {
          code: Number.isInteger(code) && code >= 0 && code <= 255 ? code : null,
          signal: signals.has(signal) ? signal : null,
        };
      }
    },
    snapshot() {
      return JSON.parse(JSON.stringify(result));
    },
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
  result.postmaster({ event: data(value, 'spawn') });
  const exit = data(value, 'exit');
  if (exit && typeof exit === 'object')
    result.postmaster({ event: 'exit', code: data(exit, 'code'), signal: data(exit, 'signal') });
  return result.snapshot();
}
// Control messages are explicitly tagged. Telemetry is never a startup result.
export function watchdogMessage(message, diagnostics) {
  const type = data(message, 'type');
  if (type === 'telemetry') {
    diagnostics.postmaster(message);
    return { kind: 'telemetry' };
  }
  if (type === 'error') {
    const storage = validatedStorage(data(message, 'storage'));
    return { kind: 'error', ...(storage ? { storage } : {}) };
  }
  if (type !== 'startup') return { kind: 'invalid' };
  const host = data(message, 'host');
  const pid = data(message, 'serverPid');
  if (typeof host !== 'string' || !Number.isSafeInteger(pid) || pid <= 0)
    return { kind: 'invalid' };
  const admin = { host };
  for (const key of ['database', 'user', 'password', 'client_encoding', 'options']) {
    const value = data(message, key);
    if (value !== undefined && typeof value !== 'string') return { kind: 'invalid' };
    if (value !== undefined) admin[key] = value;
  }
  const port = data(message, 'port');
  const ssl = data(message, 'ssl');
  if (port !== undefined && (!Number.isInteger(port) || port < 1 || port > 65535))
    return { kind: 'invalid' };
  if (ssl !== undefined && typeof ssl !== 'boolean') return { kind: 'invalid' };
  if (port !== undefined) admin.port = port;
  if (ssl !== undefined) admin.ssl = ssl;
  return { kind: 'startup', admin, serverPid: pid };
}
export function supervisorMessage(message) {
  const type = data(message, 'type');
  if (type === 'error') {
    const storage = validatedStorage(data(message, 'storage'));
    return {
      kind: 'error',
      error: fixedError({ message: data(message, 'error') }),
      diagnostics: validatedDiagnostics(data(message, 'diagnostics')),
      ...(storage ? { storage } : {}),
    };
  }
  if (type !== 'startup') return { kind: 'invalid' };
  const admin = data(message, 'admin');
  const worker = data(message, 'worker');
  const checkedAdmin = watchdogMessage(
    { ...safeConfig(admin), type: 'startup', serverPid: data(message, 'serverPid') },
    startupDiagnostics(),
  );
  const checkedWorker = watchdogMessage(
    { ...safeConfig(worker), type: 'startup', serverPid: data(message, 'serverPid') },
    startupDiagnostics(),
  );
  const schema = data(message, 'schema');
  const supervisorPid = data(message, 'supervisorPid');
  const watchdogPid = data(message, 'watchdogPid');
  if (
    checkedAdmin.kind !== 'startup' ||
    checkedWorker.kind !== 'startup' ||
    typeof schema !== 'string' ||
    !/^ctr_fixture_[a-f0-9]{32}$/.test(schema) ||
    !Number.isSafeInteger(supervisorPid) ||
    supervisorPid <= 0 ||
    !Number.isSafeInteger(watchdogPid) ||
    watchdogPid <= 0
  )
    return { kind: 'invalid' };
  return {
    kind: 'startup',
    admin: checkedAdmin.admin,
    worker: checkedWorker.admin,
    schema,
    supervisorPid,
    watchdogPid,
    serverPid: checkedAdmin.serverPid,
  };
}
function safeConfig(value) {
  const result = {};
  for (const key of [
    'host',
    'database',
    'user',
    'password',
    'client_encoding',
    'options',
    'port',
    'ssl',
  ])
    result[key] = data(value, key);
  return result;
}
