import { Buffer } from 'node:buffer';
import { closeSync, constants, fstatSync, openSync, readSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import process from 'node:process';

const object = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const keys = (v, names) =>
  object(v) &&
  Object.keys(v).length === names.length &&
  names.every((name) => Object.hasOwn(v, name));
const count = (v, max = 1000) => Number.isSafeInteger(v) && v >= 0 && v <= max;
const nullableCount = (v, max) => v === null || count(v, max);
const indexes = (v) =>
  v === null ||
  (Array.isArray(v) &&
    v.length <= 1000 &&
    v.every((n) => count(n, 999)) &&
    new Set(v).size === v.length);
const stages = new Set([
  'tenant_checkout:ok',
  'tenant_checkout:unavailable',
  'tenant_transaction:ok',
  'tenant_transaction:unavailable',
  'metadata_checkout:ok',
  'metadata_checkout:unavailable',
  'metadata_query:ok',
  'metadata_query:unavailable',
]);

export function validCheckpoint(v) {
  if (
    !keys(v, [
      'version',
      'variant',
      'phase',
      'incomplete',
      'truncated',
      'probeTermination',
      'completedCount',
      'unknownOfferCount',
      'rowSnapshot',
      'receiptProbe',
      'offers',
      'intersections',
      'invalidReferences',
      'duplicateReferences',
      'unexpectedReferences',
      'databaseStages',
    ])
  )
    return false;
  if (
    v.version !== 2 ||
    !['direct', 'finite-send-latency'].includes(v.variant) ||
    ![
      'initial',
      'workload',
      'workload-failed',
      'query-failure',
      'before-drain',
      'drain-unavailable',
      'after-drain',
    ].includes(v.phase) ||
    v.incomplete !== true ||
    (v.truncated !== null && typeof v.truncated !== 'boolean')
  )
    return false;
  if (
    !count(v.completedCount) ||
    !count(v.unknownOfferCount) ||
    v.completedCount + v.unknownOfferCount !== 1000 ||
    !['unknown', 'available'].includes(v.rowSnapshot) ||
    !['unknown', 'unavailable', 'partial'].includes(v.receiptProbe)
  )
    return false;
  if (
    !Array.isArray(v.offers) ||
    v.offers.length !== v.completedCount ||
    !v.offers.every(
      (o) =>
        keys(o, ['index', 'status', 'row', 'state', 'receiptObserved']) &&
        count(o.index, 999) &&
        Number.isInteger(o.status) &&
        o.status >= 100 &&
        o.status <= 599 &&
        ['unknown', 'present', 'missing'].includes(o.row) &&
        (o.state === null || ['pending', 'queued'].includes(o.state)) &&
        (o.receiptObserved === null || typeof o.receiptObserved === 'boolean'),
    ) ||
    new Set(v.offers.map((o) => o.index)).size !== v.offers.length
  )
    return false;
  if (
    !keys(v.intersections, [
      'missingRow',
      'pendingMissing',
      'acceptedMissing',
      'unavailableMissing',
    ]) ||
    !Object.values(v.intersections).every(indexes)
  )
    return false;
  if (
    ![v.invalidReferences, v.duplicateReferences, v.unexpectedReferences].every((x) =>
      nullableCount(x, 2048),
    )
  )
    return false;
  const beforeRows =
    v.rowSnapshot === 'unknown' &&
    v.receiptProbe === 'unknown' &&
    v.probeTermination === null &&
    v.truncated === false;
  const afterRows = v.rowSnapshot === 'available' && v.completedCount === 1000;
  switch (v.phase) {
    case 'initial':
      if (!beforeRows || v.completedCount !== 0) return false;
      break;
    case 'workload':
      if (!beforeRows || v.completedCount === 0 || v.completedCount % 25 !== 0) return false;
      break;
    case 'workload-failed':
      if (!beforeRows) return false;
      break;
    case 'query-failure':
      if (!beforeRows || v.completedCount !== 1000) return false;
      break;
    case 'before-drain':
      if (
        !afterRows ||
        v.receiptProbe !== 'unknown' ||
        v.probeTermination !== null ||
        v.truncated !== false
      )
        return false;
      break;
    case 'drain-unavailable':
      if (
        !afterRows ||
        v.receiptProbe !== 'unavailable' ||
        v.probeTermination !== 'unavailable' ||
        v.truncated !== false
      )
        return false;
      break;
    case 'after-drain':
      if (
        !afterRows ||
        v.receiptProbe !== 'partial' ||
        !['three_empty', 'batch_bound', 'unreported'].includes(v.probeTermination) ||
        v.truncated !==
          (v.probeTermination === 'unreported' ? null : v.probeTermination === 'batch_bound')
      )
        return false;
      break;
    default:
      return false;
  }
  if (
    v.receiptProbe !== 'partial' &&
    (v.invalidReferences !== null ||
      v.duplicateReferences !== null ||
      v.unexpectedReferences !== null)
  )
    return false;
  if (
    v.receiptProbe === 'partial' &&
    [v.invalidReferences, v.duplicateReferences, v.unexpectedReferences].some((x) => x === null)
  )
    return false;
  if (
    v.offers.some(
      (o) =>
        (v.rowSnapshot === 'unknown' &&
          (o.row !== 'unknown' || o.state !== null || o.receiptObserved !== null)) ||
        (v.rowSnapshot === 'available' && o.row === 'unknown') ||
        (o.row !== 'present' && (o.state !== null || o.receiptObserved !== null)) ||
        (v.receiptProbe !== 'partial' && o.receiptObserved !== null) ||
        (v.receiptProbe === 'partial' &&
          o.row === 'present' &&
          typeof o.receiptObserved !== 'boolean'),
    )
  )
    return false;
  const exact = (actual, expected) =>
    Array.isArray(actual) &&
    actual.length === expected.length &&
    expected.every((n) => actual.includes(n));
  const select = (predicate) => v.offers.filter(predicate).map((o) => o.index);
  if (
    v.rowSnapshot === 'unknown'
      ? v.intersections.missingRow !== null
      : !exact(
          v.intersections.missingRow,
          select((o) => o.row === 'missing'),
        )
  )
    return false;
  for (const [name, predicate] of Object.entries({
    pendingMissing: (o) => o.state === 'pending' && o.receiptObserved === false,
    acceptedMissing: (o) => o.status === 202 && o.receiptObserved === false,
    unavailableMissing: (o) => o.status === 503 && o.receiptObserved === false,
  })) {
    if (
      v.receiptProbe === 'partial'
        ? !exact(v.intersections[name], select(predicate))
        : v.intersections[name] !== null
    )
      return false;
  }

  if (
    !object(v.databaseStages) ||
    !Object.entries(v.databaseStages).every(
      ([key, a]) =>
        stages.has(key) &&
        keys(a, ['count', 'totalMs', 'maxMs']) &&
        count(a.count, 100000) &&
        Number.isFinite(a.totalMs) &&
        a.totalMs >= 0 &&
        a.totalMs <= 1e9 &&
        Number.isFinite(a.maxMs) &&
        a.maxMs >= 0 &&
        a.maxMs <= 1e9,
    )
  )
    return false;
  return true;
}

// Open once: all metadata checks and reads refer to the same file description.
export function readValidatedCheckpoint(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.size > 1_000_000 ||
      (stat.mode & 0o7777) !== 0o600 ||
      typeof process.getuid !== 'function' ||
      stat.uid !== process.getuid()
    )
      throw new Error();
    const bytes = Buffer.alloc(1_000_001);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (count === 0) break;
      length += count;
    }
    if (length > 1_000_000) throw new Error();
    const value = JSON.parse(bytes.subarray(0, length).toString('utf8'));
    if (!validCheckpoint(value)) throw new Error();
    return value;
  } finally {
    closeSync(fd);
  }
}

export function stageValidatedCheckpoint(source, destination) {
  const checkpoint = readValidatedCheckpoint(source);
  writeFileSync(destination, JSON.stringify(checkpoint) + '\n', { mode: 0o600, flag: 'wx' });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[3]) stageValidatedCheckpoint(process.argv[2], process.argv[3]);
    else readValidatedCheckpoint(process.argv[2]);
  } catch {
    process.stderr.write('Sanitized diagnostic checkpoint missing or invalid\n');
    process.exitCode = 1;
  }
}
