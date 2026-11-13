import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { setTimeout, clearTimeout } from 'node:timers';

// fork(detached:true) makes this live process the session/group anchor. The
// fixed verification command and its ordinary descendants inherit that group.
// Never discover other PIDs or signal a group after its anchor has exited.
const group = process.pid;
let command;
let outcome = { code: null, signal: null, spawnFailed: false };
let stopping = false;
let reason;
let timer;

function signalOwnedGroup(signal) {
  const status = readFileSync('/proc/self/stat', 'utf8');
  const fields = status
    .slice(status.lastIndexOf(')') + 1)
    .trim()
    .split(/\s+/);
  if (group <= 1 || Number(fields[2]) !== group || Number(fields[3]) !== group)
    throw new Error('verification phase has no exclusive process-group anchor');
  process.kill(-group, signal);
}

function finish() {
  const result = { ...outcome, stopReason: reason };
  const kill = () => signalOwnedGroup('SIGKILL');
  if (process.connected) process.send({ result }, kill);
  else kill();
}

function stop(stopReason) {
  if (stopping) return;
  stopping = true;
  reason = stopReason;
  try {
    signalOwnedGroup('SIGTERM');
    // Keep the anchor alive through escalation even when the immediate command
    // exits. This also drains descendants left behind by a successful command.
    timer = setTimeout(finish, 2_000);
  } catch {
    command?.kill('SIGTERM');
    if (process.connected) process.send({ ownershipFailed: true });
    process.exitCode = 1;
    process.disconnect?.();
  }
}

process.on('SIGTERM', () => stop('cancelled'));
process.on('SIGINT', () => stop('cancelled'));
process.on('disconnect', () => stop('owner-disconnected'));
process.on('message', (message) => {
  if (message?.stop) {
    stop(message.stop === 'timeout' ? 'timeout' : 'cancelled');
    return;
  }
  if (command || stopping || !message?.start) return;
  const { executable, args } = message.start;
  if (
    typeof executable !== 'string' ||
    !Array.isArray(args) ||
    args.some((arg) => typeof arg !== 'string')
  ) {
    outcome.spawnFailed = true;
    stop('invalid-command');
    return;
  }
  command = spawn(executable, args, { stdio: ['ignore', 'inherit', 'inherit'] });
  command.on('error', () => {
    outcome.spawnFailed = true;
    stop('spawn-failed');
  });
  // Descendants can inherit output pipes after the immediate command exits.
  // Start teardown on exit; parent close still waits for bounded group drainage.
  command.on('exit', (code, signal) => {
    outcome = { code, signal, spawnFailed: outcome.spawnFailed };
    stop(undefined);
  });
});
process.on('exit', () => {
  if (timer) clearTimeout(timer);
});
if (process.connected) process.send({ ready: true });
else stop('owner-disconnected');
