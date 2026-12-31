# Offline browser compound feature support

`checkBrowserCompoundFeatureSupport` evaluates an explicitly declared group of
feature requirements for each UI operation and each exact browser/version target.
All requirements in an operation must be supported on the same target. Support on
another target cannot cover a missing or incompatible prerequisite. Operations may
share requirements; each result retains the requirement's source coordinates.

An operation is `supported` only when it has at least one requirement and every
requirement is supported. A confirmed unsupported prerequisite makes that operation
`incompatible` for the target. Missing data, table conflicts, unknown support, partial
support and support flags produce `unknown`, while retaining each blocking prerequisite,
its source use, reason, flags and table revision. Repeated requirements and targets are
deduplicated; identical table entries agree, while conflicting entries remain unknown.
An operation with no declared requirements is unknown rather than vacuously supported.

The helper accepts already normalized targets and a caller supplied table. It does not
resolve browser queries, download data, infer requirements, or execute browser behavior.
Inputs follow the adjacent check's symbolic identifier, source path, and table bounds;
operations and targets are each limited to 1,000, and the operation requirement/target
product is limited to 10,000. Provenance is capped at `static_tool`. All tests use
synthetic inputs. Package exports, tool execution and runtime wiring are unchanged.

The caller remains responsible for binding source uses and authenticating the support
table and its revision. A revision string is a claim, not proof of origin or freshness.
No live browser compatibility or end-to-end integration is established.
