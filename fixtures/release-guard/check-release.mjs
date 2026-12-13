const SURFACES = ['api', 'exports', 'schema'];
const BUMP_ORDER = ['major', 'minor', 'patch'];
const STABLE_VERSION = /^([1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/u;

function hasText(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isRecord(value) {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function readSnapshotVersion(snapshot) {
  if (!isRecord(snapshot)) throw new TypeError('Expected a release snapshot');
  const match = typeof snapshot.version === 'string' && STABLE_VERSION.exec(snapshot.version);
  if (!match || match[0] !== snapshot.version) {
    throw new TypeError('Expected a stable version at or above 1.0.0');
  }

  for (const surface of SURFACES) {
    if (!isRecord(snapshot[surface])) throw new TypeError(`Expected a ${surface} map`);
    for (const [target, descriptor] of Object.entries(snapshot[surface])) {
      const validDescriptor =
        surface === 'schema'
          ? isRecord(descriptor) &&
            hasText(descriptor.type) &&
            typeof descriptor.required === 'boolean'
          : hasText(descriptor);
      if (!hasText(target) || !validDescriptor) {
        throw new TypeError(`Invalid ${surface} entry ${JSON.stringify(target)}`);
      }
    }
  }

  return match.slice(1).map(BigInt);
}

function declaredBump(previous, candidate) {
  const changedAt = previous.findIndex((component, index) => component !== candidate[index]);
  if (changedAt < 0 || candidate[changedAt] < previous[changedAt]) return null;
  return BUMP_ORDER[changedAt];
}

function compareSurfaces(previous, candidate) {
  const changes = [];
  for (const surface of SURFACES) {
    const before = previous[surface];
    const after = candidate[surface];
    const targets = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();

    for (const target of targets) {
      if (!Object.hasOwn(after, target)) {
        changes.push({ surface, target, kind: 'removed', breaking: true });
      } else if (!Object.hasOwn(before, target)) {
        const requiresField = surface === 'schema' && after[target].required;
        changes.push({ surface, target, kind: 'added', breaking: requiresField });
      } else {
        const oldValue = before[target];
        const newValue = after[target];
        const unchanged =
          surface === 'schema'
            ? oldValue.type === newValue.type && oldValue.required === newValue.required
            : oldValue === newValue;
        if (!unchanged) changes.push({ surface, target, kind: 'changed', breaking: true });
      }
    }
  }
  return changes;
}

function migrationFindings(note, from, to, breakingChanges) {
  if (breakingChanges.length === 0) return [];
  if (note === undefined || note === null) return [{ code: 'migration-note-missing' }];
  if (!isRecord(note) || note.from !== from || note.to !== to) {
    return [{ code: 'migration-note-version-mismatch' }];
  }

  const entries = Array.isArray(note.entries) ? note.entries : [];
  const findings = [];
  for (const { surface, target } of breakingChanges) {
    const matches = entries.filter(
      (entry) => entry?.surface === surface && entry.target === target,
    );
    if (matches.length === 0) {
      findings.push({ code: 'migration-note-entry-missing', surface, target });
    } else if (matches.length > 1) {
      findings.push({ code: 'migration-note-entry-duplicate', surface, target });
    } else {
      const { impact, steps, rollback } = matches[0];
      if (![impact, steps, rollback].every(hasText)) {
        findings.push({ code: 'migration-note-entry-incomplete', surface, target });
      }
    }
  }
  return findings;
}

/** Evaluate fictional, normalized release snapshots using offline mock evidence. */
export function checkRelease(previous, candidate, migrationNote) {
  const previousVersion = readSnapshotVersion(previous);
  const candidateVersion = readSnapshotVersion(candidate);
  const bump = declaredBump(previousVersion, candidateVersion);
  const changes = compareSurfaces(previous, candidate);
  const breakingChanges = changes.filter((change) => change.breaking);
  let requiredBump = 'patch';
  if (breakingChanges.length > 0) requiredBump = 'major';
  else if (changes.length > 0) requiredBump = 'minor';

  const findings = [];
  if (bump === null) {
    findings.push({ code: 'version-not-forward' });
  } else if (BUMP_ORDER.indexOf(bump) > BUMP_ORDER.indexOf(requiredBump)) {
    findings.push({ code: 'insufficient-version-bump' });
  }
  findings.push(
    ...migrationFindings(migrationNote, previous.version, candidate.version, breakingChanges),
  );

  return {
    status: findings.length > 0 ? 'revisions_required' : 'accepted',
    declaredBump: bump,
    requiredBump,
    changes,
    findings,
    evidence: { mode: 'offline_mock', evidenceLevel: 'static_tool', tier: 0, customerCi: 'absent' },
  };
}
