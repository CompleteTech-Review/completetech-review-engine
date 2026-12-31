/** Offline analysis of normalized journey paths after retained submissions. */
export const JOURNEY_SUCCESS_WITHOUT_FEEDBACK_VERSION = '1.0.0';

export interface JourneySuccessSource {
  readonly path: string;
  readonly line: number;
}

export interface JourneyFlowEdge {
  readonly from: string;
  readonly to: string;
  readonly actionId: string;
  readonly kind: 'submission' | 'transition';
  /** Unknown means the edge may be conditional and cannot support a definite conclusion. */
  readonly condition: 'unconditional' | 'conditional' | 'unknown';
  readonly source?: JourneySuccessSource;
}

export interface JourneyFeedbackMarker {
  readonly nodeId: string;
  readonly actionId: string;
  readonly source?: JourneySuccessSource;
}

export interface JourneySuccessFlow {
  readonly complete: boolean;
  readonly nodes: readonly string[];
  readonly edges: readonly JourneyFlowEdge[];
  readonly feedback: readonly JourneyFeedbackMarker[];
  readonly successfulDestinations: readonly string[];
}

export interface JourneySuccessWithoutFeedbackInput {
  readonly baseline: JourneySuccessFlow;
  readonly current: JourneySuccessFlow;
}

export interface JourneySuccessWithoutFeedbackFinding {
  readonly code: 'success-without-feedback';
  readonly actionId: string;
  readonly submission: JourneySuccessSource;
  readonly path: readonly string[];
  readonly evidenceLevel: 'model_inferred';
}

export interface JourneySuccessWithoutFeedbackResult {
  readonly validatorVersion: typeof JOURNEY_SUCCESS_WITHOUT_FEEDBACK_VERSION;
  readonly status: 'complete' | 'inconclusive';
  readonly evidenceLevel: 'model_inferred';
  readonly findings: readonly JourneySuccessWithoutFeedbackFinding[];
  readonly diagnostics: readonly {
    readonly code: 'inconclusive';
    readonly reason: 'incomplete-or-conditional-evidence';
    readonly evidenceLevel: 'model_inferred';
  }[];
}

const MAX_NODES = 5_000;
const MAX_EDGES = 10_000;
const MAX_FEEDBACK = 5_000;
const MAX_LABEL = 128;
const MAX_PATH = 512;

interface NormalizedFlow {
  readonly nodes: ReadonlySet<string>;
  readonly edges: readonly JourneyFlowEdge[];
  readonly feedback: readonly JourneyFeedbackMarker[];
  readonly successfulDestinations: ReadonlySet<string>;
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const key = (...parts: string[]): string => JSON.stringify(parts);

function label(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value ||
    value.length > MAX_LABEL ||
    value.trim() !== value ||
    [...value].some((character) => {
      const code = character.charCodeAt(0);
      return code < 0x20 || code === 0x7f;
    })
  )
    throw new Error('invalid journey success flow');
  return value;
}

function source(value: unknown): JourneySuccessSource {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('invalid journey success flow');
  const item = value as JourneySuccessSource;
  if (
    typeof item.path !== 'string' ||
    !item.path ||
    item.path.length > MAX_PATH ||
    !/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9_./-]+$/u.test(item.path) ||
    !Number.isSafeInteger(item.line) ||
    item.line <= 0
  )
    throw new Error('invalid journey success flow');
  return { path: item.path, line: item.line };
}

