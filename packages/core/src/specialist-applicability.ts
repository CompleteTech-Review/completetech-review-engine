import type { AgentManifestV1 } from './agent.js';
import { CHANGED_AREAS, classifyChangedAreas, type ChangedArea } from './routing-areas.js';

const areas = new Set<string>(CHANGED_AREAS);

/**
 * Select optional candidates from trusted, validated registry declarations and
 * trusted, complete changed paths. This never computes or filters the routing
 * floor, mandatory agents, or bot policy. Union its result with the effective
 * floor only after applying any independent bot restrictions.
 *
 * Missing/invalid paths, unknown signals or unsupported dimensions fail broad:
 * a declaration remains a candidate. Paths and languages are not interpreted
 * here; non-universal path or populated language declarations also fail broad.
 */
export function selectSpecialistCandidates(
  manifests: readonly AgentManifestV1[],
  changedPaths: readonly string[] | null | undefined,
): string[] {
  let changed: Set<ChangedArea> | undefined;
  try {
    if (changedPaths && changedPaths.length > 0) {
      const classification = classifyChangedAreas(changedPaths);
      changed = new Set(classification.areas.map(({ area }) => area));
    }
  } catch {
    // Invalid or incomplete input must not suppress optional candidates.
  }
  return [
    ...new Set(
      manifests
        .filter(({ applicability }) => {
          const { paths, languages, changeSignals } = applicability;
          if (
            !changed ||
            changed.size === 0 ||
            changed.has('general') ||
            paths.length !== 1 ||
            paths[0] !== '**/*' ||
            languages.length !== 0 ||
            changeSignals.length === 0 ||
            changeSignals.some((signal) => !areas.has(signal))
          )
            return true;
          return changeSignals.some((signal) => changed.has(signal as ChangedArea));
        })
        .map(({ key }) => key),
    ),
  ].sort();
}
