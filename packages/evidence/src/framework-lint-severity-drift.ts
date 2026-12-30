import { repositoryRelativePath } from './changed-lines.js';
import {
  selectFrameworkLintRules,
  type FrameworkRuleSelectionInput,
} from './framework-rule-selection.js';

export interface FrameworkLintEffectiveFile {
  readonly path: string;
  readonly toolVersion: string;
  readonly pluginVersions: Readonly<Record<string, string>>;
  /** Bounded effective rule map from a trusted ESLint config inspection. */
  readonly rules: Readonly<Record<string, unknown>>;
}

export interface FrameworkLintSeverityDriftInput extends FrameworkRuleSelectionInput {
  readonly base: readonly FrameworkLintEffectiveFile[];
  readonly head: readonly FrameworkLintEffectiveFile[];
}

export type FrameworkLintSeverityDriftResult =
  | {
      readonly status: 'unavailable';
      readonly reason:
        | 'rule_selection_unavailable'
        | 'invalid_input'
        | 'duplicate_file'
        | 'file_set_mismatch'
        | 'tool_version_mismatch'
        | 'plugin_versions_mismatch';
      readonly evidenceLevel: 'static_tool';
      readonly files: readonly [];
    }
  | {
      readonly status: 'compared';
      readonly evidenceLevel: 'static_tool';
      readonly files: readonly {
        readonly path: string;
        readonly findings: readonly {
          readonly ruleId: string;
          readonly outcome: 'severity_downgrade' | 'disabled' | 'missing' | 'unchanged';
          readonly baseLevel?: 'error' | 'warning';
          readonly headLevel?: 'error' | 'warning';
          readonly evidenceLevel: 'static_tool';
        }[];
      }[];
    };

const MAX_FILES = 1000;
const MAX_RULES = 2000;
const MAX_PLUGINS = 100;
const versionPattern = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,127}$/u;

function normalizeLevel(value: unknown): 'off' | 'warning' | 'error' | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (raw === 0 || raw === 'off') return 'off';
  if (raw === 1 || raw === 'warn' || raw === 'warning') return 'warning';
  if (raw === 2 || raw === 'error') return 'error';
  return undefined;
}

function validRecord(record: unknown): record is FrameworkLintEffectiveFile {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  const item = record as FrameworkLintEffectiveFile;
  if (typeof item.path !== 'string' || item.path.length > 512) return false;
  try {
    repositoryRelativePath(item.path, 'invalid_input');
  } catch {
    return false;
  }
  if (!versionPattern.test(item.toolVersion)) return false;
  if (
    !item.pluginVersions ||
    typeof item.pluginVersions !== 'object' ||
    Array.isArray(item.pluginVersions)
  )
    return false;
  const plugins = Object.entries(item.pluginVersions);
  if (
    plugins.length > MAX_PLUGINS ||
    plugins.some(([name, version]) => !name || name.length > 128 || !versionPattern.test(version))
  )
    return false;
  if (!item.rules || typeof item.rules !== 'object' || Array.isArray(item.rules)) return false;
  const rules = Object.entries(item.rules);
  return (
    rules.length <= MAX_RULES &&
    rules.every(
      ([id, level]) => id.length > 0 && id.length <= 512 && normalizeLevel(level) !== undefined,
    )
  );
}

/** Compare trusted, already-resolved per-file configurations without loading config code. */
export function compareFrameworkLintSeverityDrift(
  input: FrameworkLintSeverityDriftInput,
): FrameworkLintSeverityDriftResult {
  const unavailable = (
    reason: Extract<FrameworkLintSeverityDriftResult, { status: 'unavailable' }>['reason'],
  ) =>
    Object.freeze({
      status: 'unavailable' as const,
      reason,
      evidenceLevel: 'static_tool' as const,
      files: Object.freeze([]) as readonly [],
    });
  if (
    !input ||
    !Array.isArray(input.base) ||
    !Array.isArray(input.head) ||
    input.base.length === 0 ||
    input.base.length !== input.head.length ||
    input.base.length > MAX_FILES
  )
    return unavailable('invalid_input');
  if (![...input.base, ...input.head].every(validRecord)) return unavailable('invalid_input');

  const selection = selectFrameworkLintRules(input);
  if (selection.status !== 'selected') return unavailable('rule_selection_unavailable');
  const index = (records: readonly FrameworkLintEffectiveFile[]) => {
    const map = new Map<string, FrameworkLintEffectiveFile>();
    for (const record of records) {
      const path = repositoryRelativePath(record.path, 'invalid_input');
      if (map.has(path)) return undefined;
      map.set(path, record);
    }
    return map;
  };
  const base = index(input.base);
  const head = index(input.head);
  if (!base || !head) return unavailable('duplicate_file');
  const paths = [...base.keys()].sort();
  if (paths.some((path) => !head.has(path))) return unavailable('file_set_mismatch');

  const files = [];
  for (const path of paths) {
    const before = base.get(path)!;
    const after = head.get(path)!;
    if (before.toolVersion !== after.toolVersion) return unavailable('tool_version_mismatch');
    if (
      JSON.stringify(Object.entries(before.pluginVersions).sort()) !==
      JSON.stringify(Object.entries(after.pluginVersions).sort())
    )
      return unavailable('plugin_versions_mismatch');
    const findings = [];
    for (const ruleId of selection.ruleIds) {
      const baseRaw = before.rules[ruleId];
      const headHas = Object.hasOwn(after.rules, ruleId);
      const baseHas = Object.hasOwn(before.rules, ruleId);
      const baseLevel = baseHas ? normalizeLevel(baseRaw)! : undefined;
      const headLevel = headHas ? normalizeLevel(after.rules[ruleId])! : undefined;
      const outcome =
        !baseHas || !headHas
          ? 'missing'
          : headLevel === 'off'
            ? 'disabled'
            : baseLevel === 'off'
              ? 'unchanged'
              : baseLevel === 'error' && headLevel === 'warning'
                ? 'severity_downgrade'
                : 'unchanged';
      findings.push(
        Object.freeze({
          ruleId,
          outcome,
          ...(baseLevel === 'error' || baseLevel === 'warning' ? { baseLevel } : {}),
          ...(headLevel === 'error' || headLevel === 'warning' ? { headLevel } : {}),
          evidenceLevel: 'static_tool' as const,
        }),
      );
    }
    files.push(Object.freeze({ path, findings: Object.freeze(findings) }));
  }
  return Object.freeze({
    status: 'compared',
    evidenceLevel: 'static_tool',
    files: Object.freeze(files),
  });
}
