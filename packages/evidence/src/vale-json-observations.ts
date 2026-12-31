import {
  projectValeProseEvidence,
  VALE_MAX_FILES,
  VALE_MAX_OBSERVATIONS,
  type ValeExecutionMetadata,
  type ValeFileCoverage,
  type ValeObservation,
  type ValeProjectionResult,
} from './vale-prose-evidence.js';
import type { ChangedFile } from './changed-lines.js';

const MAX_PATH_LENGTH = 512;
const MAX_CHECK_LENGTH = 128;
const CHECK_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const SEVERITIES = new Set(['suggestion', 'warning', 'error']);

function invalid(): never {
  throw new Error('invalid Vale JSON observations');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

/** Adapts decoded Vale JSON to the internal projector without retaining message or source fields. */
export function projectValeJsonObservations(
  execution: ValeExecutionMetadata,
  files: readonly ValeFileCoverage[],
  valeOutput: unknown,
  changedFiles: readonly ChangedFile[],
): ValeProjectionResult {
  if (!isRecord(valeOutput)) return invalid();
  const keys = Object.keys(valeOutput);
  if (keys.length > VALE_MAX_FILES) return invalid();
  const reviewed = new Set<string>();
  for (const file of files) if (file.status === 'reviewed') reviewed.add(file.path);
  if (reviewed.size !== keys.length || keys.some((path) => !reviewed.has(path))) return invalid();

  const observations: ValeObservation[] = [];
  for (const path of keys) {
    if (path.length === 0 || path.length > MAX_PATH_LENGTH) return invalid();
    const alerts = valeOutput[path];
    if (!Array.isArray(alerts) || alerts.length > VALE_MAX_OBSERVATIONS - observations.length)
      return invalid();
    for (let index = 0; index < alerts.length; index++) {
      if (!Object.hasOwn(alerts, index)) return invalid();
      const alert = alerts[index];
      if (!isRecord(alert)) return invalid();
      const check = alert['Check'];
      const severity = alert['Severity'];
      const line = alert['Line'];
      if (
        typeof check !== 'string' ||
        check.length === 0 ||
        check.length > MAX_CHECK_LENGTH ||
        !CHECK_ID_PATTERN.test(check) ||
        typeof severity !== 'string' ||
        !SEVERITIES.has(severity) ||
        typeof line !== 'number' ||
        !Number.isSafeInteger(line) ||
        line < 1
      )
        return invalid();
      observations.push({ check, severity: severity as ValeObservation['severity'], path, line });
    }
  }

  try {
    return projectValeProseEvidence(execution, { files, changedFiles, observations });
  } catch {
    return invalid();
  }
}