function normalize(value: JourneySuccessFlow): NormalizedFlow {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.complete !== 'boolean' ||
    !Array.isArray(value.nodes) ||
    !Array.isArray(value.edges) ||
    !Array.isArray(value.feedback) ||
    !Array.isArray(value.successfulDestinations)
  )
    throw new Error('invalid journey success flow');
  if (
    value.nodes.length > MAX_NODES ||
    value.edges.length > MAX_EDGES ||
    value.feedback.length > MAX_FEEDBACK
  )
    throw new Error('invalid or oversized input');
  const nodes = value.nodes.map(label);
  if (new Set(nodes).size !== nodes.length) throw new Error('invalid journey success flow');
  const nodeSet = new Set(nodes);
  const edges = value.edges.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new Error('invalid journey success flow');
    const item = raw as JourneyFlowEdge;
    const from = label(item.from);
    const to = label(item.to);
    const actionId = label(item.actionId);
    if (
      !nodeSet.has(from) ||
      !nodeSet.has(to) ||
      (item.kind !== 'submission' && item.kind !== 'transition') ||
      !['unconditional', 'conditional', 'unknown'].includes(item.condition)
    )
      throw new Error('invalid journey success flow');
    if (item.kind === 'submission' && item.source === undefined)
      throw new Error('invalid journey success flow');
    const src = item.source === undefined ? undefined : source(item.source);
    return {
      from,
      to,
      actionId,
      kind: item.kind,
      condition: item.condition,
      ...(src ? { source: src } : {}),
    } as JourneyFlowEdge;
  });
  if (
    new Set(edges.map((edge) => key(edge.from, edge.to, edge.actionId, edge.kind))).size !==
    edges.length
  )
    throw new Error('invalid journey success flow');
  const feedback = value.feedback.map((raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new Error('invalid journey success flow');
    const item = raw as JourneyFeedbackMarker;
    const nodeId = label(item.nodeId);
    const actionId = label(item.actionId);
    if (!nodeSet.has(nodeId)) throw new Error('invalid journey success flow');
    const src = item.source === undefined ? undefined : source(item.source);
    return { nodeId, actionId, ...(src ? { source: src } : {}) };
  });
  if (new Set(feedback.map((item) => key(item.nodeId, item.actionId))).size !== feedback.length)
    throw new Error('invalid journey success flow');
  const successes = value.successfulDestinations.map(label);
  if (new Set(successes).size !== successes.length || successes.some((node) => !nodeSet.has(node)))
    throw new Error('invalid journey success flow');
  return { nodes: nodeSet, edges, feedback, successfulDestinations: new Set(successes) };
}

interface SearchResult {
  readonly path?: readonly string[];
  readonly uncertain: boolean;
}

/** Finds a shortest path from after a submission edge to success, optionally requiring feedback. */
function search(
  flow: NormalizedFlow,
  start: string,
  actionId: string,
  requireFeedback: boolean,
): SearchResult {
  const markers = new Set(
    flow.feedback.filter((item) => item.actionId === actionId).map((item) => item.nodeId),
  );
  const adjacency = new Map<string, JourneyFlowEdge[]>();
  for (const edge of flow.edges) {
    const list = adjacency.get(edge.from) ?? [];
    list.push(edge);
    adjacency.set(edge.from, list);
  }
  for (const list of adjacency.values())
    list.sort((a, b) => cmp(a.to, b.to) || cmp(a.actionId, b.actionId) || cmp(a.kind, b.kind));
  const initiallyAcked = markers.has(start);
  const queue: { node: string; acked: boolean; path: string[] }[] = [
    { node: start, acked: initiallyAcked, path: [start] },
  ];
  const visited = new Set<string>([key(start, initiallyAcked ? '1' : '0')]);
  let uncertain = false;
  for (let i = 0; i < queue.length; i++) {
    const state = queue[i]!;
    if (flow.successfulDestinations.has(state.node) && (!requireFeedback || state.acked))
      return { path: state.path, uncertain };
    for (const edge of adjacency.get(state.node) ?? []) {
      if (edge.condition !== 'unconditional') {
        uncertain = true;
        continue;
      }
      const acked = state.acked || markers.has(edge.to);
      const id = key(edge.to, acked ? '1' : '0');
      if (visited.has(id)) continue;
      visited.add(id);
      queue.push({ node: edge.to, acked, path: [...state.path, edge.to] });
    }
  }
  return { uncertain };
}

