# Offline Helm probe path retarget evidence

`compareHelmProbePaths` compares explicit HTTP GET probe paths across two
caller-normalized Helm renders. It is internal to `@ctr/evidence` and operates
offline on bounded normalized data without requesting endpoints or assessing
runtime health.

## Matching and identity

Workload and container identity follows `helm-named-probe-ports`:

- Workloads match by `(kind, namespace, name)`, keeping omitted namespaces
  distinct from named namespaces.
- Containers match by `name` within the matched workload regardless of container
  ordering or document position.
- Probes match by purpose (`readiness`, `liveness`, `startup`) rather than
  position, so swapping paths between probes reports both retargets.
- Source references (`templatePath` and `documentIndex`) are preserved for both
  `before` and `after` sides.

## Supported subset and normalization

- Only probes whose sole handler is `httpGet` are compared for path retargeting.
- Confirmed omission of `httpGet.path` (`undefined` or absent property) is
  treated as the Kubernetes default `'/'` (`pathSource: 'omitted-default'`). An
  omitted path and an explicit `'/'` compare as `unchanged`.
- Explicit paths must be absolute origin-form paths starting with a single `'/'`,
  at most 2048 characters, with no control characters, whitespace, backslashes,
  schemes, protocol-relative prefixes (`//`), duplicate slashes, dot segments
  (`.` or `..`), percent-encoding, query strings (`?`), or fragments (`#`).
- Trailing slashes are preserved as meaningful (`/health` and `/health/` differ).

## Exclusions and uncertainty

- Non-HTTP handlers (`tcpSocket`, `exec`, `grpc`) are excluded as `non-http`, or
  `handler-changed` when paired with an HTTP probe.
- Template expressions (`{{`, `}}`, `${`, `$(`, `<%`, `%>`) are excluded as
  `unresolved-template`.
- Unsupported URL forms—including query strings, fragments, full URLs, relative
  paths, dot segments, duplicate slashes, empty strings, percent-encoding, and
  oversized paths—are excluded as `unsupported-url`.
- Excluded and malformed side observations omit the raw `path` value so query
  data, secrets, and unresolved template text are never emitted.
- Probes present on only one side report `probe-added` or `probe-removed`.
- Mixed handlers, non-object probes, non-object `httpGet`, or non-string paths
  report `malformed`.
- Incomplete or failed renders withhold all observations and findings and emit a
  `render-unavailable` diagnostic with both completeness values.

## Evidence ceiling

All observations, findings, and diagnostics carry `evidenceLevel: 'static_tool'`
and `evidenceCeiling: 'static_tool'`. The helper cannot prove that a render was
complete, authentic, or deployed, or that any probe endpoint responds or is
healthy at runtime.