/** Detects newly possible successful paths without feedback after retained submissions. */
export function detectJourneySuccessWithoutFeedback(
  input: JourneySuccessWithoutFeedbackInput,
): JourneySuccessWithoutFeedbackResult {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('invalid input');
  const baseline = normalize(input.baseline);
  const current = normalize(input.current);
  const base = {
    validatorVersion:
      JOURNEY_SUCCESS_WITHOUT_FEEDBACK_VERSION as typeof JOURNEY_SUCCESS_WITHOUT_FEEDBACK_VERSION,
    evidenceLevel: 'model_inferred' as const,
  };
  if (
    !input.baseline.complete ||
    !input.current.complete ||
    [...baseline.edges, ...current.edges].some((edge) => edge.condition !== 'unconditional')
  )
    return {
      ...base,
      status: 'inconclusive',
      findings: [],
      diagnostics: [
        {
          code: 'inconclusive',
          reason: 'incomplete-or-conditional-evidence',
          evidenceLevel: 'model_inferred',
        },
      ],
    };
  const baselineSubmissions = new Set(
    baseline.edges
      .filter((edge) => edge.kind === 'submission')
      .map((edge) => key(edge.from, edge.to, edge.actionId)),
  );
  const findings: JourneySuccessWithoutFeedbackFinding[] = [];
  const edges = current.edges
    .filter(
      (edge) =>
        edge.kind === 'submission' &&
        baselineSubmissions.has(key(edge.from, edge.to, edge.actionId)),
    )
    .sort((a, b) => cmp(a.actionId, b.actionId) || cmp(a.from, b.from) || cmp(a.to, b.to));
  for (const edge of edges) {
    const oldReachableSuccess = search(baseline, edge.to, edge.actionId, false);
    const baselineCounterexample = shortestUnacknowledged(baseline, edge.to, edge.actionId);
    if (!oldReachableSuccess.path || baselineCounterexample) continue;
    // Baseline has a reachable success and every successful route includes its acknowledgement.
    const counterexample = shortestUnacknowledged(current, edge.to, edge.actionId);
    if (!counterexample) continue;
    if (!edge.source) continue;
    const src = edge.source;
    findings.push({
      code: 'success-without-feedback',
      actionId: edge.actionId,
      submission: { ...src },
      path: counterexample,
      evidenceLevel: 'model_inferred',
    });
  }
  findings.sort(
    (a, b) =>
      cmp(a.actionId, b.actionId) ||
      cmp(a.submission.path, b.submission.path) ||
      a.submission.line - b.submission.line ||
      cmp(a.path.join('\0'), b.path.join('\0')),
  );
  return { ...base, status: 'complete', findings, diagnostics: [] };
}

function shortestUnacknowledged(
  flow: NormalizedFlow,
  start: string,
  actionId: string,
): readonly string[] | undefined {
  const markers = new Set(
    flow.feedback.filter((item) => item.actionId === actionId).map((item) => item.nodeId),
  );
  const adjacency = new Map<string, string[]>();
  for (const edge of flow.edges) {
    const list = adjacency.get(edge.from) ?? [];
    list.push(edge.to);
    adjacency.set(edge.from, list);
  }
  for (const list of adjacency.values()) list.sort(cmp);
  const queue: { node: string; acked: boolean; path: string[] }[] = [
    { node: start, acked: markers.has(start), path: [start] },
  ];
  const seen = new Set([key(start, markers.has(start) ? '1' : '0')]);
  for (let i = 0; i < queue.length; i++) {
    const state = queue[i]!;
    if (flow.successfulDestinations.has(state.node) && !state.acked) return state.path;
    for (const to of adjacency.get(state.node) ?? []) {
      const acked = state.acked || markers.has(to);
      const k = key(to, acked ? '1' : '0');
      if (!seen.has(k)) {
        seen.add(k);
        queue.push({ node: to, acked, path: [...state.path, to] });
      }
    }
  }
  return undefined;
}
